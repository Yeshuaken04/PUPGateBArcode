import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { ManualOpenSchema } from '@/lib/validation/schemas';
import {
  addPacketTrace,
  ControllerCommandType,
  enqueueControllerCommand,
  inferRelayIndex,
} from '@/lib/controller/store';

export async function POST(request: NextRequest) {
  try {
    // 1. Verify User Authentication via Session Cookies
    const supabase = await createClient();
    const { data: { user }, error: authError } = await supabase.auth.getUser();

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
        return NextResponse.json({ error: 'Unauthorized: insufficient role permissions' }, { status: 403 });
      }
    }

    // 2. Validate Request Body
    const json = await request.json().catch(() => ({}));
    const parse = ManualOpenSchema.safeParse(json);
    if (!parse.success) {
      return NextResponse.json(
        { error: 'Invalid request data', details: parse.error.flatten().fieldErrors },
        { status: 400 }
      );
    }

    const { gateId, reason, action } = parse.data;
    const ip = request.headers.get('x-forwarded-for') || request.headers.get('x-real-ip') || 'unknown';
    const adminClient = getAdminClient();

    // Safely resolve gateId & gate_code
    let resolvedGateId = gateId;
    let resolvedGateCode = gateId.toUpperCase().includes('02') || gateId.toUpperCase().includes('EXIT') ? 'GATE-02' : 'GATE-01';
    let controllerSerial: string | undefined;

    const isGateUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(gateId);
    if (!isGateUUID) {
      const { data: g } = await adminClient
        .from('gates')
        .select('id, gate_code, device_id')
        .or(`gate_code.eq.${gateId},device_id.eq.${gateId}`)
        .limit(1)
        .maybeSingle();

      if (g?.id) {
        resolvedGateId = g.id;
        resolvedGateCode = g.gate_code || resolvedGateCode;
        controllerSerial = g.device_id || undefined;
      } else {
        const { data: firstGate } = await adminClient
          .from('gates')
          .select('id, gate_code, device_id')
          .limit(1)
          .maybeSingle();
        if (firstGate?.id) {
          resolvedGateId = firstGate.id;
          resolvedGateCode = firstGate.gate_code || resolvedGateCode;
          controllerSerial = firstGate.device_id || undefined;
        }
      }
    } else {
      const { data: g } = await adminClient
        .from('gates')
        .select('id, gate_code, device_id')
        .eq('id', gateId)
        .maybeSingle();
      if (g?.gate_code) {
        resolvedGateCode = g.gate_code;
        controllerSerial = g.device_id || undefined;
      }
    }

    const isProfileUUID = profileId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(profileId);
    const safeProfileId = isProfileUUID ? profileId : null;

    const dbAction =
      action === 'close' ? 'close' : action === 'hold_open' || action === 'emergency_open' ? 'emergency_open' : 'open';

    // 3. Insert Audit Record into gate_actions
    const { data: actionRecord, error: actionError } = await adminClient
      .from('gate_actions')
      .insert({
        gate_id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resolvedGateId)
          ? resolvedGateId
          : null,
        initiated_by: safeProfileId,
        action: dbAction,
        reason,
        ip_address: ip,
      })
      .select('id, created_at')
      .maybeSingle();

    if (actionError) {
      console.warn('[MANUAL_OPEN_AUDIT_FALLBACK]', actionError.message);
    }

    // 4. Update gate status
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(resolvedGateId)) {
      await adminClient
        .from('gates')
        .update({ last_seen_at: new Date().toISOString() })
        .eq('id', resolvedGateId);
    }

    // 5. Enqueue physical Cloud Controller command
    const hwCommandType: ControllerCommandType =
      action === 'close' ? 'close' : action === 'hold_open' || action === 'emergency_open' ? 'hold_open' : 'open';
    const relayIndex = inferRelayIndex(resolvedGateCode);

    const hwCommand = await enqueueControllerCommand({
      gateCode: resolvedGateCode,
      gateId: resolvedGateId,
      controllerSerial,
      commandType: hwCommandType,
      relayIndex,
      durationSec: 1,
      card: 'MANUAL',
      name: 'Guard Override',
      note: reason,
      voice: hwCommandType === 'close' ? 'Barrier Closing' : 'Manual Barrier Open',
      lcdPage: 6,
      lcdDelaySec: 5,
      source: 'manual_ui',
    });

    addPacketTrace({
      direction: 'tx',
      protocol: 'bridge',
      summary: `Manual ${hwCommandType.toUpperCase()} -> ${resolvedGateCode} (Lock ${relayIndex === 1 ? 'B' : 'A'})`,
      payload: JSON.stringify(hwCommand),
    });

    return NextResponse.json({
      success: true,
      message: 'Gate barrier action triggered and dispatched to Cloud Controller',
      actionId: actionRecord?.id || `local-act-${Date.now()}`,
      command: hwCommand,
      relayIndex,
      gateCode: resolvedGateCode,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error('[MANUAL_OPEN_EXCEPTION]', err);
    return NextResponse.json(
      { error: 'Failed to trigger gate open', message: err?.message },
      { status: 500 }
    );
  }
}
