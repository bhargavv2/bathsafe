import { useMemo, useState } from 'react';
import { Activity, AlertTriangle, Bell, Check, Copy, Cpu, DoorOpen, KeyRound, LogOut, Mic, Plus, ShieldCheck, Thermometer, UserCheck, Volume2, VolumeX } from 'lucide-react';
import { api } from '../api';
import { getCopy } from '../i18n';
import type { DeviceInfo, Language } from '../types';

interface HardwareControlPanelProps {
  devices: DeviceInfo[];
  provisionedSecret: { deviceId: string; secret: string } | null;
  onProvisionedSecret: (creds: { deviceId: string; secret: string }) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string) => void;
  lang?: Language;
}

type CodeTarget = 'wifi' | 'uno_proto' | 'pi_bridge' | 'tests' | 'usb' | 'bridge';

function sanitizeDeviceLabel(raw: string): string {
  return raw
    .replace(/Arduino\s*\/?\s*ESP32/gi, 'Smart Hub')
    .replace(/ESP32\s*\/?\s*Arduino/gi, 'Smart Hub')
    .replace(/\(AWS IoT\s*\/?\s*Simulated\)/gi, '')
    .replace(/MQ-7\s*/gi, 'CO ')
    .replace(/ESP32/gi, 'Smart Hub')
    .replace(/Arduino/gi, 'Sensor Hub')
    .trim();
}

