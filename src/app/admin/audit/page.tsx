'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, ScrollText } from 'lucide-react';
import DashboardLayout from '@/components/DashboardLayout';
import { Badge, Button, Card, CardHeader, EmptyState, inputClass } from '@/components/ui';
import { formatDateTime } from '@/lib/utils';

interface AuditRow {
  id: string;
  actor_email: string | null;
  actor_role: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  details: Record<string, unknown>;
  ip_address: string | null;
  created_at: string;
}
interface GateActionRow {
  id: string;
  action: string;
  reason: string | null;
  ip_address: string | null;
  created_at: string;
  gate?: { gate_code: string } | null;
}

const PAGE = 50;

function toneFor(action: string): 'red' | 'amber' | 'green' | 'slate' | 'brand' {
  if (/purge|delete|deactivate/.test(action)) return 'red';
  if (/role|super_admin|password|settings/.test(action)) return 'amber';
  if (/create|activate/.test(action)) return 'green';
  if (/gate|controller/.test(action)) return 'brand';
  return 'slate';
}

export default function AuditPage() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [gateActions, setGateActions] = useState<GateActionRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
      if (filter) qs.set('action', filter);
      const res = await fetch(`/api/admin/audit?${qs}`, { cache: 'no-store' });
      const json = await res.json();
      setGateActions(json.gateActions || []);
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setRows(json.data);
      setTotal(json.total);
      setError(null);
    } catch (e: any) {
      setError(e.message);
      setRows([]);
    } finally {
      setLoading(false);
    }
  }, [offset, filter]);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <DashboardLayout title="Audit Log" subtitle="Administrative actions recorded by the server. Entries cannot be edited or deleted from the app.">
      <div className="space-y-5">
        <Card>
          <CardHeader
            title="Administrative actions"
            description={error ? undefined : `${total} total`}
            actions={
              <>
                <select aria-label="Filter by action" className={`${inputClass} w-auto py-1.5 text-xs`} value={filter} onChange={(e) => { setOffset(0); setFilter(e.target.value); }}>
                  <option value="">All actions</option>
                  <option value="user.">User management</option>
                  <option value="logs.">Log deletion</option>
                  <option value="student">Directory changes</option>
                  <option value="gate.">Manual gate</option>
                  <option value="controller.">Controller commands</option>
                  <option value="settings.">Settings</option>
                </select>
                <Button variant="secondary" size="sm" onClick={load} loading={loading}>
                  <RefreshCw className="h-3.5 w-3.5" /> Refresh
                </Button>
              </>
            }
          />
          {error ? (
            <div role="alert" className="m-5 rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-sm text-amber-900">{error}</div>
          ) : rows.length === 0 && !loading ? (
            <EmptyState icon={<ScrollText className="h-8 w-8" />} title="No audit entries" message="Administrative actions will appear here." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-900/[0.06] bg-white/40 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th scope="col" className="px-5 py-2.5">When</th>
                    <th scope="col" className="px-3 py-2.5">Actor</th>
                    <th scope="col" className="px-3 py-2.5">Action</th>
                    <th scope="col" className="px-3 py-2.5">Target</th>
                    <th scope="col" className="px-3 py-2.5">Details</th>
                    <th scope="col" className="px-5 py-2.5">IP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-900/[0.06]">
                  {rows.map((r) => (
                    <tr key={r.id} className="align-top">
                      <td className="whitespace-nowrap px-5 py-2.5 text-xs text-slate-600">{formatDateTime(r.created_at)}</td>
                      <td className="px-3 py-2.5 text-xs">
                        <div className="text-slate-900">{r.actor_email || 'system'}</div>
                        <div className="text-slate-500">{r.actor_role}</div>
                      </td>
                      <td className="px-3 py-2.5"><Badge tone={toneFor(r.action)}>{r.action}</Badge></td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-slate-600">{r.target_type}{r.target_id ? `:${r.target_id.slice(0, 18)}` : ''}</td>
                      <td className="max-w-xs px-3 py-2.5 font-mono text-[11px] text-slate-600 break-words">
                        {r.details && Object.keys(r.details).length ? JSON.stringify(r.details) : '—'}
                      </td>
                      <td className="px-5 py-2.5 font-mono text-[11px] text-slate-500">{r.ip_address || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {!error && total > PAGE && (
            <div className="flex items-center justify-between border-t border-slate-900/[0.06] px-5 py-3 text-xs text-slate-600">
              <span>{offset + 1}–{Math.min(offset + PAGE, total)} of {total}</span>
              <div className="flex gap-2">
                <Button size="sm" variant="secondary" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</Button>
                <Button size="sm" variant="secondary" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)}>Next</Button>
              </div>
            </div>
          )}
        </Card>

        <Card>
          <CardHeader title="Recent manual gate actions" description="From the gate_actions table (last 50)" />
          {gateActions.length === 0 ? (
            <EmptyState title="No manual gate actions" />
          ) : (
            <ul className="divide-y divide-slate-900/[0.06]">
              {gateActions.map((g) => (
                <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-xs">
                  <span className="flex items-center gap-2">
                    <Badge tone={g.action === 'close' ? 'slate' : 'brand'}>{g.action}</Badge>
                    <span className="font-mono text-slate-700">{g.gate?.gate_code || '—'}</span>
                    <span className="text-slate-600">{g.reason}</span>
                  </span>
                  <span className="text-slate-500">{formatDateTime(g.created_at)} · {g.ip_address}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </DashboardLayout>
  );
}
