import crypto from 'crypto';

// ============================================================================
// CLOUD ONLINE 2-WAYS CONTROLLER (PLUS B EDITION) - OFFICIAL PROTOCOL SPEC
// Integrated from D:\barrier code documentation & SDK demos
// ============================================================================

export const CLOUD_CONTROLLER_DEFAULTS = {
  AES_KEY: process.env.CLOUD_CONTROLLER_AES_KEY || 'abcdefgh20161234',
  GATE_OPEN_TIME_SEC: '1', // Doc requirement: For barrier gate control, "Time": "1"
  MAX_HTTP_PACKET_BYTES: 760,
  COMMAND_TTL_MS: 25_000,
  STX: 0x02,
  ETX: 0x03,
} as const;

export const CONTROLLER_DATA_TYPES: Record<string, string> = {
  '0': 'Card',
  '1': 'RS232 Plaintext (QR/Barcode)',
  '2': 'PIN / Password',
  '3': 'Exit Button',
  '4': 'PC Command',
  '5': 'Alarm Event',
  '6': 'ID Card (Gen2)',
  '9': 'Base64 RS232 (QR/Barcode)',
  '10': 'Fingerprint',
  '11': 'Finger Vein',
  '12': 'RFID Card',
  '13': 'Face',
  '16': 'Custom Base64 Device',
  '17': 'Continuous RS232 Data',
  '23': 'Face v3',
  '26': 'ID Card v3',
  '28': 'JSON Push',
  '31': 'Social Security Card',
  '100': 'Historical Card Swipes',
  '101': 'Historical Alarm Records',
};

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

export interface DecodedControllerStatus {
  rawHex: string;
  entryOpen: boolean;
  exitOpen: boolean;
  alarmRelayActive: boolean;
  inLocked: boolean;
  outLocked: boolean;
  inRelayActive: boolean;
  outRelayActive: boolean;
}

export interface DecodedControllerInputs {
  rawHex: string;
  entryButton: boolean;
  exitButton: boolean;
  entrySensor: boolean;
  exitSensor: boolean;
  alarmInput: boolean;
  fireInput: boolean;
  antiTamper: boolean;
  resetJumper: boolean;
}

/**
 * URL-safe Base64 decoder from Integration Guide Section (DecodeBase64Url).
 * Also converts spaces back to '+' caused by HTTP GET query encoding.
 */
export function decodeBase64UrlToUtf8(input: string): string {
  if (!input) return '';
  let b64 = input.trim().replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
  const mod = b64.length % 4;
  if (mod === 2) b64 += '==';
  else if (mod === 3) b64 += '=';
  try {
    return Buffer.from(b64, 'base64').toString('utf8').replace(/\0/g, '').trim();
  } catch {
    return input.trim();
  }
}

/**
 * Normalizes strings to ASCII-safe characters so GB2312 controller LCD & Voice modules never fail,
 * and enforces exact byte length limits specified by the Cloud B firmware.
 */
export function sanitizeControllerField(value: string | undefined | null, maxBytes: number): string | undefined {
  if (!value) return undefined;
  const ascii = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!ascii) return undefined;
  return ascii.slice(0, maxBytes);
}

/**
 * Formats date in Cloud Controller "Now" heartbeat format: yyyyMMddHHmmss + weekday (0=Sunday..6=Saturday, or 01..07).
 * Standard C# SDK uses yyyyMMddHHmmss + DayOfWeek (0..6) and 2-digit in GET samples.
 */
export function formatControllerClock(date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  const dow = String(date.getDay()); // 0 = Sunday
  return `${yyyy}${mm}${dd}${hh}${mi}${ss}${dow}`;
}

