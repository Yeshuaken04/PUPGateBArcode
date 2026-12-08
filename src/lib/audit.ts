import { getAdminClient } from '@/lib/supabase/admin';
import type { SessionContext } from '@/lib/auth/session';

export interface AuditEntry {
  action: string; // e.g. 'user.create', 'user.role_change', 'logs.purge'
  targetType?: string;
  targetId?: string | null;
  details?: Record<string, unknown>;
  ip?: string;
}

/**
 * Writes an administrative audit record (table created by
 * supabase/migrations/20261208_rbac_super_admin.sql). Audit failures are
 * logged server-side but never block the primary action; the System
 * Monitor page reports when the audit table is missing.
 */
export async function writeAudit(actor: SessionContext | null, entry: AuditEntry): Promise<void> {
  try {
    const { error } = await getAdminClient().from('audit_logs').insert({
      actor_id: actor?.userId ?? null,
      actor_email: actor?.email ?? null,
      actor_role: actor?.role ?? null,
      action: entry.action,
      target_type: entry.targetType ?? null,
      target_id: entry.targetId ?? null,
      details: entry.details ?? {},
      ip_address: entry.ip ?? null,
    });
    if (error) console.error('[AUDIT_WRITE_FAILED]', entry.action, error.message);
  } catch (err) {
    console.error('[AUDIT_WRITE_EXCEPTION]', entry.action, err);
  }
}
