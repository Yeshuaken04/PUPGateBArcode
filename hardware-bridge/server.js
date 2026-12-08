/**
 * PUP Bataan Gate System - Cloud Controller (Plus B Edition) Hardware Bridge
 *
 * Bridges your physical RJ45 Cloud Controller board (LAN HTTP or Binary TCP/IP)
 * with your PUP Bataan Gate System (Netlify Cloud / Local Next.js + Supabase).
 *
 * Supported Operating Modes simultaneously:
 *   1. TCP Server Mode  (port 8001): Controller connects to this PC ("Device as Client")
 *   2. TCP Client Mode  (optional IP:8000): Bridge connects directly to Controller IP
 *   3. Plain HTTP Mode  (port 8080): Controller hits /data/Acs.aspx, /GetStatus, /SearchCardAcs over LAN HTTP
 *   4. Local Browser API (port 8085): Browser /live or /gates calls http://127.0.0.1:8085/command for <20ms actuation
 *   5. Cloud Command Poller: Automatically pulls queued commands from /api/controller?action=poll
 */

const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const https = require('https');
const { URL } = require('url');
const proto = require('./cloudBProtocol');

// Load optional bridge.env or config.env
function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const k = trimmed.slice(0, eqIdx).trim();
    const v = trimmed.slice(eqIdx + 1).trim();
    if (!(k in process.env)) {
      process.env[k] = v;
    }
  }
}

loadEnvFile(path.join(__dirname, 'config.env'));
loadEnvFile(path.join(__dirname, '..', '.env.local'));

const CONFIG = {
  SERVER_URL: (process.env.SERVER_URL || 'https://pupbarrier.netlify.app').replace(/\/+$/, ''),
  // No fallback: the old default was published in the web bundle and must not be used.
  GATE_SECRET: process.env.GATE_API_SECRET || '',
  TCP_SERVER_PORT: Number(process.env.CONTROLLER_TCP_SERVER_PORT || 8001),
  HTTP_LAN_PORT: Number(process.env.CONTROLLER_HTTP_PORT || 8080),
  BRIDGE_API_PORT: Number(process.env.BRIDGE_API_PORT || 8085),
  CONTROLLER_CLIENT_HOST: process.env.CONTROLLER_IP || '', // Optional: set IP like 192.168.0.71 to enable TCP Client mode
  CONTROLLER_CLIENT_PORT: Number(process.env.CONTROLLER_TCP_PORT || 8000),
  AES_ENABLED: process.env.CONTROLLER_AES_ENABLED === 'true',
  AES_KEY: process.env.CLOUD_CONTROLLER_AES_KEY || 'abcdefgh20161234',
  POLL_INTERVAL_MS: Number(process.env.CLOUD_POLL_INTERVAL_MS || 500),
  SYNC_INTERVAL_MS: 60_000,
  // Web origins allowed to call the local fast-path API (comma separated).
  ALLOWED_ORIGINS: (process.env.BRIDGE_ALLOWED_ORIGINS || `${(process.env.SERVER_URL || 'https://pupbarrier.netlify.app').replace(/\/+$/, '')},http://localhost:3000`)
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean),
};

if (!CONFIG.GATE_SECRET) {
  console.error('[CONFIG] GATE_API_SECRET is not set in config.env — cloud polling and sync will be rejected by the server.');
}

const CACHE_FILE = path.join(__dirname, 'offline_cache.json');

// Active controller sockets & state
const activeSockets = new Map(); // key -> { socket, buffer, serial, controllerId, gateCode, oemRaw, ip, lastSeen }
const pendingHttpCommands = []; // Fallback queue when controller runs in LAN HTTP mode
let offlineStudents = [];
let offlineQueue = [];

function loadOfflineCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
      offlineStudents = parsed.students || [];
      offlineQueue = parsed.queue || [];
      console.log(`[CACHE] Loaded ${offlineStudents.length} cached credentials & ${offlineQueue.length} pending events`);
    }
  } catch {}
}