export function formatDisplayTimestamp(date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

export function parseStatusBitmask(hexStr?: string | null): DecodedControllerStatus {
  const rawHex = (hexStr || '00').trim();
  const val = Number.parseInt(rawHex, 16) || 0;
  return {
    rawHex,
    entryOpen: (val & (1 << 0)) !== 0,
    exitOpen: (val & (1 << 1)) !== 0,
    alarmRelayActive: (val & (1 << 2)) !== 0,
    inLocked: (val & (1 << 4)) !== 0,
    outLocked: (val & (1 << 5)) !== 0,
    inRelayActive: (val & (1 << 6)) !== 0,
    outRelayActive: (val & (1 << 7)) !== 0,
  };
}

export function parseInputBitmask(hexStr?: string | null): DecodedControllerInputs {
  const rawHex = (hexStr || '0000').trim();
  const val = Number.parseInt(rawHex, 16) || 0;
  return {
    rawHex,
    entryButton: (val & (1 << 0)) !== 0,
    exitButton: (val & (1 << 1)) !== 0,
    entrySensor: (val & (1 << 2)) !== 0,
    exitSensor: (val & (1 << 3)) !== 0,
    alarmInput: (val & (1 << 4)) !== 0,
    fireInput: (val & (1 << 5)) !== 0,
    antiTamper: (val & (1 << 10)) !== 0,
    resetJumper: (val & (1 << 11)) !== 0,
  };
}

/**
 * AES-128-ECB with zero padding matching Cloud Controller B Edition spec.
 */
function normalizeAesKey16(key: string): Buffer {
  const buf = Buffer.alloc(16, 0);
  Buffer.from(key || CLOUD_CONTROLLER_DEFAULTS.AES_KEY, 'utf8').copy(buf, 0, 0, 16);
  return buf;
}

export function aes128EcbEncryptHex(plaintext: string, key = CLOUD_CONTROLLER_DEFAULTS.AES_KEY): string {
  const raw = Buffer.from(plaintext, 'utf8');
  const padLen = raw.length % 16 === 0 ? 0 : 16 - (raw.length % 16);
  const padded = Buffer.concat([raw, Buffer.alloc(padLen, 0)]);
  const cipher = crypto.createCipheriv('aes-128-ecb', normalizeAesKey16(key), null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('hex').toUpperCase();
}

export function aes128EcbDecrypt(encodedOrHex: string, key = CLOUD_CONTROLLER_DEFAULTS.AES_KEY): string {
  const cleaned = encodedOrHex.trim().replace(/^DATAS=/i, '');
  let cipherBuf: Buffer;
  if (/^[0-9a-fA-F\s]+$/.test(cleaned) && cleaned.replace(/\s+/g, '').length % 32 === 0) {
    cipherBuf = Buffer.from(cleaned.replace(/\s+/g, ''), 'hex');
  } else {
    let b64 = cleaned.replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
    const mod = b64.length % 4;
    if (mod === 2) b64 += '==';
    else if (mod === 3) b64 += '=';
    cipherBuf = Buffer.from(b64, 'base64');
  }
  const decipher = crypto.createDecipheriv('aes-128-ecb', normalizeAesKey16(key), null);
  decipher.setAutoPadding(false);
  const decrypted = Buffer.concat([decipher.update(cipherBuf), decipher.final()]);
  return decrypted.toString('utf8').replace(/\0+$/g, '').trim();
}

/**
 * Builds strict Cloud B HTTP JSON string:
 * - Every field value MUST be a quoted string (Integration Guide rule, 50% error rate)
 * - Null and empty fields MUST be omitted (Integration Guide rule, 60% error rate)
 * - No extra whitespace (must stay <= 760 bytes)
 */
export function serializeControllerJson(fields: Record<string, string | number | undefined | null>): string {
  const clean: Record<string, string> = {};
  for (const [key, val] of Object.entries(fields)) {
    if (val === undefined || val === null) continue;
    const str = String(val);
    if (str === '') continue;
    clean[key] = str;
  }
  return JSON.stringify(clean);
}

export interface HttpAccessReplyOptions {
  allowed: boolean;
  acsRes?: '0' | '1' | '2' | '3' | '4' | '100';
  actIndex: 0 | 1 | 2;
  timeSeconds?: number;
  card?: string;
  name?: string;
  note?: string;
  voice?: string;
  lcdPage?: number;
  lcdTimeSec?: number;
  reader?: number;
  includeTimestamp?: boolean;
}

export function buildHttpAccessResponse(opts: HttpAccessReplyOptions): string {
  const fields: Record<string, string | undefined> = {
    ActIndex: String(opts.actIndex),
    AcsRes: opts.acsRes || (opts.allowed ? '1' : '0'),
    Time: String(opts.timeSeconds ?? 1),
  };

  if (opts.card) fields.Card = sanitizeControllerField(opts.card, 18);
  if (opts.name) fields.Name = sanitizeControllerField(opts.name, 16);
  if (opts.note) fields.Note = sanitizeControllerField(opts.note, 32);
  if (opts.voice) fields.Voice = sanitizeControllerField(opts.voice, 40);
  if (opts.includeTimestamp !== false) {
    fields.Systime = formatDisplayTimestamp();
  }
  if (opts.lcdPage !== undefined) fields.LCD = String(opts.lcdPage);
  if (opts.lcdTimeSec !== undefined) fields.LCDTime = String(opts.lcdTimeSec);
  if (opts.reader !== undefined) fields.Reader = String(opts.reader & 0x01);

  const jsonStr = serializeControllerJson(fields);
  // Enforce <= 760 bytes HTTP packet limit by trimming optional display fields if ever close
  if (Buffer.byteLength(jsonStr, 'utf8') > 600) {
    return serializeControllerJson({
      ActIndex: fields.ActIndex,
      AcsRes: fields.AcsRes,
      Time: fields.Time,
      Card: fields.Card,
      Name: fields.Name,
      Note: fields.Note,
    });
  }
  return jsonStr;
}

export function buildHttpHeartbeatResponse(
  key: string,
  queuedCommand?: {
    acsRes: string;
    actIndex: number;
    timeSeconds?: number;
    card?: string;
    name?: string;
    note?: string;
    voice?: string;
    lcdPage?: number;
    lcdTimeSec?: number;
    reader?: number;
  } | null,
  syncClock = false
): string {
  const fields: Record<string, string | undefined> = {
    Key: key || '0',
  };

  if (syncClock) {
    fields.Now = formatControllerClock();
  }

  if (queuedCommand) {
    fields.AcsRes = queuedCommand.acsRes;
    fields.ActIndex = String(queuedCommand.actIndex);
    fields.Time = String(queuedCommand.timeSeconds ?? 1);
    if (queuedCommand.card) fields.Card = sanitizeControllerField(queuedCommand.card, 18);
    if (queuedCommand.name) fields.Name = sanitizeControllerField(queuedCommand.name, 16);
    if (queuedCommand.note) fields.Note = sanitizeControllerField(queuedCommand.note, 32);
    if (queuedCommand.voice) fields.Voice = sanitizeControllerField(queuedCommand.voice, 40);
    if (queuedCommand.lcdPage !== undefined) fields.LCD = String(queuedCommand.lcdPage);
    if (queuedCommand.lcdTimeSec !== undefined) fields.LCDTime = String(queuedCommand.lcdTimeSec);
    if (queuedCommand.reader !== undefined) fields.Reader = String(queuedCommand.reader & 0x01);
    fields.Systime = formatDisplayTimestamp();
  }

  return serializeControllerJson(fields);
}

/**
 * Extracts scanned credential string and normalized credential type from SearchCardAcs payload.
 */
export function extractCredentialFromControllerPayload(payload: Record<string, any>): {
  rawType: string;
  credentialType: 'rfid' | 'qr' | 'barcode' | 'manual';
  credential: string;
  isButton: boolean;
  isAlarm: boolean;
  isHistoricalEvent: boolean;
  isHistoricalAlarm: boolean;
  readerIndex: 0 | 1;
  direction: 'entry' | 'exit';
} {
  const rawType = String(payload.type ?? payload.Type ?? '0').trim();
  const readerVal = Number.parseInt(String(payload.Reader ?? '0'), 10);
  const readerIndex: 0 | 1 = ((isNaN(readerVal) ? 0 : readerVal) & 0x01) === 1 ? 1 : 0;
  const direction: 'entry' | 'exit' = readerIndex === 1 ? 'exit' : 'entry';

  if (rawType === '100') {
    return {
      rawType,
      credentialType: 'manual',
      credential: '',
      isButton: false,
      isAlarm: false,
      isHistoricalEvent: true,
      isHistoricalAlarm: false,
      readerIndex,
      direction,
    };
  }

  if (rawType === '101') {
    return {
      rawType,
      credentialType: 'manual',
      credential: '',
      isButton: false,
      isAlarm: false,
      isHistoricalEvent: false,
      isHistoricalAlarm: true,
      readerIndex,
      direction,
    };
  }

  let card = String(payload.Card ?? payload.card ?? '').trim();

  // Type 9, 16, 17 are Base64 encoded RS232 QR/Barcode data
  if (rawType === '9' || rawType === '16' || rawType === '17') {
    card = decodeBase64UrlToUtf8(card);
  } else {
    card = card.replace(/[\r\n\0]+/g, '').trim();
  }

  let credentialType: 'rfid' | 'qr' | 'barcode' | 'manual' = 'barcode';
  if (rawType === '0' || rawType === '12') credentialType = 'rfid';
  else if (rawType === '1' || rawType === '9' || rawType === '16' || rawType === '17') credentialType = 'barcode';
  else if (rawType === '3' || rawType === '2') credentialType = 'manual';

  return {
    rawType,
    credentialType,
    credential: card,
    isButton: rawType === '3',
    isAlarm: rawType === '5',
    isHistoricalEvent: false,
    isHistoricalAlarm: false,
    readerIndex,
    direction,
  };
}