function buildWifiHubSketch(baseUrl: string, deviceId: string, secret: string): string {
  return `/*
 * BathSafe Smart Safety Hub (WiFi Multi-Sensor Firmware)
 * Sensors: Door Reed -> GPIO 5 | Human PIR/mmWave -> GPIO 18 | Sound Mic -> GPIO 35
 *          Temp Sensor -> GPIO 32 | CO Sensor -> GPIO 34 | Test Button -> GPIO 4
 * Outputs: Buzzer -> GPIO 25 | Red LED -> GPIO 26 | Green LED -> GPIO 27
 */
#include <WiFi.h>
#include <HTTPClient.h>
#include <time.h>
#include "mbedtls/md.h"

const char* WIFI_SSID     = "YOUR_WIFI_SSID";
const char* WIFI_PASS     = "YOUR_WIFI_PASSWORD";
const char* BASE_URL      = "${baseUrl}";
const char* DEVICE_ID     = "${deviceId}";
const char* DEVICE_SECRET = "${secret}";

constexpr int PIN_BUTTON = 4, PIN_DOOR_REED = 5, PIN_HUMAN_PIR = 18;
constexpr int PIN_TEMP_ANALOG = 32, PIN_CO_ANALOG = 34, PIN_SOUND_ANALOG = 35;
constexpr int PIN_BUZZER = 25, PIN_LED_RED = 26, PIN_LED_GREEN = 27;

bool doorArmed = true, humanSensorArmed = true, soundArmed = true, tempArmed = true, sirenSilenced = false, lastDoorOpen = false;
int coThresholdPpm = 70, soundThresholdDb = 82, tempThresholdC = 42;
unsigned long lastCoMs = 0, lastSoundMs = 0, lastTempMs = 0, lastDoorMs = 0, lastHbMs = 0;

String hmacHex(const String& msg) {
  byte out[32];
  mbedtls_md_context_t ctx;
  mbedtls_md_init(&ctx);
  mbedtls_md_setup(&ctx, mbedtls_md_info_from_type(MBEDTLS_MD_SHA256), 1);
  mbedtls_md_hmac_starts(&ctx, (const unsigned char*)DEVICE_SECRET, strlen(DEVICE_SECRET));
  mbedtls_md_hmac_update(&ctx, (const unsigned char*)msg.c_str(), msg.length());
  mbedtls_md_hmac_finish(&ctx, out);
  mbedtls_md_free(&ctx);
  String hex;
  for (int i = 0; i < 32; i++) { char b[3]; snprintf(b, 3, "%02x", out[i]); hex += b; }
  return hex;
}

void buzz(int n, int hz) {
  if (sirenSilenced) return;
  for (int i = 0; i < n; i++) {
    digitalWrite(PIN_LED_RED, HIGH); tone(PIN_BUZZER, hz, 220); delay(250);
    digitalWrite(PIN_LED_RED, LOW); delay(120);
  }
  noTone(PIN_BUZZER);
}

void syncAppConfig(const String& json) {
  if (json.indexOf("\\"doorArmed\\":false") >= 0) doorArmed = false;
  else if (json.indexOf("\\"doorArmed\\":true") >= 0) doorArmed = true;
  int idx = json.indexOf("\\"coThresholdPpm\\":");
  if (idx >= 0) { int t = json.substring(idx + 17).toInt(); if (t >= 25 && t <= 1000) coThresholdPpm = t; }
  if (json.indexOf("\\"test_siren\\"") >= 0) { sirenSilenced = false; buzz(4, 2400); }
  if (json.indexOf("\\"silence_siren\\"") >= 0 || json.indexOf("\\"reset_alarm\\"") >= 0) {
    sirenSilenced = (json.indexOf("silence_siren") >= 0); noTone(PIN_BUZZER); digitalWrite(PIN_LED_RED, LOW);
  }
  digitalWrite(PIN_LED_GREEN, doorArmed ? HIGH : LOW);
}

void postSigned(const char* path, const String& body) {
  if (WiFi.status() != WL_CONNECTED) return;
  time_t ts = time(nullptr);
  HTTPClient http;
  http.begin(String(BASE_URL) + path);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-Device-Id", DEVICE_ID);
  http.addHeader("X-Timestamp", String((long)ts));
  http.addHeader("X-Signature", hmacHex(String(DEVICE_ID) + ":" + String((long)ts) + ":" + body));
  int code = http.POST(body);
  if (code >= 200 && code < 300) syncAppConfig(http.getString());
  http.end();
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_BUTTON, INPUT_PULLUP); pinMode(PIN_DOOR_REED, INPUT_PULLUP); pinMode(PIN_HUMAN_PIR, INPUT);
  pinMode(PIN_BUZZER, OUTPUT); pinMode(PIN_LED_RED, OUTPUT); pinMode(PIN_LED_GREEN, OUTPUT);
  digitalWrite(PIN_LED_GREEN, HIGH);
  lastDoorOpen = (digitalRead(PIN_DOOR_REED) == LOW);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) delay(300);
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  while (time(nullptr) < 1700000000) delay(200);
}

void loop() {
  unsigned long now = millis();
  int ppm = map(analogRead(PIN_CO_ANALOG), 0, 4095, 0, 500);
  int soundDb = map(analogRead(PIN_SOUND_ANALOG), 0, 4095, 32, 115);
  float tempC = map(analogRead(PIN_TEMP_ANALOG), 0, 4095, 180, 650) / 10.0;
  bool humanPresent = (digitalRead(PIN_HUMAN_PIR) == HIGH);
  bool btn = (digitalRead(PIN_BUTTON) == LOW), doorOpen = (digitalRead(PIN_DOOR_REED) == LOW);

  if ((btn || ppm >= coThresholdPpm) && now - lastCoMs > 15000) {
    lastCoMs = now; sirenSilenced = false;
    int p = btn ? max(210, coThresholdPpm + 50) : ppm;
    buzz(6, 2500);
    postSigned("/api/co-alarm/device", String("{\\"deviceId\\":\\"") + DEVICE_ID + "\\",\\"ppmReading\\":" + p + ",\\"triggerSource\\":\\"" + (btn ? "test_button" : "mq_sensor") + "\\",\\"simulated\\":true}");
  }
  if (tempArmed && tempC >= tempThresholdC && now - lastTempMs > 30000) {
    lastTempMs = now;
    buzz(5, 2300);
    postSigned("/api/temp-sensor/device", String("{\\"deviceId\\":\\"") + DEVICE_ID + "\\",\\"temperatureC\\":" + String(tempC, 1) + ",\\"simulated\\":false}");
  }
  if (soundArmed && soundDb >= soundThresholdDb && now - lastSoundMs > 15000) {
    lastSoundMs = now;
    buzz(4, 2100);
    postSigned("/api/sound-sensor/device", String("{\\"deviceId\\":\\"") + DEVICE_ID + "\\",\\"soundDb\\":" + soundDb + ",\\"humanPresent\\":" + (humanPresent ? "true" : "false") + ",\\"triggerSource\\":\\"sound_mic\\",\\"simulated\\":false}");
  }
  if (doorOpen != lastDoorOpen && now - lastDoorMs > 800) {
    lastDoorMs = now; lastDoorOpen = doorOpen;
    if (doorArmed && (!humanSensorArmed || humanPresent || !doorOpen)) {
      tone(PIN_BUZZER, doorOpen ? 1200 : 880, 90);
      postSigned("/api/door-sensor/device", String("{\\"deviceId\\":\\"") + DEVICE_ID + "\\",\\"event\\":\\"" + (doorOpen ? "entered" : "exited") + "\\",\\"ppmReading\\":" + ppm + ",\\"soundDb\\":" + soundDb + ",\\"humanPresent\\":" + (humanPresent ? "true" : "false") + ",\\"simulated\\":false}");
    }
  }
  if (now - lastHbMs > 3000) {
    lastHbMs = now;
    postSigned("/api/devices/heartbeat", String("{\\"deviceId\\":\\"") + DEVICE_ID + "\\",\\"ppmReading\\":" + ppm + ",\\"soundDb\\":" + soundDb + ",\\"temperatureC\\":" + String(tempC, 1) + ",\\"humanPresent\\":" + (humanPresent ? "true" : "false") + ",\\"doorState\\":\\"" + (doorOpen ? "open" : "closed") + "\\"}");
  }
  delay(40);
}`;
}

