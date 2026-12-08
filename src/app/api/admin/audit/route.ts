import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { requireUser } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

/** Administrative audit trail combined with manual gate actions. Super Admin only. */
export async function GET(request: NextRequest) {
  const auth = await requireUser('viewAuditLogs');
  if (!auth.ok) return auth.response;

  const sp = new URL(request.url).searchParams;
  const limit = Math.min(Math.max(parseInt(sp.get('limit') || '100', 10) || 100, 1), 500);
  const offset = Math.max(parseInt(sp.get('offset') || '0', 10) || 0, 0);
  const action = sp.get('action');

  const sb = getAdminClient();
  let q = sb
    .from('audit_logs')
    .select('id, actor_id, actor_email, actor_role, action, target_type, target_id, details, ip_address, created_at', {
      count: 'exact',
    })
    .order('created_at', { ascending: false })
    .range(offset, offset + limit - 1);
  if (action) q = q.ilike('action', `${action.replace(/[^a-z0-9_.]/gi, '').replace(/_/g, '\\_')}%`);

  const [{ data, count, error }, { data: gateActions }] = await Promise.all([
    q,
    sb
      .from('gate_actions')
      .select('id, action, reason, ip_address, created_at, initiated_by, gate:gates(gate_code)')
      .order('created_at', { ascending: false })
      .limit(50),
  ]);

  if (error) {
    return NextResponse.json(
      {
        error: `Audit log unavailable: ${error.message}. Apply supabase/migrations/20261208_rbac_super_admin.sql.`,
        migrationRequired: true,
        gateActions: gateActions || [],
      },
      { status: 503 }
    );
  }

  return NextResponse.json({ success: true, data: data || [], total: count ?? 0, gateActions: gateActions || [] });
}
