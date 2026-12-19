#include <DHT.h>
DHT dht(9, DHT11);
void setup() {
  Serial.begin(115200);
  dht.begin();
}
void loop() {
  delay(2500);
  float temp = dht.readTemperature();
  float hum = dht.readHumidity();
  if (isnan(temp) || isnan(hum)) {
    Serial.println(F("DHT read failed"));
    return;
  }
  Serial.print(temp);
  Serial.print(F(" C | "));
  Serial.print(hum);
  Serial.println(F(" % RH"));
}
