// Software simulation only. No CO measurement or gas exposure.
char command[16];
byte used = 0;
bool overflow = false;
void setup() {
  Serial.begin(115200);
  pinMode(13, OUTPUT);
  Serial.println(F("Simulation only. Send CO_TEST or CO_RESET with newline."));
}
void loop() {
  if (!Serial.available()) return;
  char ch = Serial.read();
  if (ch != '\r' && ch != '\n') {
    if (used < sizeof(command) - 1) command[used++] = ch;
    else overflow = true;
    return;
  }
  command[used] = 0;
  if (!overflow && !strcmp(command, "CO_TEST")) {
    digitalWrite(13, HIGH);
    Serial.println(F("CO DEMO: ALARM"));
  } else if (!overflow && !strcmp(command, "CO_RESET")) {
    digitalWrite(13, LOW);
    Serial.println(F("CO DEMO: IDLE"));
  } else if (used) Serial.println(F("Use CO_TEST or CO_RESET"));
  used = 0;
  overflow = false;
}
