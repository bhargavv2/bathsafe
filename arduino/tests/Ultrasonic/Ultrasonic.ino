// HC-SR04 on an Uno R3. Aim at a flat target.
const byte TRIG_PIN = 6, ECHO_PIN = 7;
void setup() {
  Serial.begin(115200);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
}
void loop() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  unsigned long us = pulseIn(ECHO_PIN, HIGH, 25000UL);
  float cm = us * 0.01715f;
  if (cm < 2 || cm > 400) Serial.println(F("Invalid echo"));
  else {
    Serial.print(cm);
    if (cm <= 35) Serial.println(F(" cm | NEAR"));
    else if (cm >= 45) Serial.println(F(" cm | CLEAR"));
    else Serial.println(F(" cm | GAP"));
  }
  delay(200);
}
