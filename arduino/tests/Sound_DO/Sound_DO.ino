// D5 digital comparator only. Keep the buzzer silent during calibration.
#include <avr/interrupt.h>
const byte SOUND_PIN = 5;
const int SOUND_ACTIVE_LEVEL = LOW;
volatile bool hit = false;
unsigned long lastReport = 0, quietSince = 0;
bool ready = false;
ISR(PCINT2_vect) {
  if (digitalRead(SOUND_PIN) == SOUND_ACTIVE_LEVEL) hit = true;
}
void setup() {
  Serial.begin(115200);
  pinMode(SOUND_PIN, INPUT);
  PCIFR = _BV(PCIF2);
  PCMSK2 |= _BV(PCINT21);
  PCICR |= _BV(PCIE2);
}
void loop() {
  unsigned long now = millis();
  noInterrupts();
  bool pulseSeen = hit;
  hit = false;
  interrupts();
  int level = digitalRead(SOUND_PIN);
  if (pulseSeen || level == SOUND_ACTIVE_LEVEL) {
    if (ready) Serial.println(F("Sound threshold crossed"));
    ready = false;
    quietSince = now;
  } else if (now - quietSince >= 200) ready = true;
  if (now - lastReport >= 1000) {
    lastReport = now;
    Serial.print(F("DO: "));
    Serial.print(level);
    Serial.println(ready ? F(" | READY") : F(" | waiting for quiet"));
  }
}
