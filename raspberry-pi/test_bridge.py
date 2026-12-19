import hashlib
import hmac
import os
import pty
import unittest
from unittest.mock import patch
import bridge


class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.s = bridge.Monitor()

    def test_current_and_v3(self):
        for line in ["[ENTRY] Inferred entry", "[ALERT] LOUD SOUND DETECTED",
                     "[EXIT] PERSON EXITED BATHROOM", "[ALERT] Loud sound - possible distress"]:
            self.s.parse(line)
        self.assertEqual([event["kind"] for _, event in self.s.events],
                         ["entered", "noise", "exited", "noise"])
        self.assertFalse(self.s.payload()["humanPresent"])
        self.assertNotIn("soundDb", self.s.payload())

    def test_co_demo(self):
        for line in ["[CO DEMO] 85 ppm simulated", "CO DEMO: ALARM", "CO DEMO: IDLE"]:
            self.s.parse(line)
        self.assertEqual([event["kind"] for _, event in self.s.events], ["co_test", "co_reset"])
        self.assertNotIn("ppmReading", self.s.payload())
        self.assertEqual(self.s.payload(legacy=True), {"doorState": "unknown"})

    def test_readings(self):
        for line in ["Temperature C: 26.5", "Humidity        : 66 %", "Distance cm (-1 invalid): -1"]:
            self.s.parse(line)
        self.assertEqual(self.s.payload()["pi"], dict(temperatureC=26.5, humidityPct=66, distanceCm=None))

    def test_signature(self):
        req = bridge.signed_request(dict(base="https://example.org", device="uno", secret="abc"), {}, 123)
        self.assertEqual(req.get_header("X-signature"),
                         hmac.new(b"abc", b'uno:123:{"deviceId":"uno"}', hashlib.sha256).hexdigest())

    def test_virtual_usb(self):
        master, slave = pty.openpty()
        fd = bridge.open_port(os.ttyname(slave))
        try:
            os.write(master, b"[ENTRY] Inferred entry\r\n")
            with patch("bridge.send", side_effect=KeyboardInterrupt) as send:
                with self.assertRaises(KeyboardInterrupt):
                    bridge.monitor(fd, bridge.argparse.Namespace(push=False, legacy=False), {"device":"uno"})
                self.assertEqual(send.call_args[0][1]["pi"]["event"]["kind"], "entered")
        finally:
            for port in (master, slave, fd):
                os.close(port)
