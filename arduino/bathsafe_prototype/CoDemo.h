#pragma once
// Software demonstration only. No gas sensor is connected.
bool coDemo = false;

void setCoDemo(bool enabled) {
  if (coDemo == enabled) return;
  coDemo = enabled;
  if (enabled) Serial.println(F("[CO DEMO] Simulated alarm only"));
  else Serial.println(F("[CO] Simulation cleared"));
}
