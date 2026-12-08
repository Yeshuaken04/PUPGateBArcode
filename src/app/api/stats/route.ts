import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { requireUser } from '@/lib/auth/session';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET(request: NextRequest) {
  const auth = await requireUser('viewDashboard');
  if (!auth.ok) return auth.response;
  try {
    const { searchParams } = new URL(request.url);
    const period = searchParams.get('period') || 'daily'; // 'daily' | 'weekly' | 'monthly' | 'all'

    const supabase = getAdminClient();

    // Period start
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    let periodStart = todayStart;
    if (period === 'weekly') {
      periodStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (period === 'monthly') {
      periodStart = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0);
    }
    const since = periodStart.toISOString();
    const head = { count: 'exact' as const, head: true };

    // All queries are independent: run them concurrently instead of 11
    // sequential round-trips (latency is now ~max(query) instead of sum).
    const [
      { count: studentCount },
      { count: facultyCount },
      { count: visitorCount },
      { count: vehicleCount },
      { count: presenceInside },
      { count: entriesToday },
      { count: exitsToday },
      { count: deniedToday },
      { count: totalScans },
      { count: allowedScans },
      { data: logsData },
    ] = await Promise.all([
      supabase.from('students').select('id', head).eq('person_type', 'student'),
      supabase.from('students').select('id', head).eq('person_type', 'faculty'),
      supabase.from('students').select('id', head).eq('person_type', 'visitor'),
      supabase.from('vehicles').select('id', head),
      supabase.from('student_presence').select('student_id', head).eq('current_status', 'inside'),
      supabase.from('access_logs').select('id', head).eq('direction', 'entry').gte('scanned_at', since),
      supabase.from('access_logs').select('id', head).eq('direction', 'exit').gte('scanned_at', since),
      supabase.from('access_logs').select('id', head).eq('result', 'denied').gte('scanned_at', since),
      supabase.from('access_logs').select('id', head),
      supabase.from('access_logs').select('id', head).eq('result', 'allowed'),
      supabase
        .from('access_logs')
        .select('scanned_at, direction, result')
        .gte('scanned_at', since)
        .order('scanned_at', { ascending: true })
        .limit(5000),
    ]);

    // Build hourly buckets (06 AM to 08 PM)
    const hours = ['06 AM', '07 AM', '08 AM', '09 AM', '10 AM', '11 AM', '12 PM', '01 PM', '02 PM', '03 PM', '04 PM', '05 PM', '06 PM', '07 PM', '08 PM'];
    const hourlyMap: Record<string, { label: string; entries: number; exits: number; denied: number }> = {};
    for (const h of hours) {
      hourlyMap[h] = { label: h, entries: 0, exits: 0, denied: 0 };
    }

    if (logsData && logsData.length > 0) {
      for (const log of logsData) {
        const d = new Date(log.scanned_at);
        const h24 = d.getHours();
        const ampm = h24 >= 12 ? 'PM' : 'AM';
        const h12 = h24 % 12 || 12;
        const formattedHour = `${String(h12).padStart(2, '0')} ${ampm}`;

        if (hourlyMap[formattedHour]) {
          if (log.result === 'denied') {
            hourlyMap[formattedHour].denied += 1;
          } else if (log.direction === 'entry') {
            hourlyMap[formattedHour].entries += 1;
          } else if (log.direction === 'exit') {
            hourlyMap[formattedHour].exits += 1;
          }
        }
      }
    }

    const hourlyDistribution = Object.values(hourlyMap);

    const safeTotal = totalScans || 0;
    const safeAllowed = allowedScans || 0;
    const approvalRate = safeTotal > 0 ? ((safeAllowed / safeTotal) * 100).toFixed(1) : '100.0';

    return NextResponse.json(
      {
        success: true,
        data: {
          studentCount: studentCount || 0,
          facultyCount: facultyCount || 0,
          visitorCount: visitorCount || 0,
          vehicleCount: vehicleCount || 0,
          insideCount: presenceInside !== null && presenceInside !== undefined ? presenceInside : Math.max(0, (entriesToday || 0) - (exitsToday || 0)),
          entriesToday: entriesToday || 0,
          exitsToday: exitsToday || 0,
          deniedToday: deniedToday || 0,
          totalScans: safeTotal,
          approvalRate,
          hourlyDistribution,
        },
      },
      {
        headers: {
          'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
          'Pragma': 'no-cache',
          'Expires': '0',
        },
      }
    );
  } catch (err: any) {
    console.error('[GET_STATS_ERROR]', err);
    return NextResponse.json({ error: err?.message || 'Server error' }, { status: 500 });
  }
}
