import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { verifyDeviceAuth } from '@/lib/gate/security';

export const dynamic = 'force-dynamic';

/**
 * Public liveness probe. Returns only coarse status. A gate heartbeat
 * (?gate=CODE) updates `last_seen_at` only for authenticated devices —
 * previously anyone could spoof gate heartbeats.
 */
export async function GET(request: NextRequest) {
  let dbStatus = 'disconnected';
  let dbLatencyMs: number | null = null;
  const gateCode = new URL(request.url).searchParams.get('gate');

  try {
    const supabase = getAdminClient();
    const t0 = Date.now();
    const { error } = await supabase.from('gates').select('id', { count: 'exact', head: true });
    dbLatencyMs = Date.now() - t0;
    dbStatus = error ? 'error' : 'connected';

    if (gateCode && dbStatus === 'connected') {
      if (!verifyDeviceAuth(request).authorized) {
        return NextResponse.json({ error: 'Device authentication required for heartbeat' }, { status: 401 });
      }
      await supabase.from('gates').update({ last_seen_at: new Date().toISOString() }).eq('gate_code', gateCode);
    }
  } catch {
    dbStatus = 'unavailable';
  }

  return NextResponse.json(
    {
      status: dbStatus === 'connected' ? 'ok' : 'degraded',
      service: 'pup-bataan-gate-system',
      database: dbStatus,
      dbLatencyMs,
      timestamp: new Date().toISOString(),
    },
    { status: dbStatus === 'connected' ? 200 : 503, headers: { 'Cache-Control': 'no-store' } }
  );
}
