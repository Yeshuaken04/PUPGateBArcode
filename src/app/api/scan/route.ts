import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { requireUserOrDevice } from '@/lib/auth/session';
import { ScanRequestSchema } from '@/lib/validation/schemas';
import { addPacketTrace, enqueueControllerCommand, inferRelayIndex } from '@/lib/controller/store';
import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * In auto mode, a person must stay in for at least this long before the next
 * scan of the same card counts as an exit (and vice versa). Prevents a card
 * held in front of a camera, or a double-trigger, from flipping in/out.
 */
const AUTO_TOGGLE_MIN_MS = 10_000;
const GATE_FOR = { entry: 'GATE-01', exit: 'GATE-02' } as const;

/** Find the person a credential belongs to (same lookup order as process_gate_scan). */
async function findPersonId(supabase: SupabaseClient, credential: string): Promise<string | null> {
  const norm = credential.trim().toUpperCase();
  for (const column of ['rfid_uid', 'qr_code', 'student_number'] as const) {
    const { data } = await supabase.from('students').select('id').eq(column, norm).limit(1).maybeSingle();
    if (data?.id) return data.id;
  }
  const { data: v } = await supabase
    .from('vehicles')
    .select('student_id')
    .eq('plate_number', norm)
    .eq('is_active', true)
    .limit(1)
    .maybeSingle();
  return v?.student_id ?? null;
}

/**
 * Auto direction: outside/unknown -> entry, inside -> exit.
 * Returns `tooSoon` when the last allowed pass was less than AUTO_TOGGLE_MIN_MS ago.
 */
