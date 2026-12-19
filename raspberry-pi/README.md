# Raspberry Pi USB gateway

Connect the Uno to an Ethernet-connected Pi by **USB data cable**. Leave the existing sensor wiring on the Uno. Run the following in a Raspberry Pi OS terminal or SSH session, with the Arduino Serial Monitor closed. Python 3 on Linux is sufficient.

```sh
git clone https://github.com/Anish22-vs/BATHSAFE-.git bathsafe-pi
cd bathsafe-pi/raspberry-pi
python3 bridge.py
```

Local preview prints the Uno output at 115200 baud without sending requests. Opening USB can reset the Uno. Begin with an empty room and wait 60 seconds. Pass across the ultrasonic beam while moving in front of the PIR. Check for entry and exit lines. Wait for the buzzer to stop before testing noise. Ctrl+C stops the program. If several serial ports exist, append `--port /dev/ttyACM0` with the correct device. Check `ls -l /dev/serial/by-id/`, cable, port ownership and the dialout group if the port cannot open.

## Pair a dedicated hub

1. Deploy both the API and frontend from this revision to the same HTTPS origin. Use a private account. Turn off Elder Mode if needed. Open **Preferences & Emergency Setup**, choose a unique hub ID and location and press **Pair New Sensor Hub**. A unique ID prevents collisions with another device. Avoid the shared guest account.
2. Expand **Developer Setup → USB Bridge Command** and read the new 48-character secret and device ID locally. Do not run that older command, post the key in chat or commit it. If lost, rotate the key for this hub only.
3. Run `python3 bridge.py --setup`. Enter the HTTPS origin without /api, ID and secret. Settings are stored outside Git in ~/.config/bathsafe/pi.json with mode 0600. Keep the Pi clock synchronized.
4. Run `python3 bridge.py --live`. Look for **Heartbeat OK**, then the Pi card with eight recent events. Allow 15 seconds for the first dashboard poll. Entry/exit are inferred and noise is a digital threshold. The dashboard shows the server receipt time. Commands for test, silence and reset are relayed to the Uno.
5. Optional owner alerts: enable notifications in BathSafe on the intended device and run `python3 bridge.py --live --push`. Real entry, exit and noise events can notify subscribed devices on that account. Door/sound disarm suppresses the corresponding push. Local alarms are independent. A push count is provider acceptance, not proof of delivery.

This bridge does not start or close sessions, send messages to contacts or trigger emergency escalation. Start a timer manually if wanted. Simulations only appear in the dashboard feed. CO is unmeasured. Never rely on inferred occupancy or the digital microphone for life safety. Keep the prototype on a dry bench.

## Compatibility and troubleshooting

* For the older backend use `python3 bridge.py --live --legacy` for inferred occupancy and heartbeat only. Ignore default sound/CO readings on older dashboards. No Pi event history or push in legacy mode.
* HTTP 400 can indicate an older schema. A 401 suggests a key, clock or pairing issue. A 404 can indicate the wrong site, an absent API or an unregistered hub. Use durable storage for a hosted deployment. The Vercel /tmp fallback can lose pairing and events across instances.
* The program reconnects after a USB disconnect. It retries failed requests after five seconds. Up to 64 unsent events are held in memory for 30 seconds and lost on restart or disconnect. Simultaneous writes and outages may lose events. The app's numeric dB and CO controls do not calibrate the Uno.
* Run offline tests from this folder with `python3 -B -m unittest -v`.
