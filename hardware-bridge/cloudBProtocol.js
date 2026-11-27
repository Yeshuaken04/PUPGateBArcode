/**
 * Cloud Online 2-Ways Access Controller (Plus B Edition)
 * Binary TCP/IP + HTTP + AES-128-ECB Protocol Codec
 * Ported directly from D:\barrier code SDKs (CloudB.py, TcpPackge.cs, TcpCloudBCmd.class.php)
 */

const crypto = require('crypto');

const STX = 0x02;
const ETX = 0x03;
const DEFAULT_AES_KEY = process.env.CLOUD_CONTROLLER_AES_KEY || 'abcdefgh20161234';

function padFixedAscii(str, length) {
  const buf = Buffer.alloc(length, 0);
  if (!str) return buf;
  const clean = String(str)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  Buffer.from(clean, 'utf8').copy(buf, 0, 0, length);
  return buf;
}

function normalizeAesKey16(key) {
  const buf = Buffer.alloc(16, 0);
  Buffer.from(key || DEFAULT_AES_KEY, 'utf8').copy(buf, 0, 0, 16);
  return buf;
}

function aes128EcbEncryptHex(plaintext, key = DEFAULT_AES_KEY) {
  const raw = Buffer.isBuffer(plaintext) ? plaintext : Buffer.from(plaintext, 'utf8');
  const padLen = raw.length % 16 === 0 ? 0 : 16 - (raw.length % 16);
  const padded = Buffer.concat([raw, Buffer.alloc(padLen, 0)]);
  const cipher = crypto.createCipheriv('aes-128-ecb', normalizeAesKey16(key), null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(padded), cipher.final()]).toString('hex').toUpperCase();
}

