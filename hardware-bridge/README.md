# PUP Bataan Barrier Hardware Bridge (`Cloud Controller(Plus) B`)

Bridges the physical **Cloud Online 2-Ways Access Control Controller (Plus B Edition)** board (`In lock` / `Out lock` / `Alarm out` / `232-IN` / `232-OUT` / `Reader IN` / `Reader OUT`) with your PUP Bataan Automated Gate System on **Netlify Cloud** or **Local Next.js**.

## Quick Start (Windows Campus Guardhouse PC)

1. Connect the **Cloud Controller(Plus)** RJ45 Ethernet cable to the same local router/switch as your PC (default board IP: `192.168.0.x`, Web Admin UI credentials: `admin` / `888888`).
2. Copy `hardware-bridge/config.env.example` to `hardware-bridge/config.env` (automatically done on launch) and verify `SERVER_URL` (`https://pupbarrier.netlify.app` or `http://localhost:3000`).
3. Double-click **`start-barrier-bridge.bat`** in the project root (or run `node hardware-bridge/server.js`).

## Controller Web Admin Configuration (`admin` / `888888`)

Pick **either** TCP Mode (recommended — instant <20ms webcam & manual barrier opening) **or** HTTP Mode:

### Option A: TCP Mode (Recommended — Bidirectional Instant Control)
* **Device as Client** (`TCP Client` mode on controller web UI):
  * Protocol: `TCP`
  * Server Address: `<Your Guardhouse PC LAN IP>` (e.g. `192.168.0.100`)
  * Port: `8001`
* *Or* **TCP Server Mode** (if `Device as Client` is unchecked):
  * Set `CONTROLLER_IP=192.168.0.71` and `CONTROLLER_TCP_PORT=8000` in `hardware-bridge/config.env`.

### Option B: HTTP Mode (Plain HTTP LAN — No HTTPS)
* Protocol: `HTTP`
* Server Address: `<Your Guardhouse PC LAN IP>`
* Port: `8080`
* Access Control URL: `/data/Acs.aspx?method=SearchCardAcs&`
* Heartbeat URL: `/data/Acs.aspx?method=GetStatus&`
* *(Or if running Next.js locally over HTTP on port `3000`, you can point directly to port `3000` using the same `/data/Acs.aspx?...` paths).*

## Hardware Wiring Summary (`Cloud Controller(Plus)`)
* **Entrance Barrier Boom**: Wire to **`In lock` (`COM` / `NO`)** -> Relay `0` (`ActIndex: 0`, `GATE-01`).
* **Exit Barrier Boom**: Wire to **`Out lock` (`COM` / `NO`)** -> Relay `1` (`ActIndex: 1`, `GATE-02`).
* **Guard Push Buttons**: Wire to **`Exit A`** (Entrance) and **`Exit B`** (Exit).
* **RS232 Barcode/QR Scanners**: Connect to **`232(DB9)-IN`** (Entry) and **`232(DB9)-OUT`** (Exit).
* **Wiegand RFID Readers**: Connect to **`Reader IN`** and **`Reader OUT`** (`12V, GND, D0, D1, BUZ`).
* **Gate Open Time**: Configured to `"Time": "1"` (1 second pulse) per barrier hardware specification.
