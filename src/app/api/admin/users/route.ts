import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAdminClient } from '@/lib/supabase/admin';
import { requireUser, clientIp, type SessionContext } from '@/lib/auth/session';
import { assignableRoles, canManageRole, isValidRole, ALL_ROLES } from '@/lib/auth/roles';
import { writeAudit } from '@/lib/audit';
import { isValidUUID } from '@/lib/utils';
import type { UserRole } from '@/types/database';

export const dynamic = 'force-dynamic';

const PASSWORD = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(72)
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/[0-9]/, 'Password must contain a number');

const CreateSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  full_name: z.string().trim().min(2).max(80),
  role: z.enum(ALL_ROLES as [UserRole, ...UserRole[]]),
  password: PASSWORD,
});

const UpdateSchema = z.object({
  id: z.string().refine(isValidUUID, 'Invalid user id'),
  role: z.enum(ALL_ROLES as [UserRole, ...UserRole[]]).optional(),
  active: z.boolean().optional(),
  full_name: z.string().trim().min(2).max(80).optional(),
  password: PASSWORD.optional(),
});

async function countActiveSuperAdmins(): Promise<number> {
  const { count } = await getAdminClient()
    .from('profiles')
    .select('id', { count: 'exact', head: true })
    .eq('role', 'super_admin')
    .eq('active', true);
  return count ?? 0;
}

/**
 * Accounts still holding a retired role (faculty / viewer, before the
 * 20261209 migration converts them) can only be reassigned by a Super Admin.
 */
function canManageTarget(actor: UserRole, targetRole: unknown): boolean {
  return isValidRole(targetRole) ? canManageRole(actor, targetRole) : actor === 'super_admin';
}

function forbidden(msg: string) {
  return NextResponse.json({ error: msg }, { status: 403 });
}

/** List accounts. Admins see everyone but can only act on lower roles. */
export async function GET() {
  const auth = await requireUser('manageUsers');
  if (!auth.ok) return auth.response;
  const sb = getAdminClient();

  const [{ data: profiles, error }, usersRes] = await Promise.all([
    sb.from('profiles').select('id, full_name, role, active, department, created_at, updated_at').order('created_at'),
    sb.auth.admin.listUsers({ page: 1, perPage: 1000 }),
  ]);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const authById = new Map((usersRes.data?.users || []).map((u) => [u.id, u]));
  const data = (profiles || []).map((p) => {
    const u = authById.get(p.id);
    return {
      ...p,
      email: u?.email ?? null,
      last_sign_in_at: u?.last_sign_in_at ?? null,
      manageable: p.id !== auth.ctx.userId && canManageTarget(auth.ctx.role, p.role),
      is_self: p.id === auth.ctx.userId,
    };
  });

  return NextResponse.json({
    success: true,
    data,
    assignableRoles: assignableRoles(auth.ctx.role),
    actorRole: auth.ctx.role,
  });
}

/** Create an account with a role the actor is allowed to assign. */
export async function POST(request: NextRequest) {
  const auth = await requireUser('manageUsers');
  if (!auth.ok) return auth.response;

  const parsed = CreateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation error', details: parsed.error.flatten().fieldErrors }, { status: 400 });
  }
  const { email, full_name, role, password } = parsed.data;
  if (!canManageRole(auth.ctx.role, role)) {
    return forbidden(`Your role cannot create ${role} accounts.`);
  }

  const sb = getAdminClient();
  const { data: created, error } = await sb.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    // role mirrored in metadata only so the legacy (pre-migration) trigger does not reset it;
    // after the 20261208 migration the trigger ignores metadata entirely.
    user_metadata: { full_name, role },
  });
  if (error || !created.user) {
    const status = /already/i.test(error?.message || '') ? 409 : 400;
    return NextResponse.json({ error: error?.message || 'Could not create user' }, { status });
  }

  // The DB trigger creates the profile deactivated (no access); set the intended role and activate it here.
  const { error: profErr } = await sb
    .from('profiles')
    .upsert({ id: created.user.id, full_name, role, active: true }, { onConflict: 'id' });
  if (profErr) {
    // Roll back the auth user so we never leave an account without a defined role.
    await sb.auth.admin.deleteUser(created.user.id);
    return NextResponse.json({ error: `Profile creation failed: ${profErr.message}` }, { status: 500 });
  }

  await writeAudit(auth.ctx, {
    action: 'user.create',
    targetType: 'profile',
    targetId: created.user.id,
    details: { email, role },
    ip: clientIp(request),
  });
  return NextResponse.json({ success: true, data: { id: created.user.id, email, role } }, { status: 201 });
}