function buildUsbHubSketch(): string {
  return `/*
 * BathSafe Smart Door + CO Safety Hub (USB Serial Firmware)
 * Wiring: CO Button -> D2 | Door Reed -> D3 | CO Sensor -> A0
 *         Red LED -> D8 | Green Armed LED -> D9 | Buzzer -> D10
 */
const int PIN_BUTTON = 2, PIN_DOOR_REED = 3, PIN_CO = A0, PIN_RED = 8, PIN_GREEN = 9, PIN_BUZZER = 10;
int coThresholdPpm = 70;
bool doorArmed = true, sirenSilenced = false, lastDoorOpen = false;
unsigned long lastCoMs = 0, lastDoorMs = 0, lastHbMs = 0;

void buzz(int n, int hz) {
  if (sirenSilenced) return;
  for (int i = 0; i < n; i++) {
    digitalWrite(PIN_RED, HIGH); tone(PIN_BUZZER, hz, 200); delay(240);
    digitalWrite(PIN_RED, LOW); delay(120);
  }
  noTone(PIN_BUZZER); digitalWrite(PIN_GREEN, doorArmed ? HIGH : LOW);
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_BUTTON, INPUT_PULLUP); pinMode(PIN_DOOR_REED, INPUT_PULLUP);
  pinMode(PIN_RED, OUTPUT); pinMode(PIN_GREEN, OUTPUT); pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_GREEN, HIGH);
  lastDoorOpen = (digitalRead(PIN_DOOR_REED) == LOW);
}

void loop() {
  while (Serial.available()) {
    String cmd = Serial.readStringUntil('\\n'); cmd.trim();
    if (cmd == "TEST_SIREN") { sirenSilenced = false; buzz(4, 2400); }
    else if (cmd == "SILENCE_SIREN" || cmd == "RESET_ALARM") { sirenSilenced = (cmd == "SILENCE_SIREN"); noTone(PIN_BUZZER); digitalWrite(PIN_RED, LOW); }
    else if (cmd == "ARM_DOOR") { doorArmed = true; digitalWrite(PIN_GREEN, HIGH); }
    else if (cmd == "DISARM_DOOR") { doorArmed = false; digitalWrite(PIN_GREEN, LOW); }
    else if (cmd.startsWith("THRESHOLD:")) { int v = cmd.substring(10).toInt(); if (v >= 25 && v <= 1000) coThresholdPpm = v; }
  }
  unsigned long now = millis();
  int ppm = map(analogRead(PIN_CO), 0, 1023, 0, 500);
  bool btn = (digitalRead(PIN_BUTTON) == LOW), doorOpen = (digitalRead(PIN_DOOR_REED) == LOW);

  if ((btn || ppm >= coThresholdPpm) && now - lastCoMs > 10000) {
    lastCoMs = now; sirenSilenced = false;
    Serial.print("{\\"event\\":\\"co_alarm\\",\\"ppm\\":"); Serial.print(btn ? max(210, coThresholdPpm + 50) : ppm);
    Serial.print(",\\"source\\":\\""); Serial.print(btn ? "test_button" : "mq_sensor"); Serial.println("\\"}");
    buzz(6, 2200);
  }
  if (doorOpen != lastDoorOpen && now - lastDoorMs > 800) {
    lastDoorMs = now; lastDoorOpen = doorOpen;
    if (doorArmed) tone(PIN_BUZZER, doorOpen ? 1200 : 880, 90);
    Serial.print("{\\"event\\":\\"door\\",\\"state\\":\\""); Serial.print(doorOpen ? "entered" : "exited");
    Serial.print("\\",\\"ppm\\":"); Serial.print(ppm); Serial.println("}");
  }
  if (now - lastHbMs > 3000) {
    lastHbMs = now;
    Serial.print("{\\"event\\":\\"telemetry\\",\\"ppm\\":"); Serial.print(ppm);
    Serial.print(",\\"doorState\\":\\""); Serial.print(doorOpen ? "open" : "closed"); Serial.println("\\"}");
  }
  delay(40);
}`;
}

