# Cloud Controller(Plus) B & Raspberry Pi Local Gate Agent

This folder contains the Python gate agent supporting **Cloud Online 2-Ways Access Controller (Plus B Edition)** (`TCP/IP` + `HTTP Bridge`) as well as Raspberry Pi GPIO relays, with offline SQLite fallback.

## Supported Drivers (`BARRIER_DRIVER`)
1. `cloud_b_tcp`: Connects directly over LAN TCP/IP (`0x73` / `0x2C`) to `Cloud Controller(Plus)` (`CONTROLLER_IP:8000`).
2. `cloud_b_bridge`: Sends instant barrier triggers through the Node.js Hardware Bridge (`http://127.0.0.1:8085/command`).
3. `gpio`: Raspberry Pi GPIO Pin 18 (`BCM`).
4. `mock`: Software-only test mode.

## Hardware Wiring (`Cloud Controller(Plus) B`)
* **Entrance Relay (`GATE-01`)**: `In lock` (`NC / COM / NO`) -> Relay `0`
* **Exit Relay (`GATE-02`)**: `Out lock` (`NC / COM / NO`) -> Relay `1`
* **Guard Push Buttons**: `Exit A` (Entrance) / `Exit B` (Exit)
* **Scanners**: `232(DB9)-IN`, `232(DB9)-OUT`, `Reader IN/OUT` (Wiegand), or USB HID Scanner

## Setup
```bash
pip install requests
cp config.env.example config.env
python app.py
```
