import { NextRequest, NextResponse } from 'next/server';
import { getAdminClient } from '@/lib/supabase/admin';
import { requireUser } from '@/lib/auth/session';
import { hourLabel, startOfLocalDay } from '@/lib/time';

export const dynamic = 'force-dynamic';

/**
 * Campus time zone. Servers (Netlify) run in UTC, so using Date#getHours()
 * put a 7 PM Philippine scan in the "11 AM" bucket and started "today" at
 * 8 AM local time. All bucketing is done in this zone instead.
 */
const APP_TIMEZONE = process.env.APP_TIMEZONE || 'Asia/Manila';

export async function GET(request: NextRequest) {
  const auth = await requireUser('viewDashboard');
  if (!auth.ok) return auth.response;
  try {
    const { searchParams } = new URL(request.url);
    const period = searchParams.get('period') || 'daily'; // 'daily' | 'weekly' | 'monthly' | 'all'

    const supabase = getAdminClient();

    // Period start
    const now = new Date();
    let periodStart = startOfLocalDay(now, APP_TIMEZONE);
    if (period === 'weekly') {
      periodStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    } else if (period === 'monthly') {
      periodStart = startOfLocalDay(now, APP_TIMEZONE, true);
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

    // Hourly buckets for all 24 hours, in campus local time (no scan is dropped)
    const hourly = Array.from({ length: 24 }, (_, h) => ({ hour: h, label: hourLabel(h), entries: 0, exits: 0, denied: 0 }));
    const hourFmt = new Intl.DateTimeFormat('en-US', { timeZone: APP_TIMEZONE, hour: '2-digit', hourCycle: 'h23' });
    for (const log of logsData || []) {
      const h = Number(hourFmt.format(new Date(log.scanned_at))) % 24;
      const bucket = hourly[h];
      if (!bucket) continue;
      if (log.result === 'denied') bucket.denied += 1;
      else if (log.result === 'allowed' && log.direction === 'entry') bucket.entries += 1;
      else if (log.result === 'allowed' && log.direction === 'exit') bucket.exits += 1;
    }

    const hourlyDistribution = hourly.map(({ label, entries, exits, denied }) => ({ label, entries, exits, denied }));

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
          timeZone: APP_TIMEZONE,
          periodStart: periodStart.toISOString(),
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