function saveOfflineCache() {
  try {
    fs.writeFileSync(
      CACHE_FILE,
      JSON.stringify({ students: offlineStudents, queue: offlineQueue }, null, 2),
      'utf8'
    );
  } catch {}
}

function httpRequestJson(targetUrl, method = 'GET', bodyObj = null, extraHeaders = {}, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const lib = parsed.protocol === 'https:' ? https : http;
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;

    const req = lib.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method,
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${CONFIG.GATE_SECRET}`,
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...extraHeaders,
        },
      },
      (res) => {
        let chunks = '';
        res.on('data', (d) => (chunks += d));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, data: chunks ? JSON.parse(chunks) : {} });
          } catch {
            resolve({ status: res.statusCode, data: { raw: chunks } });
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Request timeout'));
    });
    req.on('error', reject);

    if (payload) req.write(payload);
    req.end();
  });
}

async function reportTelemetryToCloud(payload) {
  try {
    await httpRequestJson(`${CONFIG.SERVER_URL}/api/controller?action=telemetry`, 'POST', payload, {}, 3000);
  } catch {
    // Non-fatal if temporarily offline
  }
}

async function verifyCredentialWithCloudOrCache({ credential, type, gateCode, direction, eventId }) {
  try {
    const res = await httpRequestJson(
      `${CONFIG.SERVER_URL}/api/scan`,
      'POST',
      { credential, type, gateCode, direction, deviceEventId: eventId },
      {},
      2200
    );
    if (res.status === 200 && res.data) {
      return {
        allowed: Boolean(res.data.allowed),
        card: res.data.student?.studentNumber || credential,
        name: res.data.student?.fullName || (res.data.allowed ? 'Authorized' : 'Unauthorized'),
        note: res.data.allowed ? `${direction.toUpperCase()} GRANTED` : res.data.reason || 'DENIED',
        voice: res.data.allowed ? 'Access Granted' : 'Access Denied',
        online: true,
      };
    }
  } catch (err) {
    console.warn(`[OFFLINE_FALLBACK] Cloud unreachable (${err.message}), checking local cache...`);
  }

  // Offline local SQLite/JSON cache fallback
  const norm = String(credential || '').trim().toUpperCase();
  const match = offlineStudents.find(
    (s) =>
      s.status === 'active' &&
      [s.student_number, s.qr_code, s.rfid_uid].some((val) => val && String(val).toUpperCase() === norm)
  );

  if (match) {
    offlineQueue.push({
      device_event_id: eventId,
      credential: norm,
      type,
      gate_code: gateCode,
      direction,
      scanned_at: new Date().toISOString(),
    });
    saveOfflineCache();

    return {
      allowed: true,
      card: match.student_number,
      name: `${match.first_name || ''} ${match.last_name || ''}`.trim() || 'Authorized',
      note: 'OFFLINE CACHE PASS',
      voice: 'Offline Pass Open',
      online: false,
    };
  }

  return {
    allowed: false,
    card: credential,
    name: 'Unknown',
    note: 'UNAUTHORIZED',
    voice: 'Access Denied',
    online: false,
  };
}

/**
 * Sends a hardware command immediately to active TCP controller socket(s),
 * or queues it for the next HTTP Heartbeat if controller uses HTTP mode.
 */
function dispatchCommandToHardware(cmd) {
  const relayIndex = Number(cmd.relayIndex ?? (cmd.gateCode === 'GATE-02' ? 1 : 0));
  const commandType = cmd.commandType || 'open';

  let packet = null;
  switch (commandType) {
    case 'open':
      // Use 0x2C (instant relay pulse) or 0x73 (relay + LCD + Voice)
      packet =
        cmd.voice || cmd.name || cmd.note
          ? proto.buildRemoteOpens0x73({
              dir: relayIndex & 0x01,
              open: true,
              relay: relayIndex,
              timeSec: cmd.durationSec || 1,
              lcdPage: cmd.lcdPage ?? 6,
              lcdDelay: cmd.lcdDelaySec ?? 5,
              card: cmd.card || cmd.gateCode || 'PASS',
              voice: cmd.voice || 'Barrier Open',
              name: cmd.name || 'Authorized',
              note: cmd.note || 'Access Granted',
            })
          : proto.buildOpenDoor0x2C(relayIndex);
      break;
    case 'hold_open':
      packet = proto.buildOpenForever0x2D(relayIndex);
      break;
    case 'close':
      packet = proto.buildCloseDoor0x2E(relayIndex);
      break;
    case 'lock':
      packet = proto.buildLockDoor0x2F(relayIndex, true);
      break;
    case 'unlock':
      packet = proto.buildLockDoor0x2F(relayIndex, false);
      break;
    case 'alarm_on':
      packet = proto.buildSetAlarm0x18(true, false);
      break;
    case 'alarm_off':
      packet = proto.buildSetAlarm0x18(false, false);
      break;
    case 'fire_on':
      packet = proto.buildSetFire0x19(true, false);
      break;
    case 'fire_off':
      packet = proto.buildSetFire0x19(false, false);
      break;
    case 'sync_time':
      packet = proto.buildSetTime0x07(new Date());
      break;
    case 'restart':
      packet = proto.buildRestart0x05();
      break;
    case 'lcd_voice':
      packet = proto.buildVoice485_0x80(cmd.voice || cmd.note || 'Welcome to PUP Bataan', relayIndex);
      break;
    default:
      packet = proto.buildOpenDoor0x2C(relayIndex);
  }

  let sentCount = 0;
  for (const [key, entry] of activeSockets.entries()) {
    if (!entry.socket || entry.socket.destroyed) {
      activeSockets.delete(key);
      continue;
    }
    if (cmd.controllerSerial && entry.serial && entry.serial !== cmd.controllerSerial) {
      continue;
    }
    entry.socket.write(packet);
    sentCount++;
    console.log(
      `[TCP_TX -> ${entry.serial || entry.ip}] ${commandType.toUpperCase()} Relay=${relayIndex} Bytes=${packet.toString('hex').toUpperCase()}`
    );
  }

  if (sentCount === 0) {
    // Fallback for HTTP-only controller mode
    pendingHttpCommands.push({
      ...cmd,
      relayIndex,
      acsRes:
        commandType === 'close' || commandType === 'lock'
          ? '3'
          : commandType === 'alarm_on' || commandType === 'fire_on'
          ? '2'
          : '1',
      queuedAt: Date.now(),
    });
    if (pendingHttpCommands.length > 20) pendingHttpCommands.shift();
    console.log(`[HTTP_QUEUE] Queued ${commandType.toUpperCase()} for next Controller Heartbeat`);
  }

  return { sentTcp: sentCount, queuedHttp: sentCount === 0 };
}

// ============================================================================
// 1. TCP SOCKET HANDLER (Shared by TCP Server Mode & TCP Client Mode)
// ============================================================================
function attachTcpControllerSocket(socket, modeLabel = 'tcp_server') {
  const remoteKey = `${socket.remoteAddress}:${socket.remotePort}`;
  console.log(`[TCP_CONNECT] Controller connected (${modeLabel}): ${remoteKey}`);

  const state = {
    socket,
    buffer: Buffer.alloc(0),
    serial: '',
    controllerId: '',
    gateCode: 'GATE-01',
    oemRaw: Buffer.from([0x00, 0x00]),
    ip: socket.remoteAddress,
    lastSeen: Date.now(),
  };
  activeSockets.set(remoteKey, state);

  socket.on('data', async (chunk) => {
    state.buffer = Buffer.concat([state.buffer, chunk]);
    state.lastSeen = Date.now();
    const { frames, remaining } = proto.extractTcpFrames(state.buffer);
    state.buffer = remaining;

    for (const frame of frames) {
      const parsed = proto.parseTcpFrame(frame);

      if (parsed.kind === 'heartbeat') {
        state.serial = parsed.serial;
        state.controllerId = parsed.controllerId;
        if (parsed.oemRaw) state.oemRaw = parsed.oemRaw;

        const ackBuf = proto.buildHeartbeatAck(parsed.oemRaw || parsed.oemCode);
        socket.write(ackBuf);

        reportTelemetryToCloud({
          serial: parsed.serial,
          controllerId: parsed.controllerId,
          gateCode: 'GATE-01',
          protocolMode: modeLabel,
          ipAddress: state.ip,
          firmwareVer: parsed.ver,
          statusHex: parsed.statusHex,
          inputHex: parsed.inputHex,
          t1: parsed.t1,
          h1: parsed.h1,
          t2: parsed.t2,
          h2: parsed.h2,
        });
      } else if (parsed.kind === 'scan_request') {
        state.serial = parsed.serial;
        const gateCode = parsed.readerIndex === 1 ? 'GATE-02' : 'GATE-01';
        const direction = parsed.direction;
        const eventId = `${parsed.serial}-${Date.now()}`;

        console.log(
          `[TCP_SCAN <- ${parsed.serial}] Reader=${parsed.readerIndex} (${direction.toUpperCase()}) Type=${parsed.dataType} Cred=${parsed.credential}`
        );

        let reply;
        if (parsed.dataType === 3) {
          // Physical Guard Button Exit A / Exit B
          reply = {
            allowed: true,
            card: 'BUTTON',
            name: 'Guard Button',
            note: `${direction.toUpperCase()} BUTTON OPEN`,
            voice: 'Barrier Open',
          };
        } else {
          const credType = parsed.dataType === 0 || parsed.dataType === 12 ? 'rfid' : 'barcode';
          reply = await verifyCredentialWithCloudOrCache({
            credential: parsed.credential,
            type: credType,
            gateCode,
            direction,
            eventId,
          });
        }

        const replyFrame = proto.buildRequestReply0x54({
          open: reply.allowed,
          relay: parsed.readerIndex,
          timeSec: 1,
          lcdPage: reply.allowed ? 6 : 7,
          lcdDelay: 5,
          card: reply.card,
          voice: reply.voice,
          name: reply.name,
          note: reply.note,
        });
        socket.write(replyFrame);
        console.log(
          `[TCP_REPLY -> ${parsed.serial}] ${reply.allowed ? 'ALLOW OPEN' : 'DENY'} Relay=${parsed.readerIndex}`
        );
      } else if (parsed.kind === 'ack') {
        console.log(
          `[TCP_ACK <- ${state.serial || remoteKey}] Cmd=0x${parsed.cmd.toString(16).toUpperCase()} Result=${parsed.ok ? '0x06 OK' : '0x15 ERR'}`
        );
      }
    }
  });

  socket.on('close', () => {
    console.log(`[TCP_CLOSE] Controller disconnected: ${state.serial || remoteKey}`);
    activeSockets.delete(remoteKey);
  });

  socket.on('error', (err) => {
    console.warn(`[TCP_ERR] ${state.serial || remoteKey}: ${err.message}`);
  });
}

// Start TCP Server Mode (Controller connects to PC:8001)
const tcpServer = net.createServer((socket) => attachTcpControllerSocket(socket, 'tcp_server'));
tcpServer.listen(CONFIG.TCP_SERVER_PORT, '0.0.0.0', () => {
  console.log(`[TCP_SERVER] Listening for Cloud Controller(Plus) B on 0.0.0.0:${CONFIG.TCP_SERVER_PORT}`);
});

// Optional TCP Client Mode (PC connects directly to Controller IP:8000)
function startTcpClientConnector() {
  if (!CONFIG.CONTROLLER_CLIENT_HOST) return;
  const connect = () => {
    console.log(
      `[TCP_CLIENT] Connecting to Cloud Controller at ${CONFIG.CONTROLLER_CLIENT_HOST}:${CONFIG.CONTROLLER_CLIENT_PORT}...`
    );
    const client = net.createConnection(
      { host: CONFIG.CONTROLLER_CLIENT_HOST, port: CONFIG.CONTROLLER_CLIENT_PORT },
      () => attachTcpControllerSocket(client, 'tcp_client')
    );
    client.on('close', () => {
      setTimeout(connect, 5000);
    });
    client.on('error', () => {
      // Handled by close retry
    });
  };
  connect();
}
startTcpClientConnector();

// ============================================================================
// 2. LAN PLAIN-HTTP SERVER (Port 8080 - No HTTPS/TLS, direct CloudB support)
// ============================================================================
const lanHttpServer = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', async () => {
    try {
      const reqUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
      const queryObj = Object.fromEntries(reqUrl.searchParams.entries());
      let bodyStr = Buffer.concat(chunks).toString('utf8').replace(/[\0\r\n]+/g, '').trim();

      // Strip trailing binary blocks if sent
      for (const marker of ['FACE=', 'PHOTO=', 'VEIN=']) {
        const idx = bodyStr.indexOf(marker);
        if (idx > 0) bodyStr = bodyStr.slice(0, idx);
      }

      let payload = { ...queryObj };
      if (bodyStr) {
        if (bodyStr.startsWith('DATAS=')) {
          const dec = proto.aes128EcbDecrypt(bodyStr.slice(6), CONFIG.AES_KEY);
          Object.assign(payload, dec.startsWith('{') ? JSON.parse(dec) : Object.fromEntries(new URLSearchParams(dec)));
        } else if (bodyStr.startsWith('{')) {
          const parsed = JSON.parse(bodyStr);
          if (parsed.DATAS) {
            const dec = proto.aes128EcbDecrypt(parsed.DATAS, CONFIG.AES_KEY);
            Object.assign(payload, JSON.parse(dec));
          } else {
            Object.assign(payload, parsed);
          }
        }
      } else if (queryObj.DATAS) {
        const dec = proto.aes128EcbDecrypt(queryObj.DATAS, CONFIG.AES_KEY);
        Object.assign(payload, dec.startsWith('{') ? JSON.parse(dec) : Object.fromEntries(new URLSearchParams(dec)));
      }

      const pathLower = reqUrl.pathname.toLowerCase();
      let method = String(payload.method || payload.Method || '').toLowerCase();
      if (!method) {
        if (pathLower.includes('getstatus') || pathLower.includes('requeststatus')) method = 'getstatus';
        else if (pathLower.includes('searchcardacs') || pathLower.includes('requestcardevent'))
          method = 'searchcardacs';
      }

      if (method === 'getstatus') {
        const serial = String(payload.Serial || payload.ID || 'CLOUDB-HTTP');
        const reply = { Key: String(payload.Key || '0') };

        // Pop queued LAN HTTP command if any
        const now = Date.now();
        while (pendingHttpCommands.length > 0 && now - pendingHttpCommands[0].queuedAt > 20_000) {
          pendingHttpCommands.shift();
        }
        const queued = pendingHttpCommands.shift();
        if (queued) {
          reply.AcsRes = queued.acsRes || '1';
          reply.ActIndex = String(queued.relayIndex ?? 0);
          reply.Time = String(queued.durationSec ?? 1);
          if (queued.card) reply.Card = String(queued.card).slice(0, 18);
          if (queued.name) reply.Name = String(queued.name).slice(0, 16);
          if (queued.note) reply.Note = String(queued.note).slice(0, 32);
          if (queued.voice) reply.Voice = String(queued.voice).slice(0, 40);
          reply.Systime = proto.formatDisplayTime();
        }

        reportTelemetryToCloud({
          serial,
          controllerId: String(payload.ID || serial),
          protocolMode: 'http',
          ipAddress: String(payload.IP || req.socket.remoteAddress || ''),
          macAddress: String(payload.MAC || ''),
          firmwareVer: String(payload.Ver || ''),
          statusHex: String(payload.Status || '00'),
          inputHex: String(payload.Input || '0000'),
          t1: payload.T1,
          h1: payload.H1,
          t2: payload.T2,
          h2: payload.H2,
        });

        const outStr = JSON.stringify(reply);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(CONFIG.AES_ENABLED ? `DATAS={${proto.aes128EcbEncryptHex(outStr, CONFIG.AES_KEY)}}` : outStr);
        return;
      }

      if (method === 'searchcardacs') {
        const typeStr = String(payload.type ?? '0');
        if (typeStr === '100') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ IndexEvent: String(payload.IndexEvent || '0') }));
          return;
        }
        if (typeStr === '101') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ IndexAlarm: String(payload.IndexAlarm || '0') }));
          return;
        }

        const readerIdx = (Number.parseInt(String(payload.Reader || '0'), 10) || 0) & 0x01;
        const gateCode = readerIdx === 1 ? 'GATE-02' : 'GATE-01';
        const direction = readerIdx === 1 ? 'exit' : 'entry';
        let cred = String(payload.Card || '');
        if (typeStr === '9' || typeStr === '16' || typeStr === '17') {
          cred = proto.decodeBase64Url(cred);
        }

        const serial = String(payload.Serial || payload.ID || 'CLOUDB-HTTP');
        let result;
        if (typeStr === '3') {
          result = { allowed: true, card: 'BUTTON', name: 'Guard Switch', note: 'Button Open', voice: 'Barrier Open' };
        } else {
          result = await verifyCredentialWithCloudOrCache({
            credential: cred,
            type: typeStr === '0' || typeStr === '12' ? 'rfid' : 'barcode',
            gateCode,
            direction,
            eventId: `${serial}-${payload.Index || Date.now()}`,
          });
        }

        const reply = {
          ActIndex: String(readerIdx),
          AcsRes: result.allowed ? '1' : '0',
          Time: '1',
          Card: String(result.card || '').slice(0, 18),
          Name: String(result.name || '').slice(0, 16),
          Note: String(result.note || '').slice(0, 32),
          Voice: String(result.voice || '').slice(0, 40),
          Systime: proto.formatDisplayTime(),
        };

        const outStr = JSON.stringify(reply);
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        res.end(CONFIG.AES_ENABLED ? `DATAS={${proto.aes128EcbEncryptHex(outStr, CONFIG.AES_KEY)}}` : outStr);
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ service: 'PUP CloudB LAN HTTP Bridge', status: 'running' }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });
});

lanHttpServer.listen(CONFIG.HTTP_LAN_PORT, '0.0.0.0', () => {
  console.log(`[HTTP_LAN] Cloud Controller HTTP server listening on http://0.0.0.0:${CONFIG.HTTP_LAN_PORT}/data/Acs.aspx`);
});

