import { NextResponse } from 'next/server';
import { requireUser } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';

/** Current user's identity and role (role resolved server-side from profiles). */
export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const { userId, email, role, fullName } = auth.ctx;
  return NextResponse.json(
    { success: true, data: { id: userId, email, role, fullName } },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}
