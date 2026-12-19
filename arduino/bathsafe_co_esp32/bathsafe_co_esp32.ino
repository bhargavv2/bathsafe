/*
 * BathSafe Unified Smart Door Sensor + CO Detector Node (ESP32 WiFi + App Control)
 * ---------------------------------------------------------------------------------
 * Paste directly into Arduino IDE (Board: ESP32 Dev Module / NodeMCU-32S).
 * Uses ONLY built-in ESP32 libraries (WiFi, HTTPClient, mbedtls) — zero extra installs!
 *
 * Wiring:
 *   - Smart Door Reed Switch / PIR : GPIO 5  -> GND (LOW = Door Open/Entered, HIGH = Closed)
 *   - CO Test Push Button          : GPIO 4  -> GND (Press = trigger CO alarm test)
 *   - MQ-7 / MQ-2 Analog Out (AO)  : GPIO 34 (ADC input)
 *   - Piezo Buzzer (+)             : GPIO 25 -> Buzzer -> GND
 *   - Red Alarm LED (+220 ohm)     : GPIO 26 -> LED -> GND
 *   - Green Safe / Armed LED       : GPIO 27 -> LED -> GND
 *
 * App Control Sync:
 *   - Sends HMAC-SHA256 signed Door & CO events to BathSafe server
 *   - Polls /api/devices/heartbeat every 3s so you can Arm/Disarm Door Auto-Start,
 *     adjust CO PPM Threshold, Ring Test Siren, or Silence Buzzer directly from the App!
 */

#include <WiFi.h>
#include <HTTPClient.h>
#include <time.h>
#include "mbedtls/md.h"

// ---- 1. UPDATE WITH YOUR WIFI & APP VALUES ----
const char* WIFI_SSID     = "YOUR_WIFI_SSID";
const char* WIFI_PASS     = "YOUR_WIFI_PASSWORD";
const char* BASE_URL      = "http://YOUR_LAPTOP_IP:4000"; // e.g. http://192.168.1.15:4000 or https://xxxx.cloudfront.net
const char* DEVICE_ID     = "bathsafe-arduino-01";
const char* DEVICE_SECRET = "bathsafe-arduino-demo-secret-2026";
// ----------------------------------------------

constexpr int PIN_BUTTON    = 4;
constexpr int PIN_DOOR_REED = 5;
constexpr int PIN_MQ_ANALOG = 34;
constexpr int PIN_BUZZER    = 25;
constexpr int PIN_LED_RED   = 26;
constexpr int PIN_LED_GREEN = 27;

constexpr unsigned long CO_COOLDOWN_MS   = 15000;
constexpr unsigned long DOOR_DEBOUNCE_MS = 800;
constexpr unsigned long HEARTBEAT_MS     = 3000;

bool doorArmed = true;
int coThresholdPpm = 70;
bool sirenSilenced = false;
bool lastDoorOpen = false;

unsigned long lastCoTriggerMs = 0;
unsigned long lastDoorEdgeMs = 0;
unsigned long lastHeartbeatMs = 0;

String computeHmacSha256Hex(const String& message, const char* secret) {
  byte hmacResult[32];
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1);
  mbedtls_md_hmac_starts(&ctx, reinterpret_cast<const unsigned char*>(secret), strlen(secret));
  mbedtls_md_hmac_update(&ctx, reinterpret_cast<const unsigned char*>(message.c_str()), message.length());
  mbedtls_md_hmac_finish(&ctx, hmacResult);
  mbedtls_md_free(&ctx);

  String hex;
  hex.reserve(64);
  for (int i = 0; i < 32; i++) {
    char buf[3];
    snprintf(buf, sizeof(buf), "%02x", hmacResult[i]);
    hex += buf;
  }
  return hex;
}

void soundBuzzerPattern(int pulses, int freqHz) {
  if (sirenSilenced) return;
  digitalWrite(PIN_LED_GREEN, LOW);
  for (int i = 0; i < pulses; i++) {
    digitalWrite(PIN_LED_RED, HIGH);
    tone(PIN_BUZZER, freqHz, 220);
    delay(260);
    digitalWrite(PIN_LED_RED, LOW);
    delay(120);
  }
  noTone(PIN_BUZZER);
  digitalWrite(PIN_LED_GREEN, doorArmed ? HIGH : LOW);
}

void applyServerResponseConfig(const String& json) {
  if (json.indexOf("\"doorArmed\":false") >= 0) {
    doorArmed = false;
  } else if (json.indexOf("\"doorArmed\":true") >= 0) {
    doorArmed = true;
  }

  int threshIdx = json.indexOf("\"coThresholdPpm\":");
  if (threshIdx >= 0) {
    int parsed = json.substring(threshIdx + 17).toInt();
    if (parsed >= 25 && parsed <= 1000) coThresholdPpm = parsed;
  }

  if (json.indexOf("\"command\":\"test_siren\"") >= 0) {
    Serial.println("[App Command] Remote TEST SIREN triggered!");
    sirenSilenced = false;
    soundBuzzerPattern(4, 2400);
  } else if (json.indexOf("\"command\":\"silence_siren\"") >= 0 ||
             json.indexOf("\"command\":\"reset_alarm\"") >= 0) {
    Serial.println("[App Command] Buzzer silenced / alarm reset from App.");
    sirenSilenced = (json.indexOf("silence_siren") >= 0);
    noTone(PIN_BUZZER);
    digitalWrite(PIN_LED_RED, LOW);
  }
  digitalWrite(PIN_LED_GREEN, doorArmed ? HIGH : LOW);
}

