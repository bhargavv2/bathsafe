#pragma once
#include <DHT.h>
DHT dht(9, DHT11);
float temp = NAN, hum = NAN;
unsigned long lastTemp = 0;

void updateClimate(unsigned long now) {
  if (now - lastTemp < 2500) return;
  lastTemp = now;
  temp = dht.readTemperature();
  hum = dht.readHumidity();
}