/** Change role / status / name / password of a manageable account. */
export async function PATCH(request: NextRequest) {
  const auth = await requireUser('manageUsers');
  if (!auth.ok) return auth.response;

  const parsed = UpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: 'Validation error', details: parsed.error.flatten().fieldErrors }, { status: 400 });
  }
  const { id, role, active, full_name, password } = parsed.data;
  const actor: SessionContext = auth.ctx;
  const sb = getAdminClient();

  const { data: target } = await sb.from('profiles').select('id, role, active, full_name').eq('id', id).maybeSingle();
  if (!target) {
    return NextResponse.json({ error: 'User not found' }, { status: 404 });
  }

  const isSelf = id === actor.userId;
  if (isSelf && (role !== undefined || active !== undefined)) {
    return forbidden('You cannot change your own role or status. Ask another Super Admin.');
  }
  if (!isSelf && !canManageTarget(actor.role, target.role)) {
    return forbidden(`Your role cannot modify ${target.role} accounts.`);
  }
  if (role && !canManageRole(actor.role, role)) {
    return forbidden(`Your role cannot assign the ${role} role.`);
  }

  // Never remove the last active Super Admin
  const losesSuperAdmin =
    target.role === 'super_admin' && target.active && ((role && role !== 'super_admin') || active === false);
  if (losesSuperAdmin && (await countActiveSuperAdmins()) <= 1) {
    return NextResponse.json({ error: 'Cannot demote or deactivate the last active Super Admin.' }, { status: 409 });
  }

  const update: Record<string, unknown> = {};
  if (role !== undefined) update.role = role;
  if (active !== undefined) update.active = active;
  if (full_name !== undefined) update.full_name = full_name;

  if (Object.keys(update).length > 0) {
    const { error } = await sb.from('profiles').update(update).eq('id', id);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  }

  if (role !== undefined || full_name !== undefined) {
    await sb.auth.admin.updateUserById(id, {
      user_metadata: { full_name: full_name ?? target.full_name, role: role ?? target.role },
    });
  }

  if (password) {
    const { error } = await sb.auth.admin.updateUserById(id, { password });
    if (error) return NextResponse.json({ error: error.message }, { status: 400 });
  }
  if (active === false) {
    // Ban at the auth layer too, so existing refresh tokens stop working.
    await sb.auth.admin.updateUserById(id, { ban_duration: '876000h' });
  } else if (active === true) {
    await sb.auth.admin.updateUserById(id, { ban_duration: 'none' });
  }

  const ip = clientIp(request);
  if (role !== undefined && role !== target.role) {
    await writeAudit(actor, { action: 'user.role_change', targetType: 'profile', targetId: id, details: { from: target.role, to: role }, ip });
  }
  if (active !== undefined && active !== target.active) {
    await writeAudit(actor, { action: active ? 'user.activate' : 'user.deactivate', targetType: 'profile', targetId: id, ip });
  }
  if (password) {
    await writeAudit(actor, { action: 'user.password_reset', targetType: 'profile', targetId: id, ip });
  }
  if (full_name !== undefined && full_name !== target.full_name) {
    await writeAudit(actor, { action: 'user.rename', targetType: 'profile', targetId: id, details: { full_name }, ip });
  }

  return NextResponse.json({ success: true });
}
