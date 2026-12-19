#pragma once
const byte PIR_PIN = 2;
bool motion = false, pirReady = false, recentMotion = false;
unsigned long lastMotion = 0;

void updateMotion(unsigned long now) {
  if (now >= 60000UL) pirReady = true;
  motion = pirReady && digitalRead(PIR_PIN) == HIGH;
  if (motion) {
    recentMotion = true;
    lastMotion = now;
  } else if (now - lastMotion > 4000UL) {
    recentMotion = false;
  }
}
