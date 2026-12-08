import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { requireUser, clientIp } from '@/lib/auth/session';
import { writeAudit } from '@/lib/audit';
import { isValidUUID } from '@/lib/utils';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const LOG_SELECT = `
  id, student_id, vehicle_id, gate_id, direction, credential_type, credential_value,
  result, denial_reason, device_event_id, scanned_at, synced_at, created_at,
  student:students(id, student_number, first_name, middle_name, last_name, person_type, course, department, year_level, status),
  vehicle:vehicles(id, plate_number, brand_model, vehicle_type, color),
  gate:gates(id, gate_code, gate_name)
`;

export async function GET(request: NextRequest) {
  const auth = await requireUser('viewLogs');
  if (!auth.ok) return auth.response;
  try {
    const { searchParams } = new URL(request.url);
    // Bounded pagination: limit 1..500 (default 200), offset >= 0
    const limit = Math.min(Math.max(parseInt(searchParams.get('limit') || '200', 10) || 200, 1), 500);
    const offset = Math.max(parseInt(searchParams.get('offset') || '0', 10) || 0, 0);
    const direction = searchParams.get('direction');
    const result = searchParams.get('result');

    const supabase = getAdminClient();
    let query = supabase
      .from('access_logs')
      .select(LOG_SELECT)
      .order('scanned_at', { ascending: false })
      .range(offset, offset + limit - 1);
    if (direction === 'entry' || direction === 'exit') query = query.eq('direction', direction);
    if (result && ['allowed', 'denied', 'duplicate', 'offline'].includes(result)) query = query.eq('result', result);
    const { data, error } = await query;

    if (error) {
      console.error('[GET_LOGS_ERROR]', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }

    return NextResponse.json(
      { success: true, data: data || [] },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0',
        },
      }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Server error' }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get('id');
  const clearAll = searchParams.get('all') === 'true';

  // Purging the whole audit trail is Super Admin only; single deletes are Admin+.
  const auth = await requireUser(clearAll ? 'purgeLogs' : 'deleteLogs');
  if (!auth.ok) return auth.response;
  try {
    const supabase = getAdminClient();

    if (clearAll) {
      const { count } = await supabase.from('access_logs').select('id', { count: 'exact', head: true });
      const { error } = await supabase
        .from('access_logs')
        .delete()
        .neq('id', '00000000-0000-0000-0000-000000000000');

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 500 });
      }
      await writeAudit(auth.ctx, { action: 'logs.purge_all', targetType: 'access_logs', details: { deleted: count ?? null }, ip: clientIp(request) });
      return NextResponse.json({ success: true, message: 'All logs cleared' });
    }

    if (!id || !isValidUUID(id)) {
      return NextResponse.json({ error: 'A valid log ID is required' }, { status: 400 });
    }

    const { error } = await supabase.from('access_logs').delete().eq('id', id);
    if (error) {
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
    await writeAudit(auth.ctx, { action: 'logs.delete', targetType: 'access_log', targetId: id, ip: clientIp(request) });

    return NextResponse.json({ success: true });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || 'Server error' }, { status: 500 });
  }
}
