# BathSafe Uno R3 bench prototype

[Six standalone tests with expected output](tests/README.md) · [Final sketch](bathsafe_prototype/bathsafe_prototype.ino) · [All final modules](bathsafe_prototype/) · [Raspberry Pi bridge](../raspberry-pi/README.md)

For the PIR, ultrasonic, microphone and DHT11 build, use the links above. CO is simulated. The alternate examples below use **different pins, hardware and protocols**. Keep their wiring separate.

---

# BathSafe Unified Hardware: Smart Door Sensor + CO Detector

Supports **bidirectional App Control** (arm/disarm door auto-start, adjust CO PPM threshold, ring/silence physical piezo buzzer remotely) over HMAC-SHA256.

1. **`bathsafe_co_esp32/bathsafe_co_esp32.ino`** — Standalone WiFi ESP32 sketch (`WiFi.h` + `HTTPClient.h` + built-in `mbedtls` HMAC-SHA256). Reads Smart Door Reed Switch (`GPIO 5`), MQ-7/MQ-2 CO Sensor (`GPIO 34`), Push Button (`GPIO 4`), and polls `POST /api/devices/heartbeat` every 3s for App commands.
2. **`bathsafe_co_uno_serial/bathsafe_co_uno_serial.ino` + `serial_bridge.mjs`** — USB Serial sketch + bidirectional Node bridge for Arduino Uno / Nano.

## Wiring (ESP32 & Arduino Uno)

| Component | ESP32 Pin | Arduino Uno Pin | Notes |
|---|---|---|---|
| CO Test Push Button | `GPIO 4` -> `GND` | `D2` -> `GND` | Internal `INPUT_PULLUP` |
| Smart Door Reed Switch / PIR | `GPIO 5` -> `GND` | `D3` -> `GND` | `LOW` = Door Open / Entered |
| MQ-7 / MQ-2 Analog Out | `GPIO 34` | `A0` | Needs 5V VCC & common GND |
| Red Alarm LED (+220Ω) | `GPIO 26` | `D8` | Flashes during CO alarm |
| Green Armed LED (+220Ω) | `GPIO 27` | `D9` | Solid ON when Door Sensor Armed |
| Active Piezo Buzzer | `GPIO 25` | `D10` | Local siren + App remote ring/silence |

> **Tip:** Open **Watch & Alexa → Hardware Control & Paste-Ready Code** inside the BathSafe web app to copy the ESP32 or Arduino sketch with your live server URL, `DEVICE_ID`, and `DEVICE_SECRET` already filled in!
