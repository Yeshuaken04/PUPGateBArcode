'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, AlertTriangle, Database } from 'lucide-react';
import DashboardLayout from '@/components/DashboardLayout';
import { Badge, Button, Card, CardHeader, StatTile } from '@/components/ui';
import { formatDateTime } from '@/lib/utils';

interface SystemData {
  measuredAt: string;
  database: { parallelProbeMs: number; avgTableLatencyMs: number; tables: Array<{ name: string; rows: number | null; latencyMs: number; error: string | null }> };
  migrationApplied: boolean;
  scans24h: Record<string, number>;
  controllers: { controllers?: any[]; recentCommands?: any[] } | null;
  server: { uptimeSec: number; node: string; rssMb: number; heapUsedMb: number };
  security: { deviceSecretConfigured: boolean; deviceSecretIsKnownLeakedValue: boolean };
}

export default function SystemMonitorPage() {
  const [data, setData] = useState<SystemData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [clientMs, setClientMs] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const t0 = performance.now();
    try {
      const res = await fetch('/api/admin/system', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setData(json.data);
      setClientMs(Math.round(performance.now() - t0));
      setError(null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const s24 = data?.scans24h || {};
  const total24 = Object.values(s24).reduce((a, b) => a + b, 0);

  return (
    <DashboardLayout title="System Monitor" subtitle="Live measurements of the database, API server and gate controllers.">
      <div className="space-y-5">
        <div className="flex items-center justify-between">
          <p className="text-xs text-slate-500">{data ? `Measured ${formatDateTime(data.measuredAt)}` : ''}</p>
          <Button variant="secondary" size="sm" onClick={load} loading={loading}>
            <RefreshCw className="h-3.5 w-3.5" /> Re-measure
          </Button>
        </div>

        {error && <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50/70 p-3 text-sm text-rose-800">{error}</div>}

        {data && (
          <>
            {(!data.migrationApplied || !data.security.deviceSecretConfigured || data.security.deviceSecretIsKnownLeakedValue) && (
              <Card className="border-amber-300 bg-amber-50/70 p-4">
                <div className="flex gap-3 text-sm text-amber-900">
                  <AlertTriangle className="h-5 w-5 shrink-0 text-amber-600" aria-hidden />
                  <ul className="list-disc space-y-1 pl-4">
                    {!data.migrationApplied && (
                      <li>Database migration <code>supabase/migrations/20261208_rbac_super_admin.sql</code> has not been applied — audit log, system settings and the role-escalation fix are inactive.</li>
                    )}
                    {data.security.deviceSecretIsKnownLeakedValue && (
                      <li><strong>GATE_API_SECRET is the value that was previously published in the browser bundle.</strong> Rotate it on the server and on every gate device.</li>
                    )}
                    {!data.security.deviceSecretConfigured && <li>GATE_API_SECRET is missing or shorter than 24 characters — hardware devices are rejected.</li>}
                  </ul>
                </div>
              </Card>
            )}

            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <StatTile label="API round-trip (this page)" value={`${clientMs ?? '—'} ms`} hint="Browser → server → DB → browser" />
              <StatTile label="DB probe (11 tables, parallel)" value={`${data.database.parallelProbeMs} ms`} hint={`avg ${data.database.avgTableLatencyMs} ms per query`} tone={data.database.parallelProbeMs > 2000 ? 'amber' : 'green'} />
              <StatTile label="Scans in last 24 h" value={total24} hint={Object.entries(s24).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'none'} />
              <StatTile label="Server memory (RSS)" value={`${data.server.rssMb} MB`} hint={`heap ${data.server.heapUsedMb} MB · up ${Math.round(data.server.uptimeSec / 60)} min · ${data.server.node}`} />
            </div>

            <Card>
              <CardHeader title={<span className="inline-flex items-center gap-2"><Database className="h-4 w-4" /> Tables</span>} description="Row counts and per-query latency" />
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="border-b border-slate-900/[0.06] bg-white/40 text-[11px] uppercase tracking-wide text-slate-500">
                    <tr>
                      <th scope="col" className="px-5 py-2">Table</th>
                      <th scope="col" className="px-3 py-2 text-right">Rows</th>
                      <th scope="col" className="px-3 py-2 text-right">Latency</th>
                      <th scope="col" className="px-5 py-2">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-900/[0.06]">
                    {data.database.tables.map((t) => (
                      <tr key={t.name}>
                        <td className="px-5 py-2 font-mono text-xs">{t.name}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{t.rows ?? '—'}</td>
                        <td className="px-3 py-2 text-right tabular-nums">{t.latencyMs} ms</td>
                        <td className="px-5 py-2">{t.error ? <Badge tone="red">{t.error.slice(0, 60)}</Badge> : <Badge tone="green">OK</Badge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>

            <Card>
              <CardHeader title="Gate controllers" description="Last heartbeat reported by Cloud Controller hardware" />
              {data.controllers?.controllers?.length ? (
                <ul className="divide-y divide-slate-900/[0.06]">
                  {data.controllers.controllers.map((c: any) => {
                    const ageSec = c.lastHeartbeatAt ? (Date.now() - new Date(c.lastHeartbeatAt).getTime()) / 1000 : Infinity;
                    return (
                      <li key={c.serial} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-xs">
                        <span className="font-mono">{c.serial} · {c.gateCode} · {c.ipAddress || 'no IP'}</span>
                        <span className="flex items-center gap-2">
                          <Badge tone={ageSec < 120 ? 'green' : 'red'}>{ageSec < 120 ? 'Online' : 'Offline'}</Badge>
                          <span className="text-slate-500">{c.lastHeartbeatAt ? formatDateTime(c.lastHeartbeatAt) : 'never'}</span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="px-5 py-6 text-center text-xs text-slate-500">No controller has reported a heartbeat yet.</p>
              )}
            </Card>
          </>
        )}
      </div>
    </DashboardLayout>
  );
}