String sendSignedPost(const char* path, const String& body) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("[BathSafe] WiFi disconnected - offline local siren active.");
    return "";
  }
  time_t nowSec = time(nullptr);
  String canonical = String(DEVICE_ID) + ":" + String((long)nowSec) + ":" + body;
  String signature = computeHmacSha256Hex(canonical, DEVICE_SECRET);

  HTTPClient http;
  String url = String(BASE_URL) + String(path);
  http.begin(url);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Id", DEVICE_ID);
  http.addHeader("X-Timestamp", String((long)nowSec));
  http.addHeader("X-Signature", signature);

  int httpCode = http.POST(body);
  String response = http.getString();
  if (httpCode >= 200 && httpCode < 300) {
    applyServerResponseConfig(response);
  } else {
    Serial.printf("[BathSafe] POST %s -> %d: %s\n", path, httpCode, response.c_str());
  }
  http.end();
  return response;
}

int readEstimatedCoPpm() {
  int rawAdc = analogRead(PIN_MQ_ANALOG);
  return map(rawAdc, 0, 4095, 0, 500);
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_DOOR_REED, INPUT_PULLUP);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_LED_RED, OUTPUT);
  pinMode(PIN_LED_GREEN, OUTPUT);

  digitalWrite(PIN_LED_GREEN, HIGH);
  digitalWrite(PIN_LED_RED, LOW);
  lastDoorOpen = (digitalRead(PIN_DOOR_REED) == LOW);

  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.print("[BathSafe] Connecting to WiFi");
  while (WiFi.status() != WL_CONNECTED) {
    delay(400);
    Serial.print(".");
  }
  Serial.println("\n[BathSafe] WiFi connected.");

  configTime(0, 0, "pool.ntp.org", "time.google.com");
  while (time(nullptr) < 1700000000) {
    delay(200);
  }
  Serial.println("[BathSafe] Smart Door + CO Detector online & synced with App.");
}

void loop() {
  unsigned long now = millis();
  int ppm = readEstimatedCoPpm();
  bool buttonPressed = (digitalRead(PIN_BUTTON) == LOW);
  bool doorOpen = (digitalRead(PIN_DOOR_REED) == LOW);

  // 1. CO Gas Detector & Emergency Test Button
  if ((buttonPressed || ppm >= coThresholdPpm) && (now - lastCoTriggerMs > CO_COOLDOWN_MS)) {
    lastCoTriggerMs = now;
    sirenSilenced = false;
    const char* src = buttonPressed ? "test_button" : "mq_sensor";
    int sendPpm = buttonPressed ? max(210, coThresholdPpm + 50) : ppm;

    Serial.printf("[CO ALARM] %s (%d ppm >= %d)\n", src, sendPpm, coThresholdPpm);
    soundBuzzerPattern(6, 2500);

    String body = String("{\"deviceId\":\"") + DEVICE_ID +
                  "\",\"ppmReading\":" + String(sendPpm) +
                  ",\"triggerSource\":\"" + src + "\",\"simulated\":true}";
    sendSignedPost("/api/co-alarm/device", body);
  }

  // 2. Smart Door Sensor (Reed Switch / PIR) -> Auto-start & Exit Prompt
  if (doorOpen != lastDoorOpen && (now - lastDoorEdgeMs > DOOR_DEBOUNCE_MS)) {
    lastDoorEdgeMs = now;
    lastDoorOpen = doorOpen;
    const char* evt = doorOpen ? "entered" : "exited";
    Serial.printf("[DOOR SENSOR] Bathroom %s (armed=%s)\n", evt, doorArmed ? "true" : "false");

    if (doorArmed) {
      tone(PIN_BUZZER, doorOpen ? 1200 : 880, 90);
      String body = String("{\"deviceId\":\"") + DEVICE_ID +
                    "\",\"event\":\"" + evt +
                    "\",\"ppmReading\":" + String(ppm) +
                    ",\"simulated\":false}";
      sendSignedPost("/api/door-sensor/device", body);
    }
  }

  // 3. App Sync Heartbeat & Remote Hardware Command Poll (every 3s)
  if (now - lastHeartbeatMs > HEARTBEAT_MS) {
    lastHeartbeatMs = now;
    String body = String("{\"deviceId\":\"") + DEVICE_ID +
                  "\",\"ppmReading\":" + String(ppm) +
                  ",\"doorState\":\"" + String(doorOpen ? "open" : "closed") + "\"}";
    sendSignedPost("/api/devices/heartbeat", body);
  }

  delay(40);
}