async function resolveAutoDirection(
  supabase: SupabaseClient,
  credential: string
): Promise<{ direction: 'entry' | 'exit'; tooSoon: boolean; lastDirection?: string }> {
  const personId = await findPersonId(supabase, credential);
  if (!personId) return { direction: 'entry', tooSoon: false }; // RPC will deny as not found

  const [{ data: presence }, { data: last }] = await Promise.all([
    supabase.from('student_presence').select('current_status').eq('student_id', personId).maybeSingle(),
    supabase
      .from('access_logs')
      .select('scanned_at, direction')
      .eq('student_id', personId)
      .eq('result', 'allowed')
      .order('scanned_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  // Presence is authoritative; fall back to the last allowed pass if presence is missing.
  const inside = presence ? presence.current_status === 'inside' : last?.direction === 'entry';
  const tooSoon = Boolean(last?.scanned_at && Date.now() - new Date(last.scanned_at).getTime() < AUTO_TOGGLE_MIN_MS);
  return { direction: inside ? 'exit' : 'entry', tooSoon, lastDirection: last?.direction };
}

export async function POST(request: NextRequest) {
  try {
    // 1. Authenticate: hardware device (Bearer GATE_API_SECRET) or a signed-in
    //    operator session (guard/admin/super_admin). The browser no longer
    //    ships the device secret in its JavaScript bundle.
    const auth = await requireUserOrDevice(request, 'operateScanner');
    if (!auth.ok) {
      const body = await auth.response.json();
      return NextResponse.json(
        { allowed: false, action: 'KEEP_CLOSED', reason: body.error || 'UNAUTHORIZED' },
        { status: auth.response.status }
      );
    }

    // 2. Validate Request Body with Zod
    const json = await request.json().catch(() => ({}));
    const parseResult = ScanRequestSchema.safeParse(json);
    if (!parseResult.success) {
      return NextResponse.json(
        {
          allowed: false,
          action: 'KEEP_CLOSED',
          reason: 'VALIDATION_ERROR',
          details: parseResult.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }

    const { credential, type, deviceEventId } = parseResult.data;
    let { gateCode } = parseResult.data;
    let direction: 'entry' | 'exit';
    const supabase = getAdminClient();

    if (parseResult.data.direction === 'auto') {
      const auto = await resolveAutoDirection(supabase, credential);
      if (auto.tooSoon) {
        return NextResponse.json({
          allowed: false,
          action: 'KEEP_CLOSED',
          result: 'duplicate',
          reason: 'AUTO_TOGGLE_TOO_SOON',
          gate: { code: GATE_FOR[auto.lastDirection === 'exit' ? 'exit' : 'entry'], direction: auto.lastDirection || 'entry' },
          deviceEventId: '',
          timestamp: new Date().toISOString(),
        });
      }
      direction = auto.direction;
      gateCode = GATE_FOR[direction];
    } else {
      direction = parseResult.data.direction;
    }

    // 3. Execute atomic transaction in PostgreSQL via stored function
    const { data, error } = await supabase.rpc('process_gate_scan', {
      p_credential: credential,
      p_type: type,
      p_gate_code: gateCode,
      p_direction: direction,
      p_device_event_id: deviceEventId || null,
    });

    if (error) {
      console.error('[SCAN_RPC_ERROR]', error);
      // Only fall back when the stored function is not installed. Any other
      // database error must NOT open the barrier.
      const fnMissing = error.code === 'PGRST202' || error.code === '42883';
      if (!fnMissing) {
        return NextResponse.json(
          { allowed: false, action: 'KEEP_CLOSED', result: 'denied', reason: 'DATABASE_ERROR' },
          { status: 503 }
        );
      }

      const normCred = credential.trim().toUpperCase();
      // Separate .eq() lookups: never interpolate user input into a PostgREST .or() filter string.
      let student: any = null;
      for (const column of ['rfid_uid', 'qr_code', 'student_number'] as const) {
        const { data: row } = await supabase
          .from('students')
          .select('id, student_number, first_name, last_name, course, status')
          .eq(column, normCred)
          .eq('status', 'active')
          .limit(1)
          .maybeSingle();
        if (row) {
          student = row;
          break;
        }
      }

      if (student) {
        const { data: gateRow } = await supabase
          .from('gates')
          .select('id')
          .eq('gate_code', gateCode)
          .maybeSingle();

        // Duplicate-scan cooldown (mirrors process_gate_scan)
        const since = new Date(Date.now() - 3500).toISOString();
        const { count: recent } = await supabase
          .from('access_logs')
          .select('id', { count: 'exact', head: true })
          .eq('student_id', student.id)
          .gte('scanned_at', since);
        if ((recent || 0) > 0) {
          return NextResponse.json({
            allowed: false,
            action: 'KEEP_CLOSED',
            result: 'duplicate',
            reason: 'DUPLICATE_SCAN_COOLDOWN',
          });
        }

        const eventId = deviceEventId || `${gateCode}-${Date.now()}`;
        await supabase.from('access_logs').insert({
          student_id: student.id,
          gate_id: gateRow?.id ?? null,
          direction,
          credential_type: type,
          credential_value: normCred,
          result: 'allowed',
          device_event_id: eventId,
        });

        await supabase.from('student_presence').upsert({
          student_id: student.id,
          current_status: direction === 'entry' ? 'inside' : 'outside',
          last_gate_id: gateRow?.id ?? null,
          last_scan_at: new Date().toISOString(),
        });

        const relayIndex = direction === 'exit' ? 1 : inferRelayIndex(gateCode);
        const fullName = `${student.first_name} ${student.last_name}`.trim();
        const cmd = await enqueueControllerCommand({
          gateCode,
          commandType: 'open',
          relayIndex,
          durationSec: 1,
          card: student.student_number,
          name: fullName,
          note: direction === 'entry' ? 'Entry Authorized' : 'Exit Authorized',
          voice: direction === 'entry' ? 'Welcome to PUP Bataan' : 'Thank you, drive safely',
          lcdPage: 6,
          lcdDelaySec: 5,
          source: 'webcam_scan',
        });

        addPacketTrace({
          direction: 'tx',
          protocol: 'bridge',
          summary: `Scan Dispatch -> ${gateCode} (Lock ${relayIndex === 1 ? 'B' : 'A'}) Card=${student.student_number}`,
          payload: JSON.stringify(cmd),
        });

        return NextResponse.json({
          allowed: true,
          action: 'OPEN',
          result: 'allowed',
          student: {
            id: student.id,
            studentNumber: student.student_number,
            fullName,
            course: student.course,
            status: student.status,
          },
          gate: { code: gateCode, direction },
          deviceEventId: eventId,
          hardwareCommandId: cmd.id,
          relayIndex,
          timestamp: new Date().toISOString(),
        });
      }

      return NextResponse.json({
        allowed: false,
        action: 'KEEP_CLOSED',
        result: 'denied',
        reason: 'CREDENTIAL_NOT_FOUND',
      });
    }

    // 4. If allowed via RPC, dispatch physical Cloud Controller barrier open command
    let hardwareCommandId: string | undefined;
    const relayIndex = direction === 'exit' ? 1 : inferRelayIndex(gateCode);

    if (data?.allowed) {
      const cmd = await enqueueControllerCommand({
        gateCode,
        commandType: 'open',
        relayIndex,
        durationSec: 1,
        card: data.student?.studentNumber || credential.trim(),
        name: data.student?.fullName || 'Authorized',
        note: direction === 'entry' ? 'Entry Authorized' : 'Exit Authorized',
        voice: direction === 'entry' ? 'Welcome to PUP Bataan' : 'Thank you, drive safely',
        lcdPage: 6,
        lcdDelaySec: 5,
        source: 'webcam_scan',
      });
      hardwareCommandId = cmd.id;

      addPacketTrace({
        direction: 'tx',
        protocol: 'bridge',
        summary: `Scan Dispatch -> ${gateCode} (Lock ${relayIndex === 1 ? 'B' : 'A'}) Card=${data.student?.studentNumber || credential}`,
        payload: JSON.stringify(cmd),
      });
    }

    return NextResponse.json({
      ...data,
      // Always tell the client which way the scan was processed (needed for auto mode)
      gate: { ...(data?.gate || {}), code: data?.gate?.code || gateCode, direction },
      hardwareCommandId,
      relayIndex,
    });
  } catch (err: any) {
    console.error('[SCAN_API_EXCEPTION]', err);
    return NextResponse.json(
      {
        allowed: false,
        action: 'KEEP_CLOSED',
        reason: 'INTERNAL_SERVER_ERROR',
      },
      { status: 500 }
    );
  }
}