function buildUnoPrototypeCode(): string {
  return `// BathSafe Multi-Sensor Bench Prototype (arduino/bathsafe_prototype/bathsafe_prototype.ino)
// Wiring: PIR Motion -> D2 | Ultrasonic TRIG/ECHO -> D6/D7 | Sound DO -> D5 | DHT11 -> D9 | Buzzer -> D8 | LED -> D13
// Required sibling headers in arduino/bathsafe_prototype/: Motion.h, Distance.h, Climate.h, Sound.h, CoDemo.h, Indicators.h
#include <Arduino.h>
#include "Motion.h"
#include "Distance.h"
#include "Climate.h"
#include "Sound.h"
#include "CoDemo.h"
#include "Indicators.h"

bool occupied = false;
unsigned long entries = 0, exits = 0, lastStatus = 0;

void handleCommand(const char *cmd, unsigned long now) {
  if (!strcmp(cmd, "CO_TEST")) { setCoDemo(true); muted = false; }
  else if (!strcmp(cmd, "CO_RESET")) { setCoDemo(false); }
  else if (!strcmp(cmd, "RESET_ALARM")) { setCoDemo(false); soundAlarm = false; beeps = 0; muted = false; }
  else if (!strcmp(cmd, "SILENCE_SIREN")) { muted = true; }
  else if (!strcmp(cmd, "EMPTY")) { occupied = false; resetPassage(); }
  else if (!strcmp(cmd, "BUZZER_TEST")) { muted = false; chirp(2, now); }
}

void setup() {
  Serial.begin(115200);
  beginIndicators();
  pinMode(PIR_PIN, INPUT);
  beginDistance();
  dht.begin();
  beginSound();
  Serial.println(F("BathSafe bench prototype | CO simulated only"));
}

void loop() {
  unsigned long now = millis();
  checkSerial(now);
  updateMotion(now);
  if (passageCompleted(now, pirReady) && recentMotion) {
    occupied = !occupied;
    if (occupied) { ++entries; Serial.println(F("[ENTRY] Inferred entry")); chirp(1, now); }
    else          { ++exits;   Serial.println(F("[EXIT] Inferred exit"));   chirp(2, now); }
  }
  if (beeps && now - beepStart >= 300UL * beeps) beeps = 0;
  if (updateSound(now, buzzing || coDemo || beeps || now - offAt < 300)) {
    muted = false;
    Serial.println(F("[ALERT] Loud sound - possible distress"));
  }
  updateIndicators(now, coDemo || soundAlarm, motion);
  updateClimate(now);
  if (now - lastStatus >= 3000) { lastStatus = now; reportStatus(); }
}`;
}

function buildPiBridgeSetup(baseUrl: string, deviceId: string, secret: string): string {
  return `# Raspberry Pi Gateway Setup (raspberry-pi/bridge.py)
# Streams Uno R3 USB serial telemetry (PIR, HC-SR04, Sound DO, DHT11 Temp/Humidity, CO Demo) to BathSafe:
#   - [CO DEMO]          -> Stops timer + alerts contacts 1-by-1
#   - [ENTRY] / [EXIT]   -> Auto-starts bath timer / Auto-marks "I'm out"
#   - [ALERT] Loud sound -> Sends Email alert to contacts
#   - Temp >= Limit (42C)-> Stops timer + sends Email & Voice Call

cd raspberry-pi
python3 bridge.py --setup
# Enter origin: ${baseUrl}
# Enter hub ID: ${deviceId}
# Enter secret: ${secret}

# Start live USB-to-Cloud gateway (--live is REQUIRED to send alerts to the website):
python3 bridge.py --live --push`;
}

function buildSensorTestsGuide(): string {
  return `# Standalone Sensor Verification Sketches (arduino/tests/)
# Flash each standalone test sketch via Arduino IDE (115200 baud) to verify wiring:

1. PIR Motion (D2)       -> arduino/tests/PIR_Motion/PIR_Motion.ino
2. Ultrasonic (D6 / D7)  -> arduino/tests/Ultrasonic/Ultrasonic.ino
3. Sound Threshold (D5)  -> arduino/tests/Sound_DO/Sound_DO.ino
4. DHT11 Climate (D9)    -> arduino/tests/DHT11_Climate/DHT11_Climate.ino
5. Buzzer & LED (D8/D13) -> arduino/tests/Indicators/Indicators.ino
6. CO Simulation Control -> arduino/tests/CO_Demo/CO_Demo.ino

# Serial Commands for Bench & Pi Testing (115200 baud):
#   CO_TEST        -> Triggers simulated CO emergency
#   CO_RESET       -> Clears simulated CO emergency
#   BUZZER_TEST    -> Chirps local buzzer
#   SILENCE_SIREN  -> Mutes active buzzer
#   RESET_ALARM    -> Clears local alarm flags`;
}

