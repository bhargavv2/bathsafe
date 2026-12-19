# BathSafe Uno | Sensor tests and final upload

Run these tests on a dry bench with the **Arduino Uno R3 (ATmega328P)**. Keep the existing wiring attached. The Pi and dashboard are unnecessary for the six local tests. CO is simulated. Never use combustion or gas to test this prototype.

## Before the first upload

1. Download and extract the whole repository. Each test folder contains a standalone sketch. Opening a single test replaces the running program only when you click **Upload**.
2. Stop the Pi bridge with **Ctrl+C**. Connect the Uno to the computer running Arduino IDE using a USB data cable. Power down before changing wiring. Verify each module’s supply rating and common ground. Keep the Uno’s echo signal off the Pi GPIO pins.
3. In Library Manager install **DHT sensor library by Adafruit** and **Adafruit Unified Sensor**. Only the climate test and combined sketch need these libraries.
4. Select **Tools → Board → Arduino AVR Boards → Arduino Uno** and choose the board’s port. Open the linked sketch from your extracted copy. Click **Verify**, then **Upload**.
5. Open Serial Monitor at **115200 baud** with **Newline**. Repeat steps 4 and 5 for each test. These are expected results. Record the readings from your own board before moving on.

## 1. PIR motion on D2

[Open PIR_Motion.ino](PIR_Motion/PIR_Motion.ino) · [Final motion logic](../bathsafe_prototype/Motion.h)

1. Connect PIR OUT to D2. Wait 60 seconds after reset and leave the detection area clear.
2. Walk across the field of view, then step away and wait for the PIR module’s hold time.
3. Look for `PIR: motion` followed by `PIR: clear`. Output appears only when the state changes.

If the state stays high, reduce the module’s hold time if adjustable and move away from heat sources.

## 2. Ultrasonic ranging on D6 and D7

[Open Ultrasonic.ino](Ultrasonic/Ultrasonic.ino) · [Final crossing logic](../bathsafe_prototype/Distance.h)

1. Connect HC-SR04 TRIG to D6 and ECHO to D7. Aim at a flat board about 60 cm away.
2. Move a second flat target to 25 cm, then 40 cm, then remove it.
3. Check for `CLEAR → NEAR → GAP → CLEAR`. Compare the printed distance with a ruler.

| Reading | Interpretation |
|---|---|
| 2 to 35 cm | Near target |
| Above 35 and below 45 cm | Gap between thresholds |
| 45 to 400 cm | Clear path with a valid reflection |
| Missing echo or outside range | Invalid. The combined sketch cancels this crossing. |

If the monitor prints `Invalid echo`, check TRIG and ECHO, target angle and the background reflector. Open air may return no echo.

## 3. Digital sound threshold on D5

[Open Sound_DO.ino](Sound_DO/Sound_DO.ino) · [Final sound logic](../bathsafe_prototype/Sound.h)

1. Use the microphone module’s **DO** terminal on D5. Keep the buzzer quiet. Observe the idle value for several seconds.
2. The default active level is LOW. Expect `DO: 1 | READY` at rest. If the module is active HIGH, set `SOUND_ACTIVE_LEVEL` to HIGH in both the test and Sound.h and upload again.
3. Clap once at a comfortable distance. Look for `Sound threshold crossed`. Wait for READY, then repeat.
4. If it triggers constantly or misses claps, adjust the comparator potentiometer in small increments. Aim for quiet idle and repeatable detection.

The module reports threshold crossings. It cannot identify a scream, determine pitch or measure calibrated decibels.

## 4. DHT11 temperature and humidity on D9

[Open DHT11_Climate.ino](DHT11_Climate/DHT11_Climate.ino) · [Final climate logic](../bathsafe_prototype/Climate.h)

1. Confirm the module is a DHT11 and connect DATA to D9. Three pin labels alone do not identify the model.
2. Wait for three readings, spaced 2.5 seconds apart. Example output is `27.50 C | 58.00 % RH`.
3. Compare with room conditions. For `DHT read failed`, verify model, power, common ground and the data pull-up required by your module. For a confirmed DHT22, change the sensor type in both files.

## 5. Buzzer on D8 and LED on D13

[Open Indicators.ino](Indicators/Indicators.ino) · [Final indicator logic](../bathsafe_prototype/Indicators.h)

1. Use the onboard D13 LED or an external LED with a series resistor. Use a compatible buzzer module or suitable driver on D8. Never power a high-current buzzer directly from a pin.
2. Send `B`. Expect two short beeps and two flashes. `Two pulses sent` confirms the command ran. Check the physical outputs separately.
3. The default is a passive piezo at 2300 Hz. For an active-high self-driven module, set `ACTIVE_BUZZER` to true in the test and Indicators.h. Check polarity and ground if silent.

## 6. Simulated CO using Serial Monitor

[Open CO_Demo.ino](CO_Demo/CO_Demo.ino) · [Final simulation logic](../bathsafe_prototype/CoDemo.h)

1. Send `CO_TEST`. Expect `CO DEMO: ALARM` and a steady D13 LED.
2. Send `CO_RESET`. Expect `CO DEMO: IDLE` and the LED off.

This isolated test uses just the LED. The combined sketch adds a pulsing buzzer and flashing LED. No gas concentration is measured. Use a certified CO alarm for actual protection.

## 7. Final code and integration test

[Open the final sketch](../bathsafe_prototype/bathsafe_prototype.ino) · [Download the complete project](https://github.com/Anish22-vs/BATHSAFE-/archive/refs/heads/main.zip)

Open **arduino/bathsafe_prototype/bathsafe_prototype.ino** from the extracted folder. Keep all six sibling headers beside it. Arduino IDE compiles them together. Upload this sketch last and reopen Serial Monitor at 115200 baud. Verify the following in order.

| Action | Expected result |
|---|---|
| Start with an empty room and a clear reflector. Wait 60 seconds. | A status block every 3 seconds with motion, distance, occupancy, counts, sound, temperature, humidity and CO demo state. |
| Walk across the PIR and place a target within 35 cm for half a second, then clear the path to at least 45 cm. | `[ENTRY] Inferred entry`, one beep and occupied = 1. |
| Repeat a complete crossing after the first beep. | `[EXIT] Inferred exit`, two beeps and occupied = 0. |
| Wait at least one quiet second after beeps. Clap once. | `[ALERT] Loud sound - possible distress` and an approximately 8-second pulsing alarm. Sound detection pauses during local alarms and rearms after quiet. |
| Send `CO_TEST`, then `SILENCE_SIREN`, then `CO_RESET`. | The demo pulses, goes silent while the LED keeps flashing, then clears. |
| Send `RESET_ALARM` followed by `BUZZER_TEST`. | Alarms clear and the buzzer gives two short pulses. |

The crossing logic needs three clear samples, two near samples and three clear samples, spaced about 60 ms apart. PIR motion must be present or have occurred within four seconds of clearing. A single beam cannot measure direction or door position. It alternates entry and exit estimates. Send `EMPTY` only after confirming the room is empty to resynchronize the estimate. This preserves the counts. Resetting the board clears them.

**Finish with the Pi.** Close Serial Monitor, return the USB cable to the Pi and follow the [gateway guide](../../raspberry-pi/README.md). Opening the port can reset the Uno. Allow another minute before testing. Verify local events first, then dashboard receipt and phone delivery separately. Only the combined sketch supplies the full bridge protocol.
