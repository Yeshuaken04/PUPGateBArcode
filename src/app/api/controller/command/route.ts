import { NextRequest, NextResponse } from 'next/server';
import { requireUser, clientIp } from '@/lib/auth/session';
import { writeAudit } from '@/lib/audit';
import { getAdminClient } from '@/lib/supabase/admin';
import {
  addPacketTrace,
  ControllerCommandType,
  enqueueControllerCommand,
  inferRelayIndex,
} from '@/lib/controller/store';

export const dynamic = 'force-dynamic';

const ALLOWED_COMMANDS: ControllerCommandType[] = [
  'open',
  'close',
  'hold_open',
  'lock',
  'unlock',
  'alarm_on',
  'alarm_off',
  'fire_on',
  'fire_off',
  'lcd_voice',
  'sync_time',
  'restart',
];

export async function POST(request: NextRequest) {
  try {
    const auth = await requireUser('manualOpenGate');
    if (!auth.ok) return auth.response;
    const profileId = auth.ctx.userId;

    const body = await request.json().catch(() => ({}));
    const commandType = String(body.commandType || 'open') as ControllerCommandType;
    if (!ALLOWED_COMMANDS.includes(commandType)) {
      return NextResponse.json({ error: 'Invalid controller commandType' }, { status: 400 });
    }
    // Maintenance commands (restart, fire/alarm, lock) are restricted to gate managers.
    const OPERATOR_COMMANDS: ControllerCommandType[] = ['open', 'close', 'hold_open', 'lcd_voice'];
    if (!OPERATOR_COMMANDS.includes(commandType) && !['super_admin', 'admin'].includes(auth.ctx.role)) {
      return NextResponse.json({ error: 'Only administrators can send this controller command' }, { status: 403 });
    }

    const gateCode = String(body.gateCode || (body.relayIndex === 1 ? 'GATE-02' : 'GATE-01')).toUpperCase();
    const relayIndex = inferRelayIndex(gateCode, body.relayIndex);
    const reason = String(body.reason || `Manual ${commandType} trigger`).trim();
    const ip = clientIp(request);

    const adminClient = getAdminClient();
    const { data: gRow } = await adminClient
      .from('gates')
      .select('id, device_id')
      .eq('gate_code', gateCode)
      .limit(1)
      .maybeSingle();

    const safeProfileId =
      profileId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(profileId)
        ? profileId
        : null;

    // Audit log in gate_actions
    const mappedAction =
      commandType === 'close' || commandType === 'lock'
        ? 'close'
        : commandType === 'hold_open'
        ? 'emergency_open'
        : 'open';

    if (gRow?.id) {
      await adminClient.from('gate_actions').insert({
        gate_id: gRow.id,
        initiated_by: safeProfileId,
        action: mappedAction,
        reason: `[${commandType.toUpperCase()}] ${reason}`,
        ip_address: ip,
      });

      await adminClient
        .from('gates')
        .update({ last_seen_at: new Date().toISOString() })
        .eq('id', gRow.id);
    }

    // Queue command for Cloud Hardware Bridge / HTTP Heartbeat
    const queued = await enqueueControllerCommand({
      gateCode,
      gateId: gRow?.id,
      controllerSerial: body.controllerSerial || gRow?.device_id || undefined,
      commandType,
      relayIndex,
      durationSec: body.durationSec ? Number(body.durationSec) : 1,
      card: body.card || gateCode,
      name: body.name || 'Manual Control',
      note: body.note || reason,
      voice: body.voice || (commandType === 'open' ? 'Barrier Open' : undefined),
      lcdPage: body.lcdPage !== undefined ? Number(body.lcdPage) : 6,
      lcdDelaySec: body.lcdDelaySec !== undefined ? Number(body.lcdDelaySec) : 5,
      source: 'manual_ui',
    });

    addPacketTrace({
      direction: 'tx',
      protocol: 'bridge',
      summary: `Queued ${commandType.toUpperCase()} for ${gateCode} (Lock ${relayIndex === 1 ? 'B / Out' : relayIndex === 2 ? 'Alarm' : 'A / In'})`,
      payload: JSON.stringify(queued),
    });

    await writeAudit(auth.ctx, {
      action: `controller.${commandType}`,
      targetType: 'gate',
      targetId: gateCode,
      details: { reason, relayIndex },
      ip,
    });

    return NextResponse.json({
      success: true,
      message: `Command ${commandType} queued for ${gateCode}`,
      command: queued,
    });
  } catch (err: any) {
    console.error('[CONTROLLER_COMMAND_ERROR]', err);
    return NextResponse.json(
      { error: 'Failed to queue controller command', message: err?.message },
      { status: 500 }
    );
  }
}
