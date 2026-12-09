import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startOfLocalDay, hourLabel, tzParts } from '../src/lib/time.ts';

test('7 PM Philippine time (11:41 UTC) is hour 19 in Asia/Manila', () => {
  const p = tzParts(new Date('2026-12-08T11:41:41Z'), 'Asia/Manila');
  assert.equal(p.h, 19);
  assert.equal(hourLabel(p.h), '07 PM');
});

test('"today" starts at Manila midnight, not UTC/server midnight', () => {
  const start = startOfLocalDay(new Date('2026-12-08T11:41:41Z'), 'Asia/Manila');
  assert.equal(start.toISOString(), '2026-12-07T16:00:00.000Z');
  // 1 AM Manila on Dec 9 is still Dec 8 in UTC — must belong to Manila's Dec 9
  const early = startOfLocalDay(new Date('2026-12-08T17:30:00Z'), 'Asia/Manila');
  assert.equal(early.toISOString(), '2026-12-08T16:00:00.000Z');
});

test('start of month in Manila', () => {
  assert.equal(startOfLocalDay(new Date('2026-12-08T11:00:00Z'), 'Asia/Manila', true).toISOString(), '2026-11-30T16:00:00.000Z');
});

test('hour labels cover 12 AM .. 11 PM', () => {
  assert.equal(hourLabel(0), '12 AM');
  assert.equal(hourLabel(12), '12 PM');
  assert.equal(hourLabel(23), '11 PM');
});
