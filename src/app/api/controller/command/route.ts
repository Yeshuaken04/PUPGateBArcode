import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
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
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    let profileId = user?.id || null;
    if (user && !authError) {
      const { data: profile } = await supabase
        .from('profiles')
        .select('role, active')
        .eq('id', user.id)
        .single();

      if (!profile || !profile.active) {
        return NextResponse.json({ error: 'User profile inactive or not found' }, { status: 403 });
      }
      if (!['super_admin', 'admin', 'guard'].includes(profile.role)) {
        return NextResponse.json({ error: 'Unauthorized role permissions' }, { status: 403 });
      }
    }

    const body = await request.json().catch(() => ({}));
    const commandType = String(body.commandType || 'open') as ControllerCommandType;
    if (!ALLOWED_COMMANDS.includes(commandType)) {
      return NextResponse.json({ error: 'Invalid controller commandType' }, { status: 400 });
    }

    const gateCode = String(body.gateCode || (body.relayIndex === 1 ? 'GATE-02' : 'GATE-01')).toUpperCase();
    const relayIndex = inferRelayIndex(gateCode, body.relayIndex);
    const reason = String(body.reason || `Manual ${commandType} trigger`).trim();
    const ip = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || 'unknown';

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
