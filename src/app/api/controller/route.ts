import { pgrstQuote } from '@/lib/utils';
import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { verifyDeviceAuth } from '@/lib/gate/security';
import { requireUser } from '@/lib/auth/session';
import {
  aes128EcbDecrypt,
  aes128EcbEncryptHex,
  buildHttpAccessResponse,
  buildHttpHeartbeatResponse,
  CLOUD_CONTROLLER_DEFAULTS,
  extractCredentialFromControllerPayload,
  serializeControllerJson,
} from '@/lib/controller/protocol';
import {
  acknowledgeControllerCommand,
  addPacketTrace,
  getControllersOverview,
  inferGateCode,
  fetchPendingCommands,
  recordControllerHeartbeat,
} from '@/lib/controller/store';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

function controllerTextResponse(body: string, aesMode = false): NextResponse {
  const finalBody = aesMode
    ? `DATAS={${aes128EcbEncryptHex(body, CLOUD_CONTROLLER_DEFAULTS.AES_KEY)}}`
    : body;

  return new NextResponse(finalBody, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'Content-Encoding': 'identity',
    },
  });
}

function parseUrlParamsString(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const cleaned = raw.replace(/\0/g, '').trim();
  const params = new URLSearchParams(cleaned);
  params.forEach((v, k) => {
    out[k] = v;
  });
  return out;
}

async function parseIncomingControllerRequest(request: NextRequest): Promise<{
  methodParam: string;
  actionParam: string;
  aesMode: boolean;
  payload: Record<string, any>;
}> {
  const { searchParams } = new URL(request.url);
  const queryObj: Record<string, any> = {};
  searchParams.forEach((value, key) => {
    queryObj[key] = value;
  });

  let methodParam = String(queryObj.method || queryObj.Method || '').trim();
  const actionParam = String(queryObj.action || '').trim();
  let aesMode = queryObj.aes === '1' || process.env.CLOUD_CONTROLLER_AES_MODE === '1';
  let payload: Record<string, any> = { ...queryObj };

  if (request.method === 'POST') {
    let rawBody = await request.text().catch(() => '');

    // Strip optional trailing binary attachment markers from controller firmware
    for (const marker of ['FACE=', 'PHOTO=', 'VEIN=']) {
      const idx = rawBody.indexOf(marker);
      if (idx > 0) {
        rawBody = rawBody.slice(0, idx);
      }
    }
    rawBody = rawBody.replace(/[\0\r\n]+/g, '').trim();

    if (rawBody) {
      if (rawBody.startsWith('DATAS=')) {
        aesMode = true;
        const decrypted = aes128EcbDecrypt(rawBody.slice(6), CLOUD_CONTROLLER_DEFAULTS.AES_KEY);
        if (decrypted.startsWith('{')) {
          try {
            payload = { ...payload, ...JSON.parse(decrypted) };
          } catch {}
        } else {
          payload = { ...payload, ...parseUrlParamsString(decrypted) };
        }
      } else if (rawBody.startsWith('{')) {
        try {
          const parsed = JSON.parse(rawBody);
          if (parsed.DATAS) {
            aesMode = true;
            const decrypted = aes128EcbDecrypt(String(parsed.DATAS), CLOUD_CONTROLLER_DEFAULTS.AES_KEY);
            payload = { ...payload, ...JSON.parse(decrypted) };
          } else {
            payload = { ...payload, ...parsed };
          }
        } catch {}
      } else {
        payload = { ...payload, ...parseUrlParamsString(rawBody) };
      }
    }
  } else if (queryObj.DATAS) {
    aesMode = true;
    try {
      const decrypted = aes128EcbDecrypt(String(queryObj.DATAS), CLOUD_CONTROLLER_DEFAULTS.AES_KEY);
      if (decrypted.startsWith('{')) {
        payload = { ...payload, ...JSON.parse(decrypted) };
      } else {
        payload = { ...payload, ...parseUrlParamsString(decrypted) };
      }
    } catch {}
  }

  if (!methodParam && (payload.Card !== undefined || payload.type !== undefined || payload.Type !== undefined)) {
    methodParam = 'SearchCardAcs';
  } else if (!methodParam && payload.Key !== undefined) {
    methodParam = 'GetStatus';
  }

  return { methodParam, actionParam, aesMode, payload };
}

