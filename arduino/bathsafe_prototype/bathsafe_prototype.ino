// BathSafe bench prototype, Arduino Uno R3 (ATmega328P).
// Open this sketch with all sibling headers. Serial labels are read by the Pi.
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
  if (!strcmp(cmd, "CO_TEST")) {
    setCoDemo(true);
    muted = false;
  } else if (!strcmp(cmd, "CO_RESET")) {
    setCoDemo(false);
  } else if (!strcmp(cmd, "RESET_ALARM")) {
    setCoDemo(false);
    soundAlarm = false;
    beeps = 0;
    muted = false;
  } else if (!strcmp(cmd, "SILENCE_SIREN")) {
    muted = true;
  } else if (!strcmp(cmd, "EMPTY")) {
    occupied = false;
    resetPassage();
  } else if (!strcmp(cmd, "BUZZER_TEST")) {
    muted = false;
    chirp(2, now);
  }
}

// Read complete lines without pausing the sensors for an incomplete command.
void checkSerial(unsigned long now) {
  static char line[24];
  static byte length = 0;
  static bool overflow = false;
  while (Serial.available()) {
    char ch = Serial.read();
    if (ch == '\n' || ch == '\r') {
      line[length] = 0;
      if (length && !overflow) handleCommand(line, now);
      length = 0;
      overflow = false;
    } else if (length < sizeof(line) - 1) {
      line[length++] = ch;
    } else {
      overflow = true;
    }
  }
}

void reportStatus() {
  Serial.println(F("--- BATHSAFE LIVE ---"));
  Serial.print(F("Motion: ")); Serial.println(motion);
  Serial.print(F("Distance cm (-1 invalid): ")); Serial.println(cm);
  Serial.print(F("Occupied (inferred): ")); Serial.println(occupied);
  Serial.print(F("Entries / exits: ")); Serial.print(entries);
  Serial.print('/'); Serial.println(exits);
  Serial.print(F("Sound DO: ")); Serial.println(digitalRead(SOUND_PIN));
  Serial.print(F("Temperature C: ")); Serial.println(temp);
  Serial.print(F("Humidity %: ")); Serial.println(hum);
  Serial.print(F("CO DEMO: ")); Serial.println(coDemo ? F("ALARM") : F("IDLE"));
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
    if (occupied) {
      ++entries;
      Serial.println(F("[ENTRY] Inferred entry"));
      chirp(1, now);
    } else {
      ++exits;
      Serial.println(F("[EXIT] Inferred exit"));
      chirp(2, now);
    }
  }
  if (beeps && now - beepStart >= 300UL * beeps) beeps = 0;
  if (updateSound(now, buzzing || coDemo || beeps || now - offAt < 300)) {
    muted = false;
    Serial.println(F("[ALERT] Loud sound - possible distress"));
  }
  updateIndicators(now, coDemo || soundAlarm, motion);
  updateClimate(now);
  if (now - lastStatus >= 3000) {
    lastStatus = now;
    reportStatus();
  }
}
