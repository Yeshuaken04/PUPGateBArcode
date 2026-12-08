import { pgrstQuote } from '@/lib/utils';
import { getAdminClient } from '@/lib/supabase/admin';
import {
  CLOUD_CONTROLLER_DEFAULTS,
  parseInputBitmask,
  parseStatusBitmask,
  sanitizeControllerField,
} from './protocol';

export type ControllerCommandType =
  | 'open'
  | 'close'
  | 'hold_open'
  | 'lock'
  | 'unlock'
  | 'alarm_on'
  | 'alarm_off'
  | 'fire_on'
  | 'fire_off'
  | 'lcd_voice'
  | 'sync_time'
  | 'restart';

export interface ControllerCommandRecord {
  id: string;
  gateCode: string;
  gateId?: string;
  controllerSerial?: string;
  commandType: ControllerCommandType;
  relayIndex: 0 | 1 | 2;
  acsRes: '0' | '1' | '2' | '3' | '4' | '100';
  durationSec: number;
  card?: string;
  name?: string;
  note?: string;
  voice?: string;
  lcdPage?: number;
  lcdDelaySec?: number;
  source: 'webcam_scan' | 'manual_ui' | 'hardware_reader' | 'system';
  status: 'pending' | 'dispatched' | 'acked' | 'failed';
  createdAt: string;
}

export interface ControllerTelemetryRecord {
  serial: string;
  controllerId: string;
  gateCode: string;
  protocolMode: 'http' | 'tcp_server' | 'tcp_client' | 'bridge';
  ipAddress?: string;
  macAddress?: string;
  firmwareVer?: string;
  statusHex?: string;
  inputHex?: string;
  decodedStatus?: ReturnType<typeof parseStatusBitmask>;
  decodedInputs?: ReturnType<typeof parseInputBitmask>;
  temp1?: number | null;
  hum1?: number | null;
  temp2?: number | null;
  hum2?: number | null;
  lastHeartbeatAt: string;
  online: boolean;
}

export interface PacketTraceEntry {
  id: string;
  timestamp: string;
  direction: 'rx' | 'tx';
  protocol: 'http' | 'tcp' | 'bridge';
  summary: string;
  payload: string;
}

interface MemoryStore {
  controllers: Map<string, ControllerTelemetryRecord>;
  pendingCommands: ControllerCommandRecord[];
  recentCommands: ControllerCommandRecord[];
  packetTraces: PacketTraceEntry[];
  hasHardwareTables: boolean | null;
}