// ============================================================================
// 3. LOCAL BROWSER INSTANT CONTROL API (http://127.0.0.1:8085)
// ============================================================================
const bridgeApiServer = http.createServer((req, res) => {
  // SECURITY: previously `Access-Control-Allow-Origin: *` with no checks, so ANY
  // website open on this PC could POST (even as text/plain, no preflight) to
  // http://127.0.0.1:8085/command and open the barrier. Browsers always send an
  // Origin header on cross-origin requests, so we enforce an allowlist on the
  // request itself, not just in CORS headers.
  const origin = (req.headers.origin || '').replace(/\/+$/, '');
  const originAllowed = !origin || CONFIG.ALLOWED_ORIGINS.includes(origin);
  if (origin && originAllowed) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    // Chrome Private Network Access preflight for public site -> localhost
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  if (!originAllowed) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: `Origin ${origin} is not allowed (set BRIDGE_ALLOWED_ORIGINS)` }));
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === 'GET' && req.url.startsWith('/status')) {
    const connected = Array.from(activeSockets.values()).map((s) => ({
      serial: s.serial,
      controllerId: s.controllerId,
      ip: s.ip,
      lastSeen: new Date(s.lastSeen).toISOString(),
    }));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        serverUrl: CONFIG.SERVER_URL,
        tcpServerPort: CONFIG.TCP_SERVER_PORT,
        httpLanPort: CONFIG.HTTP_LAN_PORT,
        connectedControllers: connected,
        cachedStudents: offlineStudents.length,
        pendingOfflineEvents: offlineQueue.length,
      })
    );
    return;
  }

  if (req.method === 'POST' && req.url.startsWith('/command')) {
    if (!String(req.headers['content-type'] || '').includes('application/json')) {
      res.writeHead(415, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Content-Type must be application/json' }));
      return;
    }
    let body = '';
    req.on('data', (d) => {
      body += d;
      if (body.length > 16384) req.destroy();
    });
    req.on('end', () => {
      try {
        const cmd = JSON.parse(body || '{}');
        const dispatch = dispatchCommandToHardware(cmd);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, ...dispatch }));
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: err.message }));
      }
    });
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

