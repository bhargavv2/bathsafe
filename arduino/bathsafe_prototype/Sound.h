#pragma once
#include <avr/interrupt.h>
const byte SOUND_PIN = 5;
const int SOUND_ACTIVE_LEVEL = LOW;
volatile bool pulseDetected = false;
bool soundAlarm = false, soundReady = false;
unsigned long soundStart = 0, quietStart = 0;

// D5 is PCINT21 on the ATmega328P. Capture short threshold pulses.
ISR(PCINT2_vect) {
  if (digitalRead(SOUND_PIN) == SOUND_ACTIVE_LEVEL) pulseDetected = true;
}

void beginSound() {
  pinMode(SOUND_PIN, INPUT);
  PCIFR = _BV(PCIF2);
  PCMSK2 |= _BV(PCINT21);
  PCICR |= _BV(PCIE2);
}

bool updateSound(unsigned long now, bool suppress) {
  noInterrupts();
  bool hit = pulseDetected;
  pulseDetected = false;
  interrupts();
  if (soundAlarm && now - soundStart >= 8000) soundAlarm = false;
  if (suppress || soundAlarm) {
    soundReady = false;
    quietStart = now;
  } else if (!hit && digitalRead(SOUND_PIN) != SOUND_ACTIVE_LEVEL) {
    if (now - quietStart >= 200) soundReady = true;
  } else {
    quietStart = now;
    if (soundReady) {
      soundReady = false;
      soundAlarm = true;
      soundStart = now;
      return true;
    }
  }
  return false;
}