const g = globalThis as unknown as { __pupCloudControllerStore?: MemoryStore };
if (!g.__pupCloudControllerStore) {
  g.__pupCloudControllerStore = {
    controllers: new Map(),
    pendingCommands: [],
    recentCommands: [],
    packetTraces: [],
    hasHardwareTables: null,
  };
}
const memStore = g.__pupCloudControllerStore;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function addPacketTrace(entry: Omit<PacketTraceEntry, 'id' | 'timestamp'>) {
  memStore.packetTraces.unshift({
    id: `pkt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    ...entry,
  });
  if (memStore.packetTraces.length > 40) {
    memStore.packetTraces.length = 40;
  }
}

export function getPacketTraces(): PacketTraceEntry[] {
  return memStore.packetTraces;
}

function commandTypeToAcsRes(cmd: ControllerCommandType): '0' | '1' | '2' | '3' | '4' | '100' {
  switch (cmd) {
    case 'open':
    case 'lcd_voice':
    case 'hold_open':
    case 'unlock':
      return '1';
    case 'close':
    case 'lock':
      return '3';
    case 'alarm_on':
    case 'fire_on':
      return '2';
    case 'alarm_off':
    case 'fire_off':
      return '3';
    default:
      return '4';
  }
}

export function inferRelayIndex(gateCode?: string, explicitRelay?: number): 0 | 1 | 2 {
  if (explicitRelay === 0 || explicitRelay === 1 || explicitRelay === 2) {
    return explicitRelay;
  }
  const norm = (gateCode || '').toUpperCase();
  if (norm.includes('02') || norm.includes('EXIT') || norm.includes('OUT')) return 1;
  if (norm.includes('ALARM')) return 2;
  return 0;
}

export function inferGateCode(serial?: string, reader?: number, explicitGateCode?: string): string {
  if (explicitGateCode) return explicitGateCode.toUpperCase();
  if (reader === 1) return 'GATE-02';
  const s = (serial || '').toUpperCase();
  if (s.includes('02') || s.includes('EXIT')) return 'GATE-02';
  return 'GATE-01';
}

function isMissingTableError(error: any): boolean {
  if (!error) return false;
  const code = String(error.code || '');
  const msg = String(error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table')
  );
}

export async function recordControllerHeartbeat(input: {
  serial: string;
  controllerId?: string;
  gateCode?: string;
  protocolMode?: 'http' | 'tcp_server' | 'tcp_client' | 'bridge';
  ipAddress?: string;
  macAddress?: string;
  firmwareVer?: string;
  statusHex?: string;
  inputHex?: string;
  t1?: string | number | null;
  h1?: string | number | null;
  t2?: string | number | null;
  h2?: string | number | null;
  raw?: Record<string, any>;
}): Promise<ControllerTelemetryRecord> {
  const serial = (input.serial || 'CLOUDB-01').trim();
  const controllerId = (input.controllerId || serial).trim();
  const gateCode = inferGateCode(serial, undefined, input.gateCode);
  const nowIso = new Date().toISOString();

  const parseSensor = (v: string | number | null | undefined): number | null => {
    if (v === undefined || v === null || v === '' || v === '00') return null;
    const num = Number(v);
    if (Number.isNaN(num)) return null;
    return num > 100 ? Number((num / 10).toFixed(1)) : num;
  };

  const telemetry: ControllerTelemetryRecord = {
    serial,
    controllerId,
    gateCode,
    protocolMode: input.protocolMode || 'http',
    ipAddress: input.ipAddress,
    macAddress: input.macAddress,
    firmwareVer: input.firmwareVer,
    statusHex: input.statusHex || '00',
    inputHex: input.inputHex || '0000',
    decodedStatus: parseStatusBitmask(input.statusHex),
    decodedInputs: parseInputBitmask(input.inputHex),
    temp1: parseSensor(input.t1),
    hum1: parseSensor(input.h1),
    temp2: parseSensor(input.t2),
    hum2: parseSensor(input.h2),
    lastHeartbeatAt: nowIso,
    online: true,
  };

  memStore.controllers.set(serial, telemetry);

  try {
    const supabase = getAdminClient();

    // Always update gates.last_seen_at in core schema
    await supabase
      .from('gates')
      .update({ last_seen_at: nowIso })
      .or(`device_id.eq.${pgrstQuote(serial)},device_id.eq.${pgrstQuote(controllerId)},gate_code.eq.${pgrstQuote(gateCode)}`);

    // If hardware_controllers exists, upsert rich telemetry
    if (memStore.hasHardwareTables !== false) {
      const { error } = await supabase.from('hardware_controllers').upsert(
        {
          serial,
          controller_id: controllerId,
          gate_code: gateCode,
          protocol_mode: telemetry.protocolMode,
          ip_address: telemetry.ipAddress || null,
          mac_address: telemetry.macAddress || null,
          firmware_ver: telemetry.firmwareVer || null,
          status_hex: telemetry.statusHex,
          input_hex: telemetry.inputHex,
          temp1: telemetry.temp1,
          hum1: telemetry.hum1,
          temp2: telemetry.temp2,
          hum2: telemetry.hum2,
          last_heartbeat_at: nowIso,
          raw_telemetry: input.raw || null,
          updated_at: nowIso,
        },
        { onConflict: 'serial' }
      );

      if (error && isMissingTableError(error)) {
        memStore.hasHardwareTables = false;
      } else if (!error) {
        memStore.hasHardwareTables = true;
      }
    }
  } catch {
    // Non-fatal in offline/local preview mode
  }

  return telemetry;
}

export async function enqueueControllerCommand(opts: {
  gateCode?: string;
  gateId?: string;
  controllerSerial?: string;
  commandType: ControllerCommandType;
  relayIndex?: 0 | 1 | 2;
  durationSec?: number;
  card?: string;
  name?: string;
  note?: string;
  voice?: string;
  lcdPage?: number;
  lcdDelaySec?: number;
  source?: ControllerCommandRecord['source'];
}): Promise<ControllerCommandRecord> {
  const gateCode = opts.gateCode || (opts.relayIndex === 1 ? 'GATE-02' : 'GATE-01');
  const relayIndex = inferRelayIndex(gateCode, opts.relayIndex);
  const acsRes = commandTypeToAcsRes(opts.commandType);
  const nowIso = new Date().toISOString();

  const cmd: ControllerCommandRecord = {
    id: `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    gateCode,
    gateId: opts.gateId,
    controllerSerial: opts.controllerSerial,
    commandType: opts.commandType,
    relayIndex,
    acsRes,
    durationSec: opts.durationSec ?? 1,
    card: sanitizeControllerField(opts.card, 18),
    name: sanitizeControllerField(opts.name, 16),
    note: sanitizeControllerField(opts.note, 32),
    voice: sanitizeControllerField(opts.voice, 40),
    lcdPage: opts.lcdPage,
    lcdDelaySec: opts.lcdDelaySec,
    source: opts.source || 'system',
    status: 'pending',
    createdAt: nowIso,
  };

  memStore.pendingCommands.push(cmd);
  memStore.recentCommands.unshift(cmd);
  if (memStore.recentCommands.length > 30) memStore.recentCommands.length = 30;

  try {
    const supabase = getAdminClient();

    if (memStore.hasHardwareTables !== false) {
      const { data, error } = await supabase
        .from('hardware_commands')
        .insert({
          gate_code: gateCode,
          controller_serial: opts.controllerSerial || null,
          command_type: opts.commandType,
          relay_index: relayIndex,
          acs_res: acsRes,
          duration_sec: cmd.durationSec,
          payload_json: {
            card: cmd.card,
            name: cmd.name,
            note: cmd.note,
            voice: cmd.voice,
            lcdPage: cmd.lcdPage,
            lcdDelaySec: cmd.lcdDelaySec,
          },
          source: cmd.source,
          status: 'pending',
        })
        .select('id, created_at')
        .single();

      if (error && isMissingTableError(error)) {
        memStore.hasHardwareTables = false;
      } else if (!error && data?.id) {
        memStore.hasHardwareTables = true;
        cmd.id = data.id;
        cmd.createdAt = data.created_at;
        return cmd;
      }
    }

    // Fallback: encode pending queue marker into gate_actions if hardware_commands table isn't created yet
    if (memStore.hasHardwareTables === false) {
      let resolvedGateId = opts.gateId;
      if (!resolvedGateId || !UUID_REGEX.test(resolvedGateId)) {
        const { data: gData } = await supabase
          .from('gates')
          .select('id')
          .eq('gate_code', gateCode)
          .limit(1)
          .maybeSingle();
        resolvedGateId = gData?.id;
      }

      if (resolvedGateId) {
        const mappedAction =
          opts.commandType === 'close' || opts.commandType === 'lock'
            ? 'close'
            : opts.commandType === 'hold_open'
            ? 'emergency_open'
            : 'open';

        const encodedMeta = JSON.stringify({
          relayIndex,
          commandType: opts.commandType,
          acsRes,
          durationSec: cmd.durationSec,
          card: cmd.card,
          name: cmd.name,
          note: cmd.note,
          voice: cmd.voice,
        });

        const { data: fallbackRow } = await supabase
          .from('gate_actions')
          .insert({
            gate_id: resolvedGateId,
            action: mappedAction,
            reason: `${opts.note || opts.commandType} [${opts.source || 'system'}]`,
            ip_address: `queue:pending:${encodedMeta}`,
          })
          .select('id, created_at')
          .maybeSingle();

        if (fallbackRow?.id) {
          cmd.id = fallbackRow.id;
          cmd.createdAt = fallbackRow.created_at;
        }
      }
    }
  } catch {
    // Keep in-memory command queued cleanly
  }

  return cmd;
}

/**
 * Fetches and marks pending commands as dispatched for either:
 * 1) Hardware Controller HTTP Heartbeat (1 command per heartbeat)
 * 2) Local Hardware Bridge polling (up to 5 commands)
 */
export async function fetchPendingCommands(options?: {
  gateCode?: string;
  serial?: string;
  limit?: number;
  markDispatched?: boolean;
}): Promise<ControllerCommandRecord[]> {
  const limit = options?.limit ?? 5;
  const markDispatched = options?.markDispatched !== false;
  const cutoffIso = new Date(Date.now() - CLOUD_CONTROLLER_DEFAULTS.COMMAND_TTL_MS).toISOString();

  // Prune expired in-memory commands
  memStore.pendingCommands = memStore.pendingCommands.filter(
    (c) => c.status === 'pending' && c.createdAt >= cutoffIso
  );

  try {
    const supabase = getAdminClient();

    if (memStore.hasHardwareTables !== false) {
      let query = supabase
        .from('hardware_commands')
        .select('*')
        .eq('status', 'pending')
        .gte('created_at', cutoffIso)
        .order('created_at', { ascending: true })
        .limit(limit);

      if (options?.gateCode) {
        query = query.eq('gate_code', options.gateCode);
      }

      const { data, error } = await query;
      if (error && isMissingTableError(error)) {
        memStore.hasHardwareTables = false;
      } else if (!error && data) {
        memStore.hasHardwareTables = true;
        const cmds: ControllerCommandRecord[] = data.map((row: any) => ({
          id: row.id,
          gateCode: row.gate_code,
          controllerSerial: row.controller_serial || undefined,
          commandType: row.command_type as ControllerCommandType,
          relayIndex: (row.relay_index ?? 0) as 0 | 1 | 2,
          acsRes: (row.acs_res || '1') as ControllerCommandRecord['acsRes'],
          durationSec: row.duration_sec ?? 1,
          card: row.payload_json?.card,
          name: row.payload_json?.name,
          note: row.payload_json?.note,
          voice: row.payload_json?.voice,
          lcdPage: row.payload_json?.lcdPage,
          lcdDelaySec: row.payload_json?.lcdDelaySec,
          source: row.source || 'system',
          status: row.status,
          createdAt: row.created_at,
        }));

        if (markDispatched && cmds.length > 0) {
          const ids = cmds.map((c) => c.id);
          await supabase
            .from('hardware_commands')
            .update({ status: 'dispatched', dispatched_at: new Date().toISOString() })
            .in('id', ids);
          // Remove matching IDs from local memory buffer too
          memStore.pendingCommands = memStore.pendingCommands.filter((m) => !ids.includes(m.id));
        }

        return cmds;
      }
    }

    // Fallback to gate_actions queue markers
    if (memStore.hasHardwareTables === false) {
      const { data: rows } = await supabase
        .from('gate_actions')
        .select('id, gate_id, action, reason, ip_address, created_at, gate:gates(gate_code)')
        .like('ip_address', 'queue:pending:%')
        .gte('created_at', cutoffIso)
        .order('created_at', { ascending: true })
        .limit(limit);

      if (rows && rows.length > 0) {
        const parsed: ControllerCommandRecord[] = [];
        for (const r of rows as any[]) {
          const rawJson = String(r.ip_address || '').replace('queue:pending:', '');
          let meta: any = {};
          try {
            meta = JSON.parse(rawJson);
          } catch {}

          const gateCode = r.gate?.gate_code || (meta.relayIndex === 1 ? 'GATE-02' : 'GATE-01');
          if (options?.gateCode && gateCode !== options.gateCode) continue;

          parsed.push({
            id: r.id,
            gateCode,
            gateId: r.gate_id,
            commandType: meta.commandType || (r.action === 'close' ? 'close' : 'open'),
            relayIndex: (meta.relayIndex ?? (gateCode === 'GATE-02' ? 1 : 0)) as 0 | 1 | 2,
            acsRes: meta.acsRes || (r.action === 'close' ? '3' : '1'),
            durationSec: meta.durationSec ?? 1,
            card: meta.card,
            name: meta.name,
            note: meta.note,
            voice: meta.voice,
            source: 'system',
            status: 'pending',
            createdAt: r.created_at,
          });
        }

        if (markDispatched && parsed.length > 0) {
          for (const cmd of parsed) {
            await supabase
              .from('gate_actions')
              .update({ ip_address: `queue:dispatched:${cmd.gateCode}` })
              .eq('id', cmd.id);
          }
          const ids = parsed.map((c) => c.id);
          memStore.pendingCommands = memStore.pendingCommands.filter((m) => !ids.includes(m.id));
        }

        return parsed;
      }
    }
  } catch {
    // Fallback to in-memory buffer
  }

  const matched = memStore.pendingCommands
    .filter((c) => !options?.gateCode || c.gateCode === options.gateCode)
    .slice(0, limit);

  if (markDispatched && matched.length > 0) {
    const matchedIds = new Set(matched.map((m) => m.id));
    matched.forEach((m) => {
      m.status = 'dispatched';
    });
    memStore.pendingCommands = memStore.pendingCommands.filter((c) => !matchedIds.has(c.id));
  }

  return matched;
}

export async function acknowledgeControllerCommand(commandId: string, ok: boolean, message?: string) {
  const recent = memStore.recentCommands.find((c) => c.id === commandId);
  if (recent) {
    recent.status = ok ? 'acked' : 'failed';
  }

  try {
    const supabase = getAdminClient();
    if (memStore.hasHardwareTables !== false && UUID_REGEX.test(commandId)) {
      await supabase
        .from('hardware_commands')
        .update({
          status: ok ? 'acked' : 'failed',
          acked_at: new Date().toISOString(),
          ack_message: message || (ok ? '0x06 OK' : '0x15 Failed'),
        })
        .eq('id', commandId);
    } else if (UUID_REGEX.test(commandId)) {
      await supabase
        .from('gate_actions')
        .update({ ip_address: ok ? 'queue:acked' : 'queue:failed' })
        .eq('id', commandId);
    }
  } catch {
    // ignore
  }
}

export async function getControllersOverview(): Promise<{
  controllers: ControllerTelemetryRecord[];
  recentCommands: ControllerCommandRecord[];
  packetTraces: PacketTraceEntry[];
}> {
  const controllersMap = new Map<string, ControllerTelemetryRecord>(memStore.controllers);
  let recentCommands = [...memStore.recentCommands];

  try {
    const supabase = getAdminClient();
    if (memStore.hasHardwareTables !== false) {
      const [{ data: ctrlRows, error: ctrlErr }, { data: cmdRows, error: cmdErr }] = await Promise.all([
        supabase.from('hardware_controllers').select('*').order('last_heartbeat_at', { ascending: false }),
        supabase.from('hardware_commands').select('*').order('created_at', { ascending: false }).limit(20),
      ]);

      if (ctrlErr && isMissingTableError(ctrlErr)) {
        memStore.hasHardwareTables = false;
      } else if (!ctrlErr && ctrlRows) {
        memStore.hasHardwareTables = true;
        const nowMs = Date.now();
        for (const r of ctrlRows as any[]) {
          const lastMs = r.last_heartbeat_at ? new Date(r.last_heartbeat_at).getTime() : 0;
          controllersMap.set(r.serial, {
            serial: r.serial,
            controllerId: r.controller_id || r.serial,
            gateCode: r.gate_code || 'GATE-01',
            protocolMode: r.protocol_mode || 'http',
            ipAddress: r.ip_address || undefined,
            macAddress: r.mac_address || undefined,
            firmwareVer: r.firmware_ver || undefined,
            statusHex: r.status_hex || '00',
            inputHex: r.input_hex || '0000',
            decodedStatus: parseStatusBitmask(r.status_hex),
            decodedInputs: parseInputBitmask(r.input_hex),
            temp1: r.temp1,
            hum1: r.hum1,
            temp2: r.temp2,
            hum2: r.hum2,
            lastHeartbeatAt: r.last_heartbeat_at,
            online: nowMs - lastMs < 35_000,
          });
        }
      }

      if (!cmdErr && cmdRows && cmdRows.length > 0) {
        recentCommands = cmdRows.map((row: any) => ({
          id: row.id,
          gateCode: row.gate_code,
          controllerSerial: row.controller_serial || undefined,
          commandType: row.command_type,
          relayIndex: row.relay_index ?? 0,
          acsRes: row.acs_res || '1',
          durationSec: row.duration_sec ?? 1,
          card: row.payload_json?.card,
          name: row.payload_json?.name,
          note: row.payload_json?.note,
          voice: row.payload_json?.voice,
          source: row.source || 'system',
          status: row.status,
          createdAt: row.created_at,
        }));
      }
    }
  } catch {
    // Use memory store fallback
  }

  return {
    controllers: Array.from(controllersMap.values()),
    recentCommands,
    packetTraces: getPacketTraces(),
  };
}