bridgeApiServer.listen(CONFIG.BRIDGE_API_PORT, '127.0.0.1', () => {
  console.log(`[BRIDGE_API] Browser fast-path listening on http://127.0.0.1:${CONFIG.BRIDGE_API_PORT}`);
});

// ============================================================================
// 4. CLOUD COMMAND POLLER & OFFLINE CACHE SYNC WORKER
// ============================================================================
let pollBusy = false;
setInterval(async () => {
  if (pollBusy) return;
  pollBusy = true;
  try {
    const res = await httpRequestJson(`${CONFIG.SERVER_URL}/api/controller?action=poll`, 'GET', null, {}, 2500);
    if (res.status === 200 && res.data && Array.isArray(res.data.commands)) {
      for (const cmd of res.data.commands) {
        const result = dispatchCommandToHardware(cmd);
        await httpRequestJson(
          `${CONFIG.SERVER_URL}/api/controller?action=ack`,
          'POST',
          {
            commandId: cmd.id,
            ok: true,
            message: result.sentTcp > 0 ? 'Dispatched via LAN TCP Socket' : 'Queued for LAN HTTP Heartbeat',
          },
          {},
          2500
        ).catch(() => {});
      }
    }
  } catch {
    // Ignore transient offline intervals
  } finally {
    pollBusy = false;
  }
}, CONFIG.POLL_INTERVAL_MS);

