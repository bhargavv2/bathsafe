// Uno D2, 115200 baud. Allow a minute for the PIR to settle.
const byte PIR_PIN = 2;
int previous = -1;
void setup() {
  Serial.begin(115200);
  pinMode(PIR_PIN, INPUT);
  Serial.println(F("PIR warming up for 60 seconds"));
  delay(60000UL);
}
void loop() {
  int current = digitalRead(PIR_PIN);
  if (current != previous) {
    Serial.println(current ? F("PIR: motion") : F("PIR: clear"));
    previous = current;
  }
  delay(20);
}