function buildBridgeCmd(baseUrl: string, deviceId: string, secret: string): string {
  return `BATHSAFE_API_URL="${baseUrl}" \\
BATHSAFE_DEVICE_ID="${deviceId}" \\
BATHSAFE_DEVICE_SECRET="${secret}" \\
node arduino/serial_bridge.mjs --port /dev/cu.usbmodem1101`;
}

export function HardwareControlPanel({
  devices,
  provisionedSecret,
  onProvisionedSecret,
  onRefresh,
  onToast,
  lang = 'en',
}: HardwareControlPanelProps) {
  const t = getCopy(lang);
  const [selectedTarget, setSelectedTarget] = useState<CodeTarget>('wifi');
  const [newDevId, setNewDevId] = useState('bathsafe-hub-02');
  const [newDevLabel, setNewDevLabel] = useState('Bathroom Door & CO Sensor Hub');
  const [thresholdDrafts, setThresholdDrafts] = useState<Record<string, number>>({});
  const [soundDrafts, setSoundDrafts] = useState<Record<string, number>>({});
  const [tempDrafts, setTempDrafts] = useState<Record<string, number>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

  const activeDeviceId = provisionedSecret?.deviceId ?? devices[0]?.deviceId ?? 'bathsafe-arduino-01';
  const activeSecret = provisionedSecret?.secret ?? 'bathsafe-arduino-demo-secret-2026';
  const baseUrl = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4000';

  const codeSnippet = useMemo(() => {
    if (selectedTarget === 'wifi') return buildWifiHubSketch(baseUrl, activeDeviceId, activeSecret);
    if (selectedTarget === 'uno_proto') return buildUnoPrototypeCode();
    if (selectedTarget === 'pi_bridge') return buildPiBridgeSetup(baseUrl, activeDeviceId, activeSecret);
    if (selectedTarget === 'tests') return buildSensorTestsGuide();
    if (selectedTarget === 'usb') return buildUsbHubSketch();
    return buildBridgeCmd(baseUrl, activeDeviceId, activeSecret);
  }, [activeDeviceId, activeSecret, baseUrl, selectedTarget]);

  async function sendControl(
    deviceId: string,
    patch: Parameters<typeof api.controlDevice>[1],
    feedback: string
  ) {
    setBusyId(deviceId);
    try {
      await api.controlDevice(deviceId, patch);
      await onRefresh();
      onToast(feedback);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 18, minWidth: 0 }}>
      <div className="card" style={{ minWidth: 0 }}>
        <div className="row-between" style={{ marginBottom: 12 }}>
          <div>
            <div className="eyebrow">{t.remoteSensorEyebrow}</div>
            <h2 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              <Cpu size={22} color="#113327" />
              {t.remoteSensorTitle}
            </h2>
          </div>
          <span className="badge badge-green">{devices.length} Sensor Hub(s)</span>
        </div>

        {devices.map((d) => {
          const thresholdVal = thresholdDrafts[d.deviceId] ?? d.coThresholdPpm ?? 70;
          const soundThresholdVal = soundDrafts[d.deviceId] ?? d.soundThresholdDb ?? 82;
          const tempThresholdVal = tempDrafts[d.deviceId] ?? d.tempThresholdC ?? 42;
          const armed = d.doorArmed ?? true;
          const humanArmed = d.humanSensorArmed ?? true;
          const soundArmed = d.soundArmed ?? true;
          const tempArmed = d.tempArmed ?? true;
          const humanPresent = d.humanPresent ?? false;
          const soundDb = d.lastSoundDb ?? 38;
          const liveTemp = d.pi?.temperatureC ?? d.lastTempC ?? 27.5;
          const liveHumidity = d.pi?.humidityPct ?? d.lastHumidityPct ?? null;
          return (
            <div key={d.deviceId} className="list-item" style={{ display: 'grid', gap: 12 }}>
              <div className="row-between">
                <div>
                  <strong>{sanitizeDeviceLabel(d.label)}</strong> (<code className="mono">{d.deviceId}</code>)
                  <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginTop: 4 }}>
                    Door: <strong>{d.doorState ?? 'closed'}</strong> · Motion/Human:{' '}
                    <strong>{humanPresent ? 'Inside' : 'Empty'}</strong> · Temp:{' '}
                    <strong className="mono">{Number(liveTemp).toFixed(1)}°C</strong>
                    {liveHumidity !== null ? ` (${Math.round(liveHumidity)}% RH)` : ''} · Sound:{' '}
                    <strong className="mono">{soundDb} dB</strong> · CO:{' '}
                    <strong className="mono">{d.lastPpm ?? 4} ppm</strong>
                    {d.pi?.distanceCm !== undefined && d.pi?.distanceCm !== null ? ` · Dist: ${Math.round(d.pi.distanceCm)} cm` : ''} · Sync:{' '}
                    {d.lastSeenAt ? new Date(d.lastSeenAt).toLocaleTimeString() : 'Awaiting ping'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className={`badge ${armed ? 'badge-green' : 'badge-amber'}`}>
                    {armed ? 'Door Auto-Start ARMED' : 'Door DISARMED'}
                  </span>
                  <span className={`badge ${humanArmed ? (humanPresent ? 'badge-blue' : 'badge-green') : 'badge-amber'}`}>
                    {humanArmed ? (humanPresent ? 'Occupancy: Inside' : 'Motion ARMED') : 'Motion OFF'}
                  </span>
                  <span className={`badge ${soundArmed ? 'badge-green' : 'badge-amber'}`}>
                    {soundArmed ? `Sound ARMED (${soundThresholdVal} dB)` : 'Sound OFF'}
                  </span>
                  <span className={`badge ${tempArmed ? (Number(liveTemp) >= tempThresholdVal ? 'badge-amber' : 'badge-green') : 'badge-amber'}`}>
                    {tempArmed ? `Temp ARMED (${tempThresholdVal}°C)` : 'Temp OFF'}
                  </span>
                  {d.pendingCommand && d.pendingCommand !== 'none' && (
                    <span className="badge badge-blue mono">Queued: {d.pendingCommand}</span>
                  )}
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <button
                  type="button"
                  className={armed ? 'btn btn-primary' : 'btn'}
                  disabled={busyId === d.deviceId}
                  onClick={() =>
                    sendControl(
                      d.deviceId,
                      { doorArmed: !armed },
                      `Smart Door Sensor ${!armed ? 'ARMED' : 'DISARMED'}.`
                    )
                  }
                >
                  <DoorOpen size={15} />
                  {armed ? t.disarmDoorBtn : t.armDoorBtn}
                </button>

                <button
                  type="button"
                  className={humanArmed ? 'btn btn-primary' : 'btn'}
                  disabled={busyId === d.deviceId}
                  onClick={() =>
                    sendControl(
                      d.deviceId,
                      { humanSensorArmed: !humanArmed },
                      `Door-to-Human Presence Sensor ${!humanArmed ? 'ARMED' : 'DISARMED'}.`
                    )
                  }
                >
                  <UserCheck size={15} />
                  {humanArmed ? 'Disarm Door→Human' : 'Arm Door→Human'}
                </button>

                <button
                  type="button"
                  className={soundArmed ? 'btn btn-primary' : 'btn'}
                  disabled={busyId === d.deviceId}
                  onClick={() =>
                    sendControl(
                      d.deviceId,
                      { soundArmed: !soundArmed },
                      `Acoustic Sound Detector ${!soundArmed ? 'ARMED' : 'DISARMED'}.`
                    )
                  }
                >
                  <Mic size={15} />
                  {soundArmed ? 'Disarm Sound Detector' : 'Arm Sound Detector'}
                </button>

                <button
                  type="button"
                  className={tempArmed ? 'btn btn-primary' : 'btn'}
                  disabled={busyId === d.deviceId}
                  onClick={() =>
                    sendControl(
                      d.deviceId,
                      { tempArmed: !tempArmed },
                      `Temperature Sensor ${!tempArmed ? 'ARMED' : 'DISARMED'}.`
                    )
                  }
                >
                  <Thermometer size={15} />
                  {tempArmed ? 'Disarm Temp Alert' : 'Arm Temp Alert'}
                </button>

                <button
                  type="button"
                  className="btn"
                  disabled={busyId === d.deviceId}
                  onClick={async () => {
                    setBusyId(d.deviceId);
                    try {
                      const out = await api.doorSensorEvent('entered');
                      await onRefresh();
                      onToast(out.message);
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  <UserCheck size={15} />
                  Entry → Start Timer
                </button>

                <button
                  type="button"
                  className="btn"
                  disabled={busyId === d.deviceId}
                  onClick={async () => {
                    setBusyId(d.deviceId);
                    try {
                      const out = await api.doorSensorEvent('exited');
                      await onRefresh();
                      onToast(out.message);
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  <LogOut size={15} />
                  Empty → Auto I&apos;m Out
                </button>

                <button
                  type="button"
                  className="btn"
                  disabled={busyId === d.deviceId}
                  onClick={async () => {
                    setBusyId(d.deviceId);
                    try {
                      const out = await api.simulateSound(Math.max(94, soundThresholdVal + 8), d.deviceId);
                      await onRefresh();
                      onToast(out.message);
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  <Activity size={15} />
                  Test Sound Email ({Math.max(94, soundThresholdVal + 8)} dB)
                </button>

                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busyId === d.deviceId}
                  onClick={async () => {
                    setBusyId(d.deviceId);
                    try {
                      const testTemp = Math.max(48, tempThresholdVal + 4);
                      const out = await api.simulateTemp(testTemp, d.deviceId);
                      await onRefresh();
                      onToast(out.message);
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  <Thermometer size={15} />
                  Test High Temp ({Math.max(48, tempThresholdVal + 4)}°C → Stop + Call)
                </button>

                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={busyId === d.deviceId}
                  onClick={async () => {
                    setBusyId(d.deviceId);
                    try {
                      await api.simulateCo(215);
                      await onRefresh();
                      onToast('CO alarm triggered: bath timer stopped, alerting contacts one by one.');
                    } finally {
                      setBusyId(null);
                    }
                  }}
                >
                  <AlertTriangle size={15} />
                  Test CO Alarm (1-by-1)
                </button>

                <button
                  type="button"
                  className="btn"
                  disabled={busyId === d.deviceId}
                  onClick={() =>
                    sendControl(
                      d.deviceId,
                      { command: 'test_siren' },
                      `Sent remote ring command to ${sanitizeDeviceLabel(d.label)}.`
                    )
                  }
                >
                  <Volume2 size={15} />
                  {t.ringBuzzerBtn}
                </button>

                <button
                  type="button"
                  className="btn"
                  disabled={busyId === d.deviceId}
                  onClick={() =>
                    sendControl(
                      d.deviceId,
                      { command: 'silence_siren' },
                      `Silenced buzzer on ${sanitizeDeviceLabel(d.label)}.`
                    )
                  }
                >
                  <VolumeX size={15} />
                  {t.silenceBuzzerBtn}
                </button>

                <button
                  type="button"
                  className="btn"
                  disabled={busyId === d.deviceId}
                  onClick={() =>
                    sendControl(
                      d.deviceId,
                      { command: 'reset_alarm' },
                      `Reset alarm state on ${sanitizeDeviceLabel(d.label)}.`
                    )
                  }
                >
                  <Bell size={15} />
                  {t.resetAlarmBtn}
                </button>

                <button
                  type="button"
                  className="btn"
                  disabled={busyId === d.deviceId}
                  onClick={async () => {
                    const creds = await api.rotateDeviceSecret(d.deviceId);
                    onProvisionedSecret(creds);
                    onToast(`Rotated security key for ${d.deviceId}.`);
                  }}
                >
                  <KeyRound size={15} />
                  {t.newKeyBtn}
                </button>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 10,
                  background: 'var(--bg)',
                  padding: '10px 12px',
                  borderRadius: 12,
                }}
              >
                <span style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                  {t.coThresholdLabel}: <code className="mono">{thresholdVal} ppm</code>
                </span>
                <input
                  type="range"
                  min={35}
                  max={300}
                  step={5}
                  value={thresholdVal}
                  onChange={(e) =>
                    setThresholdDrafts((prev) => ({
                      ...prev,
                      [d.deviceId]: Number(e.target.value),
                    }))
                  }
                  style={{ flex: 1, minWidth: 160, accentColor: 'var(--forest)' }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '7px 12px', fontSize: '0.82rem' }}
                  disabled={busyId === d.deviceId}
                  onClick={() =>
                    sendControl(
                      d.deviceId,
                      { coThresholdPpm: thresholdVal },
                      `Updated CO alert threshold to ${thresholdVal} ppm.`
                    )
                  }
                >
                  <ShieldCheck size={14} />
                  {t.applyThresholdBtn}
                </button>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 10,
                  background: 'var(--bg)',
                  padding: '10px 12px',
                  borderRadius: 12,
                }}
              >
                <span style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                  Sound Distress Threshold: <code className="mono">{soundThresholdVal} dB</code>
                </span>
                <input
                  type="range"
                  min={60}
                  max={115}
                  step={1}
                  value={soundThresholdVal}
                  onChange={(e) =>
                    setSoundDrafts((prev) => ({
                      ...prev,
                      [d.deviceId]: Number(e.target.value),
                    }))
                  }
                  style={{ flex: 1, minWidth: 160, accentColor: 'var(--forest)' }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '7px 12px', fontSize: '0.82rem' }}
                  disabled={busyId === d.deviceId}
                  onClick={() =>
                    sendControl(
                      d.deviceId,
                      { soundThresholdDb: soundThresholdVal },
                      `Updated Sound Detector trigger threshold to ${soundThresholdVal} dB.`
                    )
                  }
                >
                  <Mic size={14} />
                  Apply Sound Limit
                </button>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 10,
                  background: 'var(--bg)',
                  padding: '10px 12px',
                  borderRadius: 12,
                }}
              >
                <span style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                  High Temperature Alert Limit: <code className="mono">{tempThresholdVal}°C</code>
                </span>
                <input
                  type="range"
                  min={35}
                  max={70}
                  step={1}
                  value={tempThresholdVal}
                  onChange={(e) =>
                    setTempDrafts((prev) => ({
                      ...prev,
                      [d.deviceId]: Number(e.target.value),
                    }))
                  }
                  style={{ flex: 1, minWidth: 160, accentColor: 'var(--forest)' }}
                />
                <button
                  type="button"
                  className="btn btn-primary"
                  style={{ padding: '7px 12px', fontSize: '0.82rem' }}
                  disabled={busyId === d.deviceId}
                  onClick={() =>
                    sendControl(
                      d.deviceId,
                      { tempThresholdC: tempThresholdVal },
                      `Updated High Temperature threshold to ${tempThresholdVal}°C.`
                    )
                  }
                >
                  <Thermometer size={14} />
                  Apply Temp Limit
                </button>
              </div>

              {d.pi && d.pi.events.length > 0 && (
                <div style={{ background: 'var(--bg)', padding: '10px 12px', borderRadius: 12 }}>
                  <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: 6 }}>
                    LIVE SENSOR GATEWAY EVENTS
                  </div>
                  <div style={{ display: 'grid', gap: 4 }}>
                    {d.pi.events.slice(0, 4).map((ev) => (
                      <div key={ev.id} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem' }}>
                        <span>{ev.message}</span>
                        <span className="mono" style={{ color: 'var(--text-muted)' }}>
                          {new Date(ev.at).toLocaleTimeString()}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}

        <form
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 10,
            marginTop: 12,
          }}
          onSubmit={async (e) => {
            e.preventDefault();
            const res = await api.registerDevice(newDevId, newDevLabel);
            onProvisionedSecret(res);
            await onRefresh();
            onToast(`Paired ${res.deviceId}.`);
          }}
        >
          <input
            className="input"
            value={newDevId}
            onChange={(e) => setNewDevId(e.target.value)}
            placeholder="Sensor Hub ID (e.g. bathsafe-hub-02)"
            required
          />
          <input
            className="input"
            value={newDevLabel}
            onChange={(e) => setNewDevLabel(e.target.value)}
            placeholder="Sensor Location Label"
            required
          />
          <button className="btn btn-primary" type="submit">
            <Plus size={16} />
            {t.pairSensorHubBtn}
          </button>
        </form>
      </div>

      {/* Collapsible Setup Code for Hardware Pairing */}
      <details className="card" style={{ minWidth: 0, overflow: 'hidden' }}>
        <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: '0.96rem', listStyle: 'none', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>Developer Setup: Copy Sensor Hub Firmware Code ({activeDeviceId})</span>
          <span className="badge badge-green">Expand</span>
        </summary>
        <div style={{ marginTop: 14 }}>
          <div className="row-between" style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {(
                [
                  ['wifi', 'WiFi Multi-Sensor Code'],
                  ['uno_proto', 'Bench Prototype Sketch'],
                  ['pi_bridge', 'Pi Gateway Bridge'],
                  ['tests', '6 Sensor Tests'],
                  ['usb', 'USB Serial Hub Code'],
                  ['bridge', 'USB Bridge Command'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  className={`nav-pill-btn ${selectedTarget === id ? 'active' : ''}`}
                  onClick={() => setSelectedTarget(id)}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                void navigator.clipboard.writeText(codeSnippet);
                setCopiedCode(true);
                onToast('Copied firmware code to clipboard.');
                window.setTimeout(() => setCopiedCode(false), 2500);
              }}
            >
              {copiedCode ? <Check size={16} /> : <Copy size={16} />}
              {copiedCode ? 'Copied Code ✓' : 'Copy Code'}
            </button>
          </div>

          <pre
            className="code-block"
            style={{
              width: '100%',
              maxWidth: '100%',
              minWidth: 0,
              maxHeight: 360,
              overflow: 'auto',
              whiteSpace: 'pre',
              fontSize: '0.76rem',
              lineHeight: 1.45,
            }}
          >
            {codeSnippet}
          </pre>
        </div>
      </details>
    </div>
  );
}