async function handleHeartbeatMethod(
  payload: Record<string, any>,
  requestIp: string,
  aesMode: boolean
): Promise<NextResponse> {
  const serial = String(payload.Serial || payload.ID || 'CLOUDB-01').trim();
  const controllerId = String(payload.ID || serial).trim();
  const key = String(payload.Key || '0').trim();
  const gateCode = inferGateCode(serial, undefined, payload.gateCode);

  addPacketTrace({
    direction: 'rx',
    protocol: 'http',
    summary: `Heartbeat GetStatus (${serial}) Status=${payload.Status || '00'} Input=${payload.Input || '0000'}`,
    payload: JSON.stringify(payload).slice(0, 350),
  });

  await recordControllerHeartbeat({
    serial,
    controllerId,
    gateCode,
    protocolMode: 'http',
    ipAddress: String(payload.IP || requestIp || ''),
    macAddress: String(payload.MAC || ''),
    firmwareVer: String(payload.Ver || ''),
    statusHex: String(payload.Status || '00'),
    inputHex: String(payload.Input || '0000'),
    t1: payload.T1,
    h1: payload.H1,
    t2: payload.T2,
    h2: payload.H2,
    raw: payload,
  });

  // Pop one pending remote command (e.g. from /live camera scan or /gates manual open)
  const pending = await fetchPendingCommands({ gateCode, limit: 1, markDispatched: true });
  const cmd = pending[0];

  const replyJson = buildHttpHeartbeatResponse(
    key,
    cmd
      ? {
          acsRes: cmd.acsRes,
          actIndex: cmd.relayIndex,
          timeSeconds: cmd.durationSec,
          card: cmd.card,
          name: cmd.name,
          note: cmd.note,
          voice: cmd.voice,
          lcdPage: cmd.lcdPage,
          lcdTimeSec: cmd.lcdDelaySec,
          reader: cmd.relayIndex,
        }
      : null
  );

  if (cmd) {
    await acknowledgeControllerCommand(cmd.id, true, 'Dispatched via HTTP Heartbeat');
    addPacketTrace({
      direction: 'tx',
      protocol: 'http',
      summary: `Heartbeat Command Dispatch -> ${cmd.commandType.toUpperCase()} (ActIndex=${cmd.relayIndex}, AcsRes=${cmd.acsRes})`,
      payload: replyJson,
    });
  }

  return controllerTextResponse(replyJson, aesMode);
}

