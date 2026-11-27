import time
import os
import json
import urllib.request

try:
    import requests
except ImportError:
    requests = None

from cloud_controller import CloudControllerTcpClient

try:
    import RPi.GPIO as GPIO
    HAS_GPIO = True
except ImportError:
    HAS_GPIO = False


class BarrierController:
    """
    Supports four drivers seamlessly:
      1. cloud_b_tcp    -> Connects directly over LAN TCP/IP to Cloud Controller(Plus) B (port 8000)
      2. cloud_b_bridge -> Calls local Node.js Hardware Bridge HTTP API (http://127.0.0.1:8085/command)
      3. gpio           -> Raspberry Pi GPIO relay pin control
      4. mock           -> Simulation logging only
    """

    def __init__(self, relay_pin=18, pulse_seconds=0.8):
        self.driver = os.getenv("BARRIER_DRIVER", "").strip().lower()
        self.controller_ip = os.getenv("CONTROLLER_IP", "").strip()
        self.controller_port = int(os.getenv("CONTROLLER_TCP_PORT", "8000"))
        self.bridge_url = os.getenv("BRIDGE_API_URL", "http://127.0.0.1:8085").rstrip("/")
        self.relay_index = 1 if os.getenv("GATE_DIRECTION", "entry").lower() == "exit" else 0
        self.relay_pin = int(os.getenv("RELAY_GPIO_PIN", relay_pin))
        self.pulse_seconds = float(os.getenv("RELAY_PULSE_SECONDS", pulse_seconds))

        if not self.driver:
            if self.controller_ip:
                self.driver = "cloud_b_tcp"
            elif HAS_GPIO and os.getenv("MOCK_RELAY", "false").lower() != "true":
                self.driver = "gpio"
            else:
                self.driver = "mock"

        self.tcp_client = (
            CloudControllerTcpClient(self.controller_ip, self.controller_port)
            if self.driver == "cloud_b_tcp" and self.controller_ip
            else None
        )

        if self.driver == "gpio" and HAS_GPIO:
            GPIO.setmode(GPIO.BCM)
            GPIO.setup(self.relay_pin, GPIO.OUT)
            GPIO.output(self.relay_pin, GPIO.LOW)
            print(f"[BARRIER] Initialized hardware GPIO pin {self.relay_pin}")
        elif self.driver == "cloud_b_tcp" and self.tcp_client:
            print(f"[BARRIER] Initialized Cloud Controller(Plus) B TCP driver ({self.controller_ip}:{self.controller_port}, Relay={self.relay_index})")
        elif self.driver == "cloud_b_bridge":
            print(f"[BARRIER] Initialized CloudB Hardware Bridge driver ({self.bridge_url}, Relay={self.relay_index})")
        else:
            print("[BARRIER] Running in MOCK relay mode (No physical GPIO or CloudB controller configured)")

    def open_gate(self, reason="Authorized Scan", card=""):
        print(f"[BARRIER] >>> TRIGGER OPEN ({self.driver}): {reason}")
        if self.driver == "cloud_b_tcp" and self.tcp_client:
            ok = self.tcp_client.open_barrier(relay=self.relay_index, reason=reason, card=card)
            if not ok:
                print("[BARRIER_WARN] TCP direct dispatch failed; check Cloud Controller LAN IP/Port")
        elif self.driver == "cloud_b_bridge":
            try:
                payload = {
                    "commandType": "open",
                    "relayIndex": self.relay_index,
                    "durationSec": 1,
                    "card": card,
                    "note": reason,
                    "voice": "Access Granted",
                }
                if requests is not None:
                    requests.post(f"{self.bridge_url}/command", json=payload, timeout=1.5)
                else:
                    req = urllib.request.Request(
                        f"{self.bridge_url}/command",
                        data=json.dumps(payload).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    urllib.request.urlopen(req, timeout=1.5)
            except Exception as exc:
                print(f"[BARRIER_ERROR] Failed calling CloudB Bridge API: {exc}")
        elif self.driver == "gpio" and HAS_GPIO:
            try:
                GPIO.output(self.relay_pin, GPIO.HIGH)
                time.sleep(self.pulse_seconds)
                GPIO.output(self.relay_pin, GPIO.LOW)
            except Exception as e:
                print(f"[BARRIER_ERROR] Failed to pulse GPIO pin: {e}")
        else:
            time.sleep(self.pulse_seconds)
            print(f"[BARRIER] Mock barrier relay pulsed for {self.pulse_seconds}s (Gate Opened)")

    def cleanup(self):
        if self.driver == "gpio" and HAS_GPIO:
            GPIO.cleanup()
