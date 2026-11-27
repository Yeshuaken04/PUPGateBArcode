"""
Cloud Online 2-Ways Controller (Plus B Edition) TCP/IP Client & Frame Codec
Integrated from D:\barrier code (CloudB.py & AcsCommon.py)
Supports direct TCP push commands (0x2C Open, 0x2D Hold Open, 0x2E Close, 0x2F Lock, 0x73 Opens).
"""

import socket
from datetime import datetime


STX = 0x02
ETX = 0x03


def compute_xor_cs(data: bytes) -> int:
    cs = 0
    for b in data:
        cs ^= b
    return cs & 0xFF


def str_to_fixed_bytes(value: str, max_len: int) -> bytearray:
    clean = (value or "").encode("ascii", errors="ignore")[:max_len]
    buf = bytearray(clean)
    if len(buf) < max_len:
        buf.extend(bytearray(max_len - len(buf)))
    return buf


def build_tcp_frame(cmd: int, door: int = 0x00, addr: int = 0xFF, body: bytes = b"") -> bytes:
    ln = len(body)
    buf = bytearray([
        STX,
        0x00,
        cmd & 0xFF,
        addr & 0xFF,
        door & 0xFF,
        ln & 0xFF,
        (ln >> 8) & 0xFF,
    ])
    buf.extend(body)
    buf.append(compute_xor_cs(buf))
    buf.append(ETX)
    return bytes(buf)


def cmd_open_door(relay: int = 0) -> bytes:
    """0x2C: Pulse barrier relay (relay 0 = In Lock A, relay 1 = Out Lock B)"""
    return build_tcp_frame(0x2C, door=(relay & 0xFF) + 1)


def cmd_open_forever(relay: int = 0) -> bytes:
    """0x2D: Hold barrier open continuously"""
    return build_tcp_frame(0x2D, door=(relay & 0xFF) + 1)


def cmd_close_door(relay: int = 0) -> bytes:
    """0x2E: Close barrier relay"""
    return build_tcp_frame(0x2E, door=(relay & 0xFF) + 1)


def cmd_lock_door(relay: int = 0, lock: bool = True) -> bytes:
    """0x2F: Lock or unlock barrier"""
    return build_tcp_frame(0x2F, door=(relay & 0xFF) + 1, body=bytes([1 if lock else 0]))


def cmd_opens_with_display(
    relay: int = 0,
    open_flag: int = 1,
    open_time: int = 1,
    card: str = "",
    name: str = "",
    note: str = "",
    voice: str = "",
) -> bytes:
    """0x73: Open relay with optional RS-485 LCD + Voice playback"""
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    body = bytearray([
        open_flag & 0xFF,
        relay & 0xFF,
        open_time & 0xFF,
        (open_time >> 8) & 0xFF,
        0x86,  # Bit7=1 show LCD + page 6
        0x05,  # Keep LCD display 5 seconds
        0x00,
    ])
    body.extend(str_to_fixed_bytes(card, 18))
    body.extend(str_to_fixed_bytes(voice, 40))
    body.extend(str_to_fixed_bytes(name, 16))
    body.extend(str_to_fixed_bytes(note, 32))
    body.extend(str_to_fixed_bytes(now_str, 20))
    return build_tcp_frame(0x73, door=0x00, addr=relay & 0x01, body=bytes(body))


class CloudControllerTcpClient:
    def __init__(self, host: str, port: int = 8000, timeout: float = 2.5):
        self.host = host
        self.port = port
        self.timeout = timeout

    def send_frame(self, frame: bytes) -> bool:
        try:
            with socket.create_connection((self.host, self.port), timeout=self.timeout) as sock:
                sock.sendall(frame)
                try:
                    sock.recv(64)
                except socket.timeout:
                    pass
            return True
        except Exception as exc:
            print(f"[CLOUDB_TCP_ERROR] Failed sending to {self.host}:{self.port} - {exc}")
            return False

    def open_barrier(self, relay: int = 0, reason: str = "Authorized Scan", card: str = "") -> bool:
        frame = cmd_opens_with_display(
            relay=relay,
            open_flag=1,
            open_time=1,
            card=card or "PASS",
            name="Authorized",
            note=reason,
            voice="Access Granted",
        )
        return self.send_frame(frame)