async function handleAccessRequestMethod(
  payload: Record<string, any>,
  requestIp: string,
  aesMode: boolean
): Promise<NextResponse> {
  const serial = String(payload.Serial || payload.ID || 'CLOUDB-01').trim();
  const parsed = extractCredentialFromControllerPayload(payload);

  addPacketTrace({
    direction: 'rx',
    protocol: 'http',
    summary: `Access Event type=${parsed.rawType} Reader=${parsed.readerIndex} (${parsed.direction.toUpperCase()}) Card=${parsed.credential || '-'}`,
    payload: JSON.stringify(payload).slice(0, 350),
  });

  if (parsed.isHistoricalEvent) {
    const resp = serializeControllerJson({ IndexEvent: String(payload.IndexEvent ?? '0') });
    return controllerTextResponse(resp, aesMode);
  }
  if (parsed.isHistoricalAlarm) {
    const resp = serializeControllerJson({ IndexAlarm: String(payload.IndexAlarm ?? '0') });
    return controllerTextResponse(resp, aesMode);
  }

  const gateCode = inferGateCode(serial, parsed.readerIndex);
  const supabase = getAdminClient();

  await recordControllerHeartbeat({
    serial,
    controllerId: String(payload.ID || serial),
    gateCode,
    protocolMode: 'http',
    ipAddress: String(payload.IP || requestIp || ''),
    macAddress: String(payload.MAC || ''),
    firmwareVer: String(payload.Ver || ''),
    statusHex: String(payload.Status || '00'),
    inputHex: String(payload.Input || '0000'),
  });

  // Alarm input report
  if (parsed.isAlarm) {
    const resp = buildHttpAccessResponse({
      allowed: false,
      acsRes: '0',
      actIndex: parsed.readerIndex,
      timeSeconds: 1,
      note: 'Alarm Trigger Logged',
      voice: 'Alarm alert',
      reader: parsed.readerIndex,
    });
    return controllerTextResponse(resp, aesMode);
  }

  // Physical Exit / Guard Button pressed on controller board (Exit A / Exit B)
  if (parsed.isButton) {
    const { data: gRow } = await supabase
      .from('gates')
      .select('id')
      .eq('gate_code', gateCode)
      .limit(1)
      .maybeSingle();

    await supabase.from('access_logs').insert({
      gate_id: gRow?.id || null,
      direction: parsed.direction,
      credential_type: 'manual',
      credential_value: `BTN-${parsed.readerIndex === 1 ? 'EXIT-B' : 'EXIT-A'}`,
      result: 'allowed',
      device_event_id: `${serial}-${payload.Index || Date.now()}`,
      scanned_at: new Date().toISOString(),
    });

    const resp = buildHttpAccessResponse({
      allowed: true,
      acsRes: '1',
      actIndex: parsed.readerIndex,
      timeSeconds: 1,
      card: 'BUTTON',
      name: 'Guard Switch',
      note: parsed.direction === 'entry' ? 'Entry Button Open' : 'Exit Button Open',
      voice: 'Barrier Open',
      lcdPage: 6,
      lcdTimeSec: 5,
      reader: parsed.readerIndex,
    });
    addPacketTrace({
      direction: 'tx',
      protocol: 'http',
      summary: `Button Authorized -> ActIndex=${parsed.readerIndex}`,
      payload: resp,
    });
    return controllerTextResponse(resp, aesMode);
  }

  // Standard credential lookup (Barcode / QR / Card / RFID / PIN)
  if (!parsed.credential) {
    const deny = buildHttpAccessResponse({
      allowed: false,
      acsRes: '0',
      actIndex: parsed.readerIndex,
      timeSeconds: 1,
      note: 'Empty Credential',
      voice: 'Invalid Scan',
      lcdPage: 7,
      lcdTimeSec: 4,
      reader: parsed.readerIndex,
    });
    return controllerTextResponse(deny, aesMode);
  }

  let allowed = false;
  let fullName = '';
  let cardDisplay = parsed.credential;
  let noteText = 'Access Denied';
  let voiceText = 'Access Denied';

  try {
    const eventId = `${serial}-${payload.Index || Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const { data: rpcData, error: rpcError } = await supabase.rpc('process_gate_scan', {
      p_credential: parsed.credential,
      p_type: parsed.credentialType,
      p_gate_code: gateCode,
      p_direction: parsed.direction,
      p_device_event_id: eventId,
    });

    if (!rpcError && rpcData) {
      allowed = Boolean(rpcData.allowed);
      fullName = rpcData.student?.fullName || '';
      cardDisplay = rpcData.student?.studentNumber || parsed.credential;
      noteText = allowed
        ? `${parsed.direction === 'entry' ? 'Welcome' : 'Goodbye'} (${gateCode})`
        : rpcData.reason || 'Access Denied';
      voiceText = allowed
        ? parsed.direction === 'entry'
          ? 'Welcome to PUP Bataan'
          : 'Thank you, drive safely'
        : 'Access Denied';
    } else {
      // Fallback query if stored procedure isn't installed
      const norm = parsed.credential.trim().toUpperCase();
      const { data: student } = await supabase
        .from('students')
        .select('*')
        .or(`rfid_uid.eq.${pgrstQuote(norm)},qr_code.eq.${pgrstQuote(norm)},student_number.eq.${pgrstQuote(norm)}`)
        .eq('status', 'active')
        .limit(1)
        .maybeSingle();

      if (student) {
        allowed = true;
        fullName = `${student.first_name} ${student.last_name}`.trim();
        cardDisplay = student.student_number;
        noteText = `${parsed.direction === 'entry' ? 'Allowed Entry' : 'Allowed Exit'}`;
        voiceText = 'Access Granted';

        await supabase.from('access_logs').insert({
          student_id: student.id,
          direction: parsed.direction,
          credential_type: parsed.credentialType,
          credential_value: norm,
          result: 'allowed',
          device_event_id: eventId,
        });

        await supabase.from('student_presence').upsert({
          student_id: student.id,
          current_status: parsed.direction === 'entry' ? 'inside' : 'outside',
          last_scan_at: new Date().toISOString(),
        });
      }
    }
  } catch {
    allowed = false;
  }

  const replyJson = buildHttpAccessResponse({
    allowed,
    acsRes: allowed ? '1' : '0',
    actIndex: parsed.readerIndex,
    timeSeconds: 1,
    card: cardDisplay,
    name: fullName || (allowed ? 'Authorized' : 'Unauthorized'),
    note: noteText,
    voice: voiceText,
    lcdPage: allowed ? 6 : 7,
    lcdTimeSec: 5,
    reader: parsed.readerIndex,
  });

  addPacketTrace({
    direction: 'tx',
    protocol: 'http',
    summary: `Scan Result: ${allowed ? 'ALLOW OPEN' : 'DENY'} ActIndex=${parsed.readerIndex} Card=${cardDisplay}`,
    payload: replyJson,
  });

  return controllerTextResponse(replyJson, aesMode);
}

async function routeControllerRequest(request: NextRequest): Promise<NextResponse> {
  try {
    const requestIp =
      request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || 'unknown';
    const { methodParam, actionParam, aesMode, payload } = await parseIncomingControllerRequest(request);

    // 1. Hardware Controller HTTP Protocol: GetStatus (Heartbeat)
    if (methodParam.toLowerCase() === 'getstatus') {
      return await handleHeartbeatMethod(payload, requestIp, aesMode);
    }

    // 2. Hardware Controller HTTP Protocol: SearchCardAcs (Real-time Scan)
    if (methodParam.toLowerCase() === 'searchcardacs') {
      return await handleAccessRequestMethod(payload, requestIp, aesMode);
    }

    // 3. UI Diagnostics Overview
    if (actionParam === 'status' && request.method === 'GET') {
      const auth = await requireUser('manualOpenGate');
      if (!auth.ok) return auth.response;
      const overview = await getControllersOverview();
      return NextResponse.json({ success: true, data: overview });
    }

    // 4. Local Hardware Bridge Polling (TCP/HTTP Bridge pulls queued cloud commands)
    if (actionParam === 'poll') {
      const auth = verifyDeviceAuth(request);
      if (!auth.authorized) {
        return NextResponse.json({ error: auth.reason || 'Unauthorized bridge' }, { status: 401 });
      }
      const gateCode = payload.gateCode ? String(payload.gateCode) : undefined;
      const commands = await fetchPendingCommands({ gateCode, limit: 5, markDispatched: true });
      return NextResponse.json({ success: true, commands });
    }

    // 5. Local Hardware Bridge Ack / Telemetry Push
    if (actionParam === 'ack' || actionParam === 'telemetry') {
      const auth = verifyDeviceAuth(request);
      if (!auth.authorized) {
        return NextResponse.json({ error: auth.reason || 'Unauthorized bridge' }, { status: 401 });
      }
      if (payload.commandId) {
        await acknowledgeControllerCommand(
          String(payload.commandId),
          payload.ok !== false,
          payload.message ? String(payload.message) : undefined
        );
      }
      if (payload.serial || payload.Serial) {
        await recordControllerHeartbeat({
          serial: String(payload.serial || payload.Serial),
          controllerId: String(payload.controllerId || payload.ID || payload.serial || payload.Serial),
          gateCode: payload.gateCode ? String(payload.gateCode) : undefined,
          protocolMode: (payload.protocolMode as any) || 'bridge',
          ipAddress: payload.ipAddress || payload.IP,
          macAddress: payload.macAddress || payload.MAC,
          firmwareVer: payload.firmwareVer || payload.Ver,
          statusHex: payload.statusHex || payload.Status || '00',
          inputHex: payload.inputHex || payload.Input || '0000',
          t1: payload.t1 ?? payload.T1,
          h1: payload.h1 ?? payload.H1,
          t2: payload.t2 ?? payload.T2,
          h2: payload.h2 ?? payload.H2,
          raw: payload,
        });
      }
      if (payload.trace) {
        addPacketTrace({
          direction: payload.trace.direction === 'tx' ? 'tx' : 'rx',
          protocol: payload.trace.protocol || 'tcp',
          summary: String(payload.trace.summary || 'Bridge Event'),
          payload: String(payload.trace.payload || ''),
        });
      }
      return NextResponse.json({ success: true });
    }

    // Default telemetry snapshot for GET without method/action
    if (request.method === 'GET') {
      const auth = await requireUser('manageGates');
      if (!auth.ok) return auth.response;
      const overview = await getControllersOverview();
      return NextResponse.json({
        success: true,
        protocol: 'Cloud Online 2-Ways Controller (Plus B Edition)',
        endpoints: {
          heartbeat: '/data/Acs.aspx?method=GetStatus&',
          accessControl: '/data/Acs.aspx?method=SearchCardAcs&',
          altHeartbeat: '/GetStatus?',
          altAccessControl: '/SearchCardAcs?',
        },
        data: overview,
      });
    }

    return NextResponse.json({ error: 'Unsupported controller method' }, { status: 400 });
  } catch (err: any) {
    console.error('[CONTROLLER_API_ERROR]', err);
    return NextResponse.json(
      { error: 'Controller handler error', message: err?.message || 'Unknown error' },
      { status: 500 }
    );
  }
}

export async function GET(request: NextRequest) {
  return routeControllerRequest(request);
}

export async function POST(request: NextRequest) {
  return routeControllerRequest(request);
}
