import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getAdminClient } from '@/lib/supabase/admin';
import { requireUser, clientIp } from '@/lib/auth/session';
import { writeAudit } from '@/lib/audit';
import { DEFAULT_SCANNER_POLICY, SCANNER_FORMATS } from '@/lib/scanner/core';

export const dynamic = 'force-dynamic';

const ScannerPolicySchema = z.object({
  cooldownMs: z.number().int().min(500).max(60000),
  minLength: z.number().int().min(1).max(64),
  maxInterKeyMs: z.number().int().min(5).max(200),
  terminator: z.enum(['enter', 'tab', 'enter_or_tab']),
  formats: z.array(z.enum(SCANNER_FORMATS)).min(1),
});

/** System-wide scanner policy (defaults every workstation starts from). */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { data, error } = await getAdminClient()
    .from('system_settings')
    .select('value, updated_at')
    .eq('key', 'scanner')
    .maybeSingle();
  const parsed = data ? ScannerPolicySchema.safeParse(data.value) : null;
  return NextResponse.json({
    success: true,
    data: {
      scanner: parsed?.success ? parsed.data : DEFAULT_SCANNER_POLICY,
      updatedAt: data?.updated_at ?? null,
      migrationApplied: !error,
    },
  });
}

export async function PUT(request: NextRequest) {
  const auth = await requireUser('manageSystemSettings');
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const parsed = ScannerPolicySchema.safeParse(body?.scanner);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid scanner settings', details: parsed.error.flatten().fieldErrors },
      { status: 400 }
    );
  }
  const { error } = await getAdminClient()
    .from('system_settings')
    .upsert({ key: 'scanner', value: parsed.data, updated_by: auth.ctx.userId, updated_at: new Date().toISOString() });
  if (error) {
    return NextResponse.json(
      { error: `Could not save settings (${error.message}). Has the 20261208 migration been applied?` },
      { status: 500 }
    );
  }
  await writeAudit(auth.ctx, {
    action: 'settings.scanner_update',
    targetType: 'system_settings',
    targetId: 'scanner',
    details: parsed.data,
    ip: clientIp(request),
  });
  return NextResponse.json({ success: true, data: parsed.data });
}
