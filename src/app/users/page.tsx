'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { UserPlus, RefreshCw, KeyRound, ShieldCheck, Users } from 'lucide-react';
import DashboardLayout from '@/components/DashboardLayout';
import { Badge, Button, Card, CardHeader, EmptyState, Field, inputClass } from '@/components/ui';
import { useToast } from '@/components/providers/ToastProvider';
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from '@/lib/auth/roles';
import { formatDateTime } from '@/lib/utils';
import type { UserRole } from '@/types/database';

interface UserRow {
  id: string;
  full_name: string;
  email: string | null;
  role: UserRole;
  active: boolean;
  last_sign_in_at: string | null;
  created_at: string;
  manageable: boolean;
  is_self: boolean;
}

const ROLE_TONE: Record<UserRole, 'brand' | 'red' | 'green' | 'slate'> = {
  super_admin: 'red',
  admin: 'brand',
  guard: 'green',
};

async function api(method: string, body?: unknown) {
  const res = await fetch('/api/admin/users', {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const details = json.details ? Object.values(json.details).flat().join(' ') : '';
    throw new Error([json.error, details].filter(Boolean).join(': ') || `HTTP ${res.status}`);
  }
  return json;
}

export default function UsersPage() {
  const toast = useToast();
  const [rows, setRows] = useState<UserRow[]>([]);
  const [assignable, setAssignable] = useState<UserRole[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ email: '', full_name: '', role: 'guard' as UserRole, password: '' });
  const [resetFor, setResetFor] = useState<UserRow | null>(null);
  const [newPassword, setNewPassword] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const json = await api('GET');
      setRows(json.data);
      setAssignable(json.assignableRoles);
      setLoadError(null);
    } catch (e: any) {
      setLoadError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const update = async (row: UserRow, patch: Partial<Pick<UserRow, 'role' | 'active'>> & { password?: string }, label: string) => {
    setSavingId(row.id);
    try {
      await api('PATCH', { id: row.id, ...patch });
      toast.success(label, row.email || row.full_name);
      await load();
    } catch (e: any) {
      toast.error('Update failed', e.message);
    } finally {
      setSavingId(null);
    }
  };

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      await api('POST', form);
      toast.success('Account created', `${form.email} · ${ROLE_LABELS[form.role]}`);
      setForm({ email: '', full_name: '', role: assignable.includes('guard') ? 'guard' : assignable[0], password: '' });
      setShowCreate(false);
      await load();
    } catch (err: any) {
      toast.error('Could not create account', err.message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <DashboardLayout title="Users & Roles" subtitle="Manage accounts and role-based access. All changes are enforced and audited on the server.">
      <div className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {(Object.keys(ROLE_LABELS) as UserRole[]).map((r) => (
            <Card key={r} className="p-3.5">
              <Badge tone={ROLE_TONE[r]}>{ROLE_LABELS[r]}</Badge>
              <p className="mt-2 text-[11px] leading-relaxed text-slate-600">{ROLE_DESCRIPTIONS[r]}</p>
            </Card>
          ))}
        </div>

        <Card>
          <CardHeader
            title="Accounts"
            description={assignable.length ? `You can assign: ${assignable.map((r) => ROLE_LABELS[r]).join(', ')}` : undefined}
            actions={
              <>
                <Button variant="secondary" size="sm" onClick={load} loading={loading} aria-label="Refresh">
                  <RefreshCw className="h-3.5 w-3.5" /> Refresh
                </Button>
                {assignable.length > 0 && (
                  <Button size="sm" onClick={() => setShowCreate((v) => !v)}>
                    <UserPlus className="h-3.5 w-3.5" /> New account
                  </Button>
                )}
              </>
            }
          />

          {showCreate && (
            <form onSubmit={create} className="grid gap-3 border-b border-slate-100 bg-slate-50/60 px-5 py-4 sm:grid-cols-2 lg:grid-cols-5">
              <Field label="Full name" htmlFor="nu-name">
                <input id="nu-name" required minLength={2} className={inputClass} value={form.full_name} onChange={(e) => setForm({ ...form, full_name: e.target.value })} />
              </Field>
              <Field label="Email" htmlFor="nu-email">
                <input id="nu-email" type="email" required autoComplete="off" className={inputClass} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </Field>
              <Field label="Role" htmlFor="nu-role">
                <select id="nu-role" className={inputClass} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}>
                  {assignable.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Initial password" htmlFor="nu-pass" hint="Min 12 chars, letters + numbers">
                <input id="nu-pass" type="password" required minLength={12} autoComplete="new-password" className={inputClass} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
              </Field>
              <div className="flex items-end gap-2">
                <Button type="submit" loading={creating}>Create</Button>
                <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>Cancel</Button>
              </div>
            </form>
          )}

          {loadError ? (
            <div role="alert" className="m-5 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
              {loadError}
            </div>
          ) : loading && rows.length === 0 ? (
            <div className="space-y-2 p-5" aria-busy="true">
              {[0, 1, 2].map((i) => <div key={i} className="h-10 animate-pulse rounded-lg bg-slate-100" />)}
            </div>
          ) : rows.length === 0 ? (
            <EmptyState icon={<Users className="h-8 w-8" />} title="No accounts yet" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-100 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    <th scope="col" className="px-5 py-2.5">User</th>
                    <th scope="col" className="px-3 py-2.5">Role</th>
                    <th scope="col" className="px-3 py-2.5">Status</th>
                    <th scope="col" className="px-3 py-2.5">Last sign-in</th>
                    <th scope="col" className="px-5 py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows.map((u) => {
                    const busy = savingId === u.id;
                    return (
                      <tr key={u.id} className="align-middle hover:bg-slate-50/60">
                        <td className="px-5 py-3">
                          <div className="font-medium text-slate-900">
                            {u.full_name} {u.is_self && <span className="text-xs font-normal text-slate-500">(you)</span>}
                          </div>
                          <div className="text-xs text-slate-500">{u.email || '—'}</div>
                        </td>
                        <td className="px-3 py-3">
                          {u.manageable ? (
                            <select
                              aria-label={`Role for ${u.full_name}`}
                              disabled={busy}
                              value={ROLE_LABELS[u.role] ? u.role : ''}
                              onChange={(e) => {
                                const role = e.target.value as UserRole;
                                if (role === 'super_admin' && !confirm(`Grant SUPER ADMIN (full system control) to ${u.email}?`)) return;
                                update(u, { role }, `Role changed to ${ROLE_LABELS[role]}`);
                              }}
                              className="rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                            >
                              {!ROLE_LABELS[u.role] && (
                                <option value="" disabled>{u.role} (retired role)</option>
                              )}
                              {assignable.map((r) => (
                                <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                              ))}
                            </select>
                          ) : (
                            <Badge tone={ROLE_TONE[u.role] ?? 'slate'}>
                              {u.role === 'super_admin' && <ShieldCheck className="h-3 w-3" />}
                              {ROLE_LABELS[u.role] ?? `${u.role} (retired role)`}
                            </Badge>
                          )}
                        </td>
                        <td className="px-3 py-3">
                          <Badge tone={u.active ? 'green' : 'slate'}>{u.active ? 'Active' : 'Deactivated'}</Badge>
                        </td>
                        <td className="px-3 py-3 text-xs text-slate-600">{u.last_sign_in_at ? formatDateTime(u.last_sign_in_at) : 'Never'}</td>
                        <td className="px-5 py-3">
                          <div className="flex justify-end gap-1.5">
                            {u.manageable && (
                              <>
                                <Button variant="secondary" size="sm" disabled={busy} onClick={() => { setResetFor(u); setNewPassword(''); }}>
                                  <KeyRound className="h-3.5 w-3.5" /> Password
                                </Button>
                                <Button
                                  variant={u.active ? 'danger' : 'secondary'}
                                  size="sm"
                                  loading={busy}
                                  onClick={() => {
                                    if (u.active && !confirm(`Deactivate ${u.email}? They will be signed out of all API access immediately.`)) return;
                                    update(u, { active: !u.active }, u.active ? 'Account deactivated' : 'Account reactivated');
                                  }}
                                >
                                  {u.active ? 'Deactivate' : 'Activate'}
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {resetFor && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="pw-title">
            <Card className="w-full max-w-sm p-5">
              <h2 id="pw-title" className="text-sm font-semibold text-slate-900">Set new password</h2>
              <p className="mt-1 text-xs text-slate-500">{resetFor.email}</p>
              <form
                className="mt-4 space-y-3"
                onSubmit={async (e) => {
                  e.preventDefault();
                  await update(resetFor, { password: newPassword }, 'Password updated');
                  setResetFor(null);
                }}
              >
                <Field label="New password" htmlFor="pw-new" hint="Min 12 chars, letters + numbers">
                  <input id="pw-new" type="password" autoFocus required minLength={12} autoComplete="new-password" className={inputClass} value={newPassword} onChange={(e) => setNewPassword(e.target.value)} />
                </Field>
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="ghost" onClick={() => setResetFor(null)}>Cancel</Button>
                  <Button type="submit" loading={savingId === resetFor.id}>Save</Button>
                </div>
              </form>
            </Card>
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