async function syncOfflineDataWithCloud() {
  try {
    // Download students cache
    const res = await httpRequestJson(`${CONFIG.SERVER_URL}/api/sync`, 'GET', null, {}, 5000);
    if (res.status === 200 && Array.isArray(res.data?.students)) {
      offlineStudents = res.data.students;
      saveOfflineCache();
    }

    // Upload any buffered offline scans
    if (offlineQueue.length > 0) {
      const batch = offlineQueue.slice(0, 50);
      const up = await httpRequestJson(
        `${CONFIG.SERVER_URL}/api/sync`,
        'POST',
        { events: batch },
        {},
        6000
      );
      if (up.status === 200 && Array.isArray(up.data?.syncedIds)) {
        const syncedSet = new Set(up.data.syncedIds);
        offlineQueue = offlineQueue.filter((e) => !syncedSet.has(e.device_event_id));
        saveOfflineCache();
      }
    }
  } catch {
    // Offline
  }
}

loadOfflineCache();
syncOfflineDataWithCloud();
setInterval(syncOfflineDataWithCloud, CONFIG.SYNC_INTERVAL_MS);

console.log('===================================================================');
console.log(' PUP BATAAN BARRIER HARDWARE BRIDGE (Cloud Controller Plus B)');
console.log(` Cloud Server: ${CONFIG.SERVER_URL}`);
console.log('===================================================================');
