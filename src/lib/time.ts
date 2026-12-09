/** Time-zone helpers (dependency-free; unit tested in tests/time.test.ts). */

export function tzParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), min: get('minute'), s: get('second') };
}

/** UTC instant of local midnight (day = 1 for start of month) in `timeZone`. */
export function startOfLocalDay(now: Date, timeZone: string, firstOfMonth = false): Date {
  const p = tzParts(now, timeZone);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
  const offsetMs = Math.round((asUtc - now.getTime()) / 60000) * 60000;
  return new Date(Date.UTC(p.y, p.m - 1, firstOfMonth ? 1 : p.d) - offsetMs);
}

export function hourLabel(h24: number): string {
  return `${String(h24 % 12 || 12).padStart(2, '0')} ${h24 >= 12 ? 'PM' : 'AM'}`;
}
export const revalidate = 0;
