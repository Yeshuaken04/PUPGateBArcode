/** Client-safe hardware constants (no Node.js imports). */
export const HARDWARE_PINOUT = [
  { terminal: 'In lock (NC / COM / NO)', function: 'Entrance Barrier Relay (ActIndex: 0 / GATE-01)', category: 'Relay Output' },
  { terminal: 'Out lock (NC / COM / NO)', function: 'Exit Barrier Relay (ActIndex: 1 / GATE-02)', category: 'Relay Output' },
  { terminal: 'Alarm out (NC / COM / NO)', function: 'Siren / Strobe Alarm Relay (ActIndex: 2)', category: 'Relay Output' },
  { terminal: '232(DB9)-IN / COM1-IN', function: 'Entrance RS232 QR / Barcode Scanner (Reader: 0)', category: 'Scanner Input' },
  { terminal: '232(DB9)-OUT / COM2-OUT', function: 'Exit RS232 QR / Barcode Scanner (Reader: 1)', category: 'Scanner Input' },
  { terminal: 'Reader IN (12V, GND, D0, D1, BUZ)', function: 'Entrance Wiegand RFID Reader (Reader: 0)', category: 'Wiegand' },
  { terminal: 'Reader OUT (12V, GND, D0, D1, BUZ)', function: 'Exit Wiegand RFID Reader (Reader: 1)', category: 'Wiegand' },
  { terminal: 'Exit A / Exit B', function: 'Manual Push-to-Open Guard Buttons (Channel A/B)', category: 'Switch Input' },
  { terminal: 'Msg A / Msg B', function: 'Barrier Magnetic Limit / Infrared Loop Sensors', category: 'Sensor Input' },
  { terminal: 'Fire / Alarm / Reset', function: 'Emergency Fire Override, Alarm & Hardware Reset', category: 'Safety Input' },
  { terminal: '485A (A+ / B-)', function: 'RS-485 Voice Prompt & LCD Display Module (9600 baud)', category: 'Peripherals' },
  { terminal: 'Network RJ45', function: '10/100Mbps Ethernet LAN (HTTP / TCP / UDP)', category: 'Network' },
  { terminal: 'Power (12VDC + / -)', function: 'Main Controller Power Supply (12V DC)', category: 'Power' },
] as const;
