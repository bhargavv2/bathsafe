"""BathSafe Uno -> Raspberry Pi OS -> signed BathSafe dashboard heartbeats."""
import argparse
import collections
import fcntl
import getpass
import glob
import hashlib
import hmac
import json
import math
import os
from pathlib import Path
import re
import select
import ssl
import sys
import termios
import time
import tty
import urllib.error
import urllib.request
import urllib.parse
import uuid

CONFIG = Path.home() / ".config/bathsafe/pi.json"
COMMANDS = {"test_siren": b"BUZZER_TEST\n", "silence_siren": b"SILENCE_SIREN\n",
            "reset_alarm": b"RESET_ALARM\n"}


def configure():
    base = input("Your BathSafe HTTPS origin (no /api): ").strip().rstrip("/")
    url = urllib.parse.urlsplit(base)
    if (url.scheme != "https" or not url.hostname or url.username or url.password
            or url.path or url.query or url.fragment):
        sys.exit("Use a trusted HTTPS origin, e.g. https://your-app.vercel.app")
    device = input("Paired hub ID: ").strip()
    secret = getpass.getpass("New hub secret (hidden): ").strip()
    if not re.fullmatch(r"[a-zA-Z0-9_-]{3,64}", device) or not re.fullmatch(r"[0-9a-fA-F]{48}", secret):
        sys.exit("Use a freshly paired personal device ID and its 48-character key.")
    CONFIG.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = CONFIG.with_name("pi-" + uuid.uuid4().hex)
    with os.fdopen(os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as out:
        json.dump(dict(base=base, device=device, secret=secret), out)
    tmp.replace(CONFIG)
    print("Saved private settings in", CONFIG)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def signed_request(config, payload, timestamp):
    device = config["device"]
    body = json.dumps(dict(deviceId=device, **payload), separators=(",", ":")).encode()
    message = f"{device}:{timestamp}:".encode() + body
    signature = hmac.new(config["secret"].encode(), message, hashlib.sha256).hexdigest()
    return urllib.request.Request(config["base"] + "/api/devices/heartbeat", data=body,
        headers={"Content-Type": "application/json", "X-Device-Id": device,
                 "X-Timestamp": str(timestamp), "X-Signature": signature})


def send(config, payload):
    req = signed_request(config, payload, int(time.time()))
    with urllib.request.build_opener(NoRedirect()).open(req, timeout=5) as response:
        result = json.loads(response.read(16384))
    if not isinstance(result, dict) or result.get("ok") is not True:
        raise ValueError("Unexpected heartbeat response")
    if "pi" in payload and result.get("piVersion") != 1:
        raise ValueError("Dashboard needs the Pi update")
    return result


class Monitor:
    def __init__(self):
        self.values = {}
        self.events = collections.deque()
        self.last_line = None
        self.co = None

    def parse(self, line):
        event = None
        if line.startswith("[ENTRY]"):
            event = "entered"
            self.values["humanPresent"] = True
        elif line.startswith("[EXIT]"):
            event = "exited"
            self.values["humanPresent"] = False
        elif line.startswith(("[ALERT] LOUD SOUND", "[ALERT] Loud sound", "[SOUND ALERT]")):
            event = "noise"
        elif line.startswith(("[SOUND DEMO]", "[DEMO SOUND ALERT]")):
            event = "noise_test"
        elif (line.startswith(("[CO DEMO]", "[CO DEMO ALERT]", "SIMULATED CO EMERGENCY"))
              or re.match(r"CO (?:DEMO|simulation|demo)\s*:\s*(?:ALARM|85 ppm|ALERT)", line)):
            if self.co is not True:
                event = "co_test"
            self.co = True
        elif (line.startswith(("[CO] Simulation cleared", "[SYSTEM] All local alarms reset",
                               "[ALARM] Local demo alarms reset"))
              or re.match(r"CO (?:DEMO|simulation|demo)\s*:\s*IDLE", line)):
            if self.co:
                event = "co_reset"
            self.co = False
        elif ":" in line:
            label, value = [s.strip() for s in line.split(":", 1)]
            if label in ("Temperature", "Temperature C", "Humidity", "Humidity %", "Distance",
                         "Ultrasonic", "Distance cm (-1 invalid)"):
                key, lo, hi = (("temperatureC", -40, 85) if label.startswith("Temp") else
                               ("humidityPct", 0, 100) if label.startswith("Hum") else
                               ("distanceCm", 2, 400))
                try:
                    number = float(value.split()[0])
                    self.values[key] = number if math.isfinite(number) and lo <= number <= hi else None
                except (ValueError, IndexError):
                    self.values[key] = None
            elif label in ("Motion", "Motion sensor"):
                self.values["motion"] = value in ("DETECTED", "1")
            elif label in ("Bathroom", "Occupancy", "Occupied (inferred)", "Bathroom status"):
                self.values["humanPresent"] = value.startswith(("INSIDE", "OCCUPIED", "1"))
            else:
                return False
        else:
            return False
        self.last_line = time.monotonic()
        if event:
            if len(self.events) >= 64:
                print("Queue full. Dropping oldest event.", flush=True)
                self.events.popleft()
            self.events.append((self.last_line, {"kind": event, "id": uuid.uuid4().hex}))
            print("Event:", event, flush=True)
        return True

    def payload(self, push=False, legacy=False):
        data = {"doorState": "unknown"}
        if "humanPresent" in self.values:
            data["humanPresent"] = self.values["humanPresent"]
        if not legacy:
            data["pi"] = {k: v for k, v in self.values.items() if k != "humanPresent"}
            if self.events:
                data["pi"]["event"] = self.events[0][1]
                data["pi"]["push"] = push
        return data


def open_port(path):
    ports = [path] if path else sorted(glob.glob("/dev/ttyACM*") + glob.glob("/dev/ttyUSB*"))
    if len(ports) != 1:
        raise OSError("Expected one Uno. Use --port /dev/ttyACM0. Found " + str(ports))
    fd = os.open(ports[0], os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        tty.setraw(fd)
        attrs = termios.tcgetattr(fd)
        attrs[4] = attrs[5] = termios.B115200
        termios.tcsetattr(fd, termios.TCSANOW, attrs)
        print("Reading", ports[0], "at 115200 baud", flush=True)
        return fd
    except Exception:
        os.close(fd)
        raise


def monitor(fd, args, config):
    state = Monitor()
    buf = b""
    due = 0
    retry = 0
    last_seen = time.monotonic()
    while True:
        if select.select([fd], [], [], 0.15)[0]:
            raw = os.read(fd, 4096)
            if not raw:
                raise OSError("USB disconnected")
            buf += raw
            while b"\n" in buf:
                line, buf = buf.split(b"\n", 1)
                line = line.decode("ascii", "replace").strip()
                if not config and line:
                    print(line, flush=True)
                if state.parse(line):
                    last_seen = state.last_line
            if len(buf) > 4096:
                buf = b""
        now = time.monotonic()
        if now - last_seen > 15:
            raise OSError("No recognized Uno output for 15 seconds. Check sketch and baud rate.")
        if not config or state.last_line is None or now < retry:
            continue
        while state.events and now - state.events[0][0] > 30:
            print("Expired unsent event:", state.events.popleft()[1]["kind"], flush=True)
        if now < due and not state.events:
            continue
        try:
            result = send(config, state.payload(args.push, args.legacy))
        except (OSError, ValueError, ssl.SSLError) as exc:
            retry = time.monotonic() + 5
            print("Sync failed:", str(exc), "Check deployment, pairing and Pi clock.", flush=True)
            continue
        due = time.monotonic() + 3
        if state.events:
            kind = state.events.popleft()[1]["kind"]
            print(kind, "local only" if args.legacy else "dashboard acknowledged",
                  "push endpoints:", result.get("pushSent", 0), flush=True)
        else:
            print("Heartbeat OK", flush=True)
        cmd = COMMANDS.get(result.get("command"))
        if cmd:
            os.write(fd, cmd)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port")
    parser.add_argument("--setup", action="store_true")
    parser.add_argument("--live", action="store_true", help="Send signed dashboard updates")
    parser.add_argument("--legacy", action="store_true", help="Older API: occupancy and heartbeat only")
    parser.add_argument("--push", action="store_true", help="Also notify subscribed owner devices")
    args = parser.parse_args()
    if args.setup:
        return configure()
    if args.push and (not args.live or args.legacy):
        parser.error("--push requires --live and the updated dashboard")
    config = None
    if args.live:
        if not CONFIG.exists():
            sys.exit("Run with --setup first.")
        config = json.loads(CONFIG.read_text())
    print("Dashboard mode" if config else "Local preview only. No network requests.", flush=True)
    while True:
        try:
            fd = open_port(args.port)
            try:
                monitor(fd, args, config)
            finally:
                os.close(fd)
        except OSError as exc:
            print(exc, "Retrying in 5 seconds.", flush=True)
            time.sleep(5)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
