// Send B to request two short beeps and LED flashes.
const byte BUZZER_PIN = 8, LED_PIN = 13;
const bool ACTIVE_BUZZER = false;
void setup() {
  Serial.begin(115200);
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(LED_PIN, OUTPUT);
  Serial.println(F("Send B to test buzzer and LED"));
}
void loop() {
  if (Serial.read() != 'B') return;
  for (byte i = 0; i < 2; ++i) {
    digitalWrite(LED_PIN, HIGH);
    if (ACTIVE_BUZZER) digitalWrite(BUZZER_PIN, HIGH);
    else tone(BUZZER_PIN, 2300);
    delay(150);
    noTone(BUZZER_PIN);
    digitalWrite(BUZZER_PIN, LOW);
    digitalWrite(LED_PIN, LOW);
    delay(150);
  }
  Serial.println(F("Two pulses sent"));
}
