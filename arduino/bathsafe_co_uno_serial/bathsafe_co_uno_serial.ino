/*
 * BathSafe Unified Smart Door + CO Detector Node (Arduino Uno / Nano USB Serial)
 * -----------------------------------------------------------------------------
 * Connect via USB to your computer and run:
 *   node arduino/serial_bridge.mjs --port /dev/cu.usbmodemXXXX
 *
 * Wiring:
 *   - CO Test Push Button      : D2  -> GND (INPUT_PULLUP)
 *   - Smart Door Reed / PIR    : D3  -> GND (LOW = Door Open / Entered)
 *   - MQ-7 / MQ-2 Analog Out   : A0
 *   - Red Alarm LED (+220 ohm) : D8  -> LED -> GND
 *   - Green Armed LED          : D9  -> LED -> GND
 *   - Piezo Buzzer (+)         : D10 -> Buzzer -> GND
 */

const int PIN_BUTTON    = 2;
const int PIN_DOOR_REED = 3;
const int PIN_MQ_ANALOG = A0;
const int PIN_LED_RED   = 8;
const int PIN_LED_GREEN = 9;
const int PIN_BUZZER    = 10;

int coThresholdPpm = 70;
bool doorArmed = true;
bool sirenSilenced = false;
bool lastDoorOpen = false;

unsigned long lastCoMs = 0;
unsigned long lastDoorMs = 0;
unsigned long lastTelemetryMs = 0;

void soundLocalSiren(int pulses, int freqHz) {
  if (sirenSilenced) return;
  digitalWrite(PIN_LED_GREEN, LOW);
  for (int i = 0; i < pulses; i++) {
    digitalWrite(PIN_LED_RED, HIGH);
    tone(PIN_BUZZER, freqHz, 200);
    delay(240);
    digitalWrite(PIN_LED_RED, LOW);
    delay(120);
  }
  noTone(PIN_BUZZER);
  digitalWrite(PIN_LED_GREEN, doorArmed ? HIGH : LOW);
}

void handleSerialAppCommand(String cmd) {
  cmd.trim();
  if (cmd == "TEST_SIREN") {
    sirenSilenced = false;
    soundLocalSiren(4, 2400);
  } else if (cmd == "SILENCE_SIREN" || cmd == "RESET_ALARM") {
    sirenSilenced = (cmd == "SILENCE_SIREN");
    noTone(PIN_BUZZER);
    digitalWrite(PIN_LED_RED, LOW);
  } else if (cmd == "ARM_DOOR") {
    doorArmed = true;
    digitalWrite(PIN_LED_GREEN, HIGH);
  } else if (cmd == "DISARM_DOOR") {
    doorArmed = false;
    digitalWrite(PIN_LED_GREEN, LOW);
  } else if (cmd.startsWith("THRESHOLD:")) {
    int val = cmd.substring(10).toInt();
    if (val >= 25 && val <= 1000) coThresholdPpm = val;
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_DOOR_REED, INPUT_PULLUP);
  pinMode(PIN_LED_RED, OUTPUT);
  pinMode(PIN_LED_GREEN, OUTPUT);
  pinMode(PIN_BUZZER, OUTPUT);

  digitalWrite(PIN_LED_GREEN, HIGH);
  digitalWrite(PIN_LED_RED, LOW);
  lastDoorOpen = (digitalRead(PIN_DOOR_REED) == LOW);
  Serial.println("{\"event\":\"ready\",\"device\":\"uno_serial_unified\"}");
}

void loop() {
  while (Serial.available()) {
    String line = Serial.readStringUntil('\n');
    handleSerialAppCommand(line);
  }

  unsigned long now = millis();
  int rawAdc = analogRead(PIN_MQ_ANALOG);
  int ppm = map(rawAdc, 0, 1023, 0, 500);
  bool buttonPressed = (digitalRead(PIN_BUTTON) == LOW);
  bool doorOpen = (digitalRead(PIN_DOOR_REED) == LOW);

  if ((buttonPressed || ppm >= coThresholdPpm) && (now - lastCoMs > 10000)) {
    lastCoMs = now;
    sirenSilenced = false;
    const char* src = buttonPressed ? "test_button" : "mq_sensor";
    int sendPpm = buttonPressed ? max(210, coThresholdPpm + 50) : ppm;

    Serial.print("{\"event\":\"co_alarm\",\"ppm\":");
    Serial.print(sendPpm);
    Serial.print(",\"source\":\"");
    Serial.print(src);
    Serial.println("\"}");

    soundLocalSiren(6, 2200);
  }

  if (doorOpen != lastDoorOpen && (now - lastDoorMs > 800)) {
    lastDoorMs = now;
    lastDoorOpen = doorOpen;
    if (doorArmed) {
      tone(PIN_BUZZER, doorOpen ? 1200 : 880, 90);
    }
    Serial.print("{\"event\":\"door\",\"state\":\"");
    Serial.print(doorOpen ? "entered" : "exited");
    Serial.print("\",\"ppm\":");
    Serial.print(ppm);
    Serial.println("}");
  }

  if (now - lastTelemetryMs > 3000) {
    lastTelemetryMs = now;
    Serial.print("{\"event\":\"telemetry\",\"ppm\":");
    Serial.print(ppm);
    Serial.print(",\"doorState\":\"");
    Serial.print(doorOpen ? "open" : "closed");
    Serial.println("\"}");
  }

  delay(40);
}
