#pragma once
const byte BUZZER_PIN = 8, LED_PIN = 13;
const bool ACTIVE_BUZZER = false;
bool buzzing = false, muted = false;
byte beeps = 0;
unsigned long offAt = 0, beepStart = 0;

void beginIndicators() {
  pinMode(BUZZER_PIN, OUTPUT);
  pinMode(LED_PIN, OUTPUT);
}

void chirp(byte count, unsigned long now) {
  beeps = count;
  beepStart = now;
}

void updateIndicators(unsigned long now, bool alarm, bool moving) {
  bool on = !muted && (alarm ? now % 600 < 350 :
                       (beeps && (now - beepStart) % 300 < 150));
  digitalWrite(LED_PIN, alarm ? now % 500 < 250 : moving);
  if (on == buzzing) return;
  buzzing = on;
  if (on) {
    if (ACTIVE_BUZZER) digitalWrite(BUZZER_PIN, HIGH);
    else tone(BUZZER_PIN, 2300);
  } else {
    noTone(BUZZER_PIN);
    digitalWrite(BUZZER_PIN, LOW);
    offAt = now;
  }
}