function aes128EcbDecrypt(encodedOrHex, key = DEFAULT_AES_KEY) {
  const cleaned = String(encodedOrHex || '').trim().replace(/^DATAS=/i, '');
  let cipherBuf;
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

function decodeBase64Url(input) {
  if (!input) return '';
  let b64 = String(input).trim().replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
  const mod = b64.length % 4;
  if (mod === 2) b64 += '==';
  else if (mod === 3) b64 += '=';
  try {
    return Buffer.from(b64, 'base64').toString('utf8').replace(/\0/g, '').trim();
  } catch {
    return String(input).trim();
  }
}

function formatDisplayTime(date = new Date()) {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function computeXorCs(buf, endExclusive) {
  let cs = 0;
  for (let i = 0; i < endExclusive; i++) {
    cs ^= buf[i];
  }
  return cs & 0xff;
}

/**
 * TX frame builder (Little-Endian length per AcsCommon.py / TcpPackge.cs BeforeSend)
 * [0x02, temp, cmd, addr, door, lenL, lenH, ...body, CS, 0x03]
 */
function buildTcpFrame(cmd, { addr = 0x00, door = 0x00, body = Buffer.alloc(0), temp = 0x00 } = {}) {
  const dataLen = body.length;
  const frame = Buffer.alloc(7 + dataLen + 2);
  frame[0] = STX;
  frame[1] = temp & 0xff;
  frame[2] = cmd & 0xff;
  frame[3] = addr & 0xff;
  frame[4] = door & 0xff;
  frame[5] = dataLen & 0xff;
  frame[6] = (dataLen >> 8) & 0xff;
  if (dataLen > 0) {
    body.copy(frame, 7);
  }
  frame[7 + dataLen] = computeXorCs(frame, 7 + dataLen);
  frame[8 + dataLen] = ETX;
  return frame;
}

/**
 * Extracts validated complete TCP frames from an incoming stream buffer.
 * Supports Big-Endian RX length (TCPIP.doc & TcpPackge.cs CheckCs) AND Little-Endian fallback.
 */
function extractTcpFrames(streamBuf) {
  const frames = [];
  let offset = 0;

  while (offset < streamBuf.length) {
    const stxIdx = streamBuf.indexOf(STX, offset);
    if (stxIdx === -1) {
      return { frames, remaining: Buffer.alloc(0) };
    }
    if (streamBuf.length - stxIdx < 9) {
      return { frames, remaining: streamBuf.subarray(stxIdx) };
    }

    const lenBE = (streamBuf[stxIdx + 5] << 8) | streamBuf[stxIdx + 6];
    const lenLE = (streamBuf[stxIdx + 6] << 8) | streamBuf[stxIdx + 5];

    let matchedLen = null;
    for (const candidateLen of [lenBE, lenLE]) {
      if (candidateLen > 4096) continue;
      const totalLen = 7 + candidateLen + 2;
      if (stxIdx + totalLen > streamBuf.length) continue;
      if (streamBuf[stxIdx + totalLen - 1] !== ETX) continue;
      const expectedCs = streamBuf[stxIdx + totalLen - 2];
      const actualCs = computeXorCs(streamBuf.subarray(stxIdx, stxIdx + totalLen), totalLen - 2);
      if (actualCs === expectedCs) {
        matchedLen = totalLen;
        break;
      }
    }

    if (matchedLen !== null) {
      frames.push(Buffer.from(streamBuf.subarray(stxIdx, stxIdx + matchedLen)));
      offset = stxIdx + matchedLen;
    } else {
      // Check if we might just be waiting for more bytes for a valid frame
      const maxCandidate = Math.max(lenBE, lenLE);
      if (lenBE <= 4096 && stxIdx + 7 + lenBE + 2 > streamBuf.length) {
        return { frames, remaining: streamBuf.subarray(stxIdx) };
      }
      if (lenLE <= 4096 && stxIdx + 7 + lenLE + 2 > streamBuf.length) {
        return { frames, remaining: streamBuf.subarray(stxIdx) };
      }
      // Corrupted byte: advance past this false STX
      offset = stxIdx + 1;
    }
  }

  return { frames, remaining: Buffer.alloc(0) };
}

function parseTcpFrame(frame) {
  const cmd = frame[2];
  const addr = frame[3];
  const door = frame[4];
  const body = frame.subarray(7, frame.length - 2);

  if (cmd === 0x56 && frame.length >= 62) {
    // Heartbeat Status (RTCPStatus)
    const doorStatus = frame[14];
    const dirPass = frame[16];
    const controlType = frame[18];
    const relayOut = frame[19];
    const ver = frame[25];
    const oemRaw = frame.subarray(26, 28);
    const oemCode = frame.readUInt16LE(26);
    const serial = frame.subarray(28, 34).toString('ascii').replace(/\0/g, '').trim();
    const inputWord = frame.readUInt16LE(34);
    const id = frame.subarray(36, 46).toString('ascii').replace(/\0/g, '').trim();

    let t1 = null;
    let t2 = null;
    let h1 = null;
    let h2 = null;
    if (frame.length >= 62) {
      const f1 = frame.readFloatLE(46);
      const f2 = frame.readFloatLE(50);
      const fh1 = frame.readFloatLE(54);
      const fh2 = frame.readFloatLE(58);
      if (Number.isFinite(f1) && Math.abs(f1) < 200 && f1 !== 0) t1 = Number(f1.toFixed(1));
      if (Number.isFinite(f2) && Math.abs(f2) < 200 && f2 !== 0) t2 = Number(f2.toFixed(1));
      if (Number.isFinite(fh1) && fh1 > 0 && fh1 <= 100) h1 = Number(fh1.toFixed(1));
      if (Number.isFinite(fh2) && fh2 > 0 && fh2 <= 100) h2 = Number(fh2.toFixed(1));
    }

    return {
      cmd,
      kind: 'heartbeat',
      serial: serial || id || 'CLOUDB-TCP',
      controllerId: id || serial || 'CLOUDB-TCP',
      ver: String(ver),
      oemCode,
      oemRaw,
      statusHex: doorStatus.toString(16).padStart(2, '0').toUpperCase(),
      inputHex: inputWord.toString(16).padStart(4, '0').toUpperCase(),
      dirPass,
      controlType,
      relayOut,
      t1,
      t2,
      h1,
      h2,
    };
  }

  if (cmd === 0x53 && frame.length >= 52) {
    // Card / QR / Barcode / Button event (RTCPCardData)
    const serial = frame.subarray(7, 13).toString('ascii').replace(/\0/g, '').trim();
    const id = frame.subarray(13, 23).toString('ascii').replace(/\0/g, '').trim();
    const reader = frame[23] & 0x01;
    const dataType = frame[29];
    const cardNumDword = frame.readUInt32LE(46);
    const rawValueBuf = frame.subarray(50, frame.length - 2);
    const rawValueStr = rawValueBuf.toString('utf8').replace(/\0/g, '').trim();

    let credential = rawValueStr;
    if (dataType === 9 || dataType === 16 || dataType === 17) {
      credential = decodeBase64Url(rawValueStr);
    } else if ((dataType === 0 || dataType === 3) && (!credential || /[\x00-\x1F]/.test(credential))) {
      credential = String(cardNumDword);
    }

    return {
      cmd,
      kind: 'scan_request',
      addr,
      door,
      serial: serial || id || 'CLOUDB-TCP',
      controllerId: id || serial || 'CLOUDB-TCP',
      readerIndex: reader === 1 ? 1 : 0,
      direction: reader === 1 ? 'exit' : 'entry',
      dataType,
      credential: credential.trim(),
      cardNumDword,
    };
  }

  if (cmd === 0x55 && frame.length >= 55) {
    const serial = frame.subarray(7, 13).toString('ascii').replace(/\0/g, '').trim();
    const id = frame.subarray(13, 23).toString('ascii').replace(/\0/g, '').trim();
    const reader = frame[23] & 0x01;
    return {
      cmd,
      kind: 'alarm',
      serial,
      controllerId: id,
      readerIndex: reader,
    };
  }

  // Device ACK packet (`0x06` = success, `0x15` = failed)
  const ackByte = body.length > 0 ? body[0] : null;
  return {
    cmd,
    kind: 'ack',
    addr,
    door,
    ok: ackByte === 0x06,
    ackByte,
    rawHex: frame.toString('hex').toUpperCase(),
  };
}

// ----------------------------------------------------------------------------
// BINARY COMMAND BUILDERS (CloudB TCP Protocol)
// ----------------------------------------------------------------------------

function buildHeartbeatAck(oemRawOrCode) {
  const body = Buffer.alloc(2);
  if (Buffer.isBuffer(oemRawOrCode) && oemRawOrCode.length >= 2) {
    oemRawOrCode.copy(body, 0, 0, 2);
  } else {
    const code = Number(oemRawOrCode) || 23456;
    body[0] = code & 0xff;
    body[1] = (code >> 8) & 0xff;
  }
  return buildTcpFrame(0x56, { addr: 0x00, door: 0x00, body });
}

function buildRequestReply0x54({
  open = true,
  relay = 0,
  timeSec = 1,
  lcdPage = 6,
  lcdDelay = 5,
  card = '',
  voice = '',
  name = '',
  note = '',
  timeStr = formatDisplayTime(),
} = {}) {
  const body = Buffer.alloc(7 + 18 + 40 + 16 + 32 + 20, 0);
  body[0] = open ? 1 : 0;
  body[1] = relay & 0xff;
  body[2] = timeSec & 0xff;
  body[3] = (timeSec >> 8) & 0xff;
  body[4] = lcdPage & 0xff;
  body[5] = lcdDelay & 0xff;
  body[6] = 0; // CardType = ASCII string

  padFixedAscii(card, 18).copy(body, 7);
  padFixedAscii(voice, 40).copy(body, 25);
  padFixedAscii(name, 16).copy(body, 65);
  padFixedAscii(note, 32).copy(body, 81);
  padFixedAscii(timeStr, 20).copy(body, 113);

  return buildTcpFrame(0x54, { addr: 0xff, door: (relay & 0xff) + 1, body });
}

function buildRemoteOpens0x73({
  dir = 0,
  open = true,
  relay = 0,
  timeSec = 1,
  lcdPage = 6,
  lcdDelay = 5,
  card = '',
  voice = '',
  name = '',
  note = '',
  timeStr = formatDisplayTime(),
} = {}) {
  const body = Buffer.alloc(7 + 18 + 40 + 16 + 32 + 20, 0);
  body[0] = open ? 1 : 0;
  body[1] = relay & 0xff;
  body[2] = timeSec & 0xff;
  body[3] = (timeSec >> 8) & 0xff;
  body[4] = (lcdPage & 0x7f) | 0x80; // Bit7=1 enable LCD display
  body[5] = lcdDelay & 0xff;
  body[6] = 0;

  padFixedAscii(card, 18).copy(body, 7);
  padFixedAscii(voice, 40).copy(body, 25);
  padFixedAscii(name, 16).copy(body, 65);
  padFixedAscii(note, 32).copy(body, 81);
  padFixedAscii(timeStr, 20).copy(body, 113);

  return buildTcpFrame(0x73, { addr: dir & 0x01, door: 0x00, body });
}

// Command 0x2C: Pulse Open Door Relay (door = relay + 1; 1 = Lock A Entry, 2 = Lock B Exit)
function buildOpenDoor0x2C(relay = 0) {
  return buildTcpFrame(0x2c, { addr: 0xff, door: (relay & 0xff) + 1 });
}

// Command 0x2D: Open Door Normally / Hold Open Forever
function buildOpenForever0x2D(relay = 0) {
  return buildTcpFrame(0x2d, { addr: 0xff, door: (relay & 0xff) + 1 });
}

// Command 0x2E: Close Door Relay
function buildCloseDoor0x2E(relay = 0) {
  return buildTcpFrame(0x2e, { addr: 0xff, door: (relay & 0xff) + 1 });
}

// Command 0x2F: Lock / Unlock Door
function buildLockDoor0x2F(relay = 0, lock = true) {
  const body = Buffer.from([lock ? 1 : 0]);
  return buildTcpFrame(0x2f, { addr: 0xff, door: (relay & 0xff) + 1, body });
}

// Command 0x18: Alarm Relay (open=true -> Byte0=0 per TCPIP.doc line 190)
function buildSetAlarm0x18(open = true, longOn = false) {
  const body = Buffer.from([open ? 0 : 1, longOn ? 1 : 0]);
  return buildTcpFrame(0x18, { addr: 0xff, door: 0x00, body });
}

// Command 0x19: Fire Relay
function buildSetFire0x19(open = true, longOn = false) {
  const body = Buffer.from([open ? 0 : 1, longOn ? 1 : 0]);
  return buildTcpFrame(0x19, { addr: 0xff, door: 0x00, body });
}

// Command 0x07: Time Synchronization
function buildSetTime0x07(date = new Date()) {
  const dow = date.getDay() === 0 ? 7 : date.getDay();
  const body = Buffer.from([
    date.getSeconds() & 0xff,
    date.getMinutes() & 0xff,
    date.getHours() & 0xff,
    dow & 0xff,
    date.getDate() & 0xff,
    (date.getMonth() + 1) & 0xff,
    (date.getFullYear() - 2000) & 0xff,
  ]);
  return buildTcpFrame(0x07, { addr: 0xff, door: 0x00, body });
}

// Command 0x05: Restart Controller
function buildRestart0x05() {
  return buildTcpFrame(0x05, { addr: 0xff, door: 0x00 });
}

// Command 0x80: RS485 Voice Broadcast
function buildVoice485_0x80(text, readerAddr = 0) {
  const msgBuf = Buffer.from(padFixedAscii(text, 200).toString('utf8').replace(/\0+$/g, ''), 'utf8');
  const body = Buffer.alloc(3 + msgBuf.length);
  body[0] = readerAddr & 0xff;
  body[1] = msgBuf.length & 0xff;
  body[2] = 0x00;
  msgBuf.copy(body, 3);
  return buildTcpFrame(0x80, { addr: 0xff, door: 0x00, body });
}

module.exports = {
  STX,
  ETX,
  aes128EcbEncryptHex,
  aes128EcbDecrypt,
  decodeBase64Url,
  formatDisplayTime,
  buildTcpFrame,
  extractTcpFrames,
  parseTcpFrame,
  buildHeartbeatAck,
  buildRequestReply0x54,
  buildRemoteOpens0x73,
  buildOpenDoor0x2C,
  buildOpenForever0x2D,
  buildCloseDoor0x2E,
  buildLockDoor0x2F,
  buildSetAlarm0x18,
  buildSetFire0x19,
  buildSetTime0x07,
  buildRestart0x05,
  buildVoice485_0x80,
};
