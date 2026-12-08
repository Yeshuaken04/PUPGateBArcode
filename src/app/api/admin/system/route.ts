import { NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { requireUser } from '@/lib/auth/session';
import { getControllersOverview } from '@/lib/controller/store';

export const dynamic = 'force-dynamic';

const TABLES = [
  'profiles', 'students', 'vehicles', 'gates', 'access_logs', 'student_presence',
  'gate_actions', 'hardware_controllers', 'hardware_commands', 'audit_logs', 'system_settings',
] as const;

/** Database & system monitoring: measured live, nothing simulated. */
export async function GET() {
  const auth = await requireUser('viewSystemHealth');
  if (!auth.ok) return auth.response;
  const sb = getAdminClient();

  const started = Date.now();
  const tables = await Promise.all(
    TABLES.map(async (name) => {
      const t0 = Date.now();
      const { count, error } = await sb.from(name).select('*', { count: 'exact', head: true });
      return { name, rows: error ? null : count ?? 0, latencyMs: Date.now() - t0, error: error?.message ?? null };
    })
  );
  const totalMs = Date.now() - started;

  const dayAgo = new Date(Date.now() - 86400000).toISOString();
  const [{ data: recentLogs }, controllers, { data: settingsRow }] = await Promise.all([
    sb.from('access_logs').select('result').gte('scanned_at', dayAgo).limit(10000),
    getControllersOverview().catch(() => null),
    sb.from('system_settings').select('key').limit(1),
  ]);

  const results24h: Record<string, number> = {};
  for (const r of recentLogs || []) results24h[r.result] = (results24h[r.result] || 0) + 1;

  const mem = process.memoryUsage();
  const migrationApplied =
    !tables.find((t) => t.name === 'audit_logs')?.error && !tables.find((t) => t.name === 'system_settings')?.error && settingsRow !== null;

  return NextResponse.json(
    {
      success: true,
      data: {
        measuredAt: new Date().toISOString(),
        database: {
          parallelProbeMs: totalMs,
          avgTableLatencyMs: Math.round(tables.reduce((a, t) => a + t.latencyMs, 0) / tables.length),
          tables,
        },
        migrationApplied,
        scans24h: results24h,
        controllers,
        server: {
          uptimeSec: Math.round(process.uptime()),
          node: process.version,
          rssMb: Math.round(mem.rss / 1048576),
          heapUsedMb: Math.round(mem.heapUsed / 1048576),
        },
        security: {
          deviceSecretConfigured: (process.env.GATE_API_SECRET || '').length >= 24,
          // The previous source code shipped this exact value in the browser bundle.
          deviceSecretIsKnownLeakedValue:
            process.env.GATE_API_SECRET === 'pup_bataan_gate_device_secret_secure_key_2026',
        },
      },
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
