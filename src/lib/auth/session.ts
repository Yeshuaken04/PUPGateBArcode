import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { hasPermission, isValidRole, type Permission } from '@/lib/auth/roles';
import { verifyDeviceAuth } from '@/lib/gate/security';
import type { UserRole } from '@/types/database';

export interface SessionContext {
  kind: 'user';
  userId: string;
  email: string | null;
  role: UserRole;
  fullName: string;
}

export interface DeviceContext {
  kind: 'device';
}

type AuthResult<T> = { ok: true; ctx: T } | { ok: false; response: NextResponse };

function deny(status: 401 | 403, error: string): { ok: false; response: NextResponse } {
  return { ok: false, response: NextResponse.json({ error }, { status }) };
}

/**
 * Resolves the authenticated user from the Supabase session cookie.
 * `auth.getUser()` validates the JWT with the Supabase Auth server, so a
 * forged cookie cannot pass. The role is read from `profiles` with the
 * service client (the user cannot influence it).
 */
export async function getSessionContext(): Promise<SessionContext | null> {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();
  if (error || !user) return null;

  const admin = getAdminClient();
  const { data: profile } = await admin
    .from('profiles')
    .select('full_name, role, active')
    .eq('id', user.id)
    .maybeSingle();

  if (!profile || profile.active === false || !isValidRole(profile.role)) return null;

  return {
    kind: 'user',
    userId: user.id,
    email: user.email ?? null,
    role: profile.role,
    fullName: profile.full_name || user.email || 'User',
  };
}

/** Require a signed-in, active user holding `permission`. */
export async function requireUser(permission?: Permission): Promise<AuthResult<SessionContext>> {
  let ctx: SessionContext | null;
  try {
    ctx = await getSessionContext();
  } catch (err) {
    console.error('[AUTH_SESSION_ERROR]', err);
    return deny(401, 'Authentication service unavailable');
  }
  if (!ctx) return deny(401, 'Authentication required');
  if (permission && !hasPermission(ctx.role, permission)) {
    return deny(403, 'You do not have permission to perform this action');
  }
  return { ok: true, ctx };
}

/**
 * For endpoints used by both hardware devices (Bearer GATE_API_SECRET) and
 * signed-in operators in the browser (session cookie). A device token is
 * only checked when an Authorization header is present.
 */
export async function requireUserOrDevice(
  request: NextRequest,
  permission: Permission
): Promise<AuthResult<SessionContext | DeviceContext>> {
  if (request.headers.get('authorization')) {
    const device = verifyDeviceAuth(request);
    if (device.authorized) return { ok: true, ctx: { kind: 'device' } };
    return deny(401, device.reason || 'Invalid device credentials');
  }
  return requireUser(permission);
}

export function clientIp(request: NextRequest): string {
  return (
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-real-ip') ||
    'unknown'
  );
}
