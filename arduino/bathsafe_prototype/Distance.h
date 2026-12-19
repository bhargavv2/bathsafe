#pragma once
const byte TRIG_PIN = 6, ECHO_PIN = 7;
float cm = -1;
unsigned long lastRange = 0;
byte nearSamples = 0, clearSamples = 0;
bool armed = false, blocked = false;

void beginDistance() {
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
}

void resetPassage() {
  nearSamples = clearSamples = 0;
  armed = blocked = false;
}

// Require a stable clear path, a close target, then a clear path again.
bool passageCompleted(unsigned long now, bool enabled) {
  if (now - lastRange < 60) return false;
  lastRange = now;
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);
  unsigned long us = pulseIn(ECHO_PIN, HIGH, 25000UL);
  cm = us ? us * 0.01715f : -1;
  if (!enabled) return false;
  if (cm < 2 || cm > 400) {
    resetPassage();  // Missing echo cannot confirm a crossing.
    return false;
  }
  if (cm <= 35) {
    if (nearSamples < 2) ++nearSamples;
  } else nearSamples = 0;
  if (cm >= 45) {
    if (clearSamples < 3) ++clearSamples;
  } else clearSamples = 0;
  if (armed && nearSamples == 2) {
    blocked = true;
    armed = false;
  }
  if (clearSamples == 3) {
    bool completed = blocked;
    blocked = false;
    armed = true;
    return completed;
  }
  return false;
}
