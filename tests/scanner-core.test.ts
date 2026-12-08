// Run: npm test   (node --test with built-in TypeScript type stripping, Node >= 22.18)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  DedupeCache,
  KeystrokeBurstDetector,
  normalizeScan,
  sanitizeSettings,
  validateBarcode,
  DEFAULT_SCANNER_SETTINGS,
} from '../src/lib/scanner/core.ts';

function typeString(d: KeystrokeBurstDetector, text: string, start: number, gapMs: number, terminator = 'Enter') {
  let t = start;
  let last: ReturnType<KeystrokeBurstDetector['feed']> = { kind: 'none' };
  for (const ch of text) {
    last = d.feed(ch, t);
    t += gapMs;
  }
  last = d.feed(terminator, t);
  return { result: last, end: t };
}

const cfg = { minLength: 4, maxInterKeyMs: 35, terminator: 'enter_or_tab' as const };

test('HID scanner burst (8 ms/key + Enter) is detected', () => {
  const d = new KeystrokeBurstDetector(cfg);
  const { result } = typeString(d, '2021-12345', 1000, 8);
  assert.equal(result.kind, 'scan');
  if (result.kind === 'scan') {
    assert.equal(result.value, '2021-12345');
    assert.ok(result.avgIntervalMs <= 10);
  }
});

test('Tab terminator is accepted when configured', () => {
  const d = new KeystrokeBurstDetector(cfg);
  assert.equal(typeString(d, 'QR-PUP-1', 0, 5, 'Tab').result.kind, 'scan');
  const enterOnly = new KeystrokeBurstDetector({ ...cfg, terminator: 'enter' });
  assert.equal(typeString(enterOnly, 'QR-PUP-1', 0, 5, 'Tab').result.kind, 'none');
});

test('human typing (120 ms/key) is NOT treated as a scan', () => {
  const d = new KeystrokeBurstDetector(cfg);
  assert.equal(typeString(d, 'hello world', 0, 120).result.kind, 'none');
});

test('fast but too-short bursts are rejected (min length)', () => {
  const d = new KeystrokeBurstDetector(cfg);
  assert.equal(typeString(d, 'abc', 0, 5).result.kind, 'none');
});

test('a stale buffer is discarded before a new burst', () => {
  const d = new KeystrokeBurstDetector(cfg);
  d.feed('x', 0);
  d.feed('y', 10);
  // long pause, then a real scan: the stray "xy" must not be prefixed
  const { result } = typeString(d, 'ABCD1234', 5000, 6);
  assert.equal(result.kind, 'scan');
  if (result.kind === 'scan') assert.equal(result.value, 'ABCD1234');
});

test('navigation keys reset the buffer', () => {
  const d = new KeystrokeBurstDetector(cfg);
  for (const [i, ch] of [...'ABCD'].entries()) d.feed(ch, i * 5);
  d.feed('ArrowLeft', 25);
  assert.equal(d.feed('Enter', 30).kind, 'none');
});

test('two consecutive rapid scans are both detected', () => {
  const d = new KeystrokeBurstDetector(cfg);
  const a = typeString(d, 'AAAA1111', 0, 5);
  const b = typeString(d, 'BBBB2222', a.end + 15, 5);
  assert.equal(a.result.kind, 'scan');
  assert.equal(b.result.kind, 'scan');
  if (b.result.kind === 'scan') assert.equal(b.result.value, 'BBBB2222');
});

test('normalizeScan strips prefix/suffix, control chars and whitespace', () => {
  assert.equal(normalizeScan('  ]C12021-12345\r\n', ']C1'), '2021-12345');
  assert.equal(normalizeScan('STX2021-1ETX', 'STX', 'ETX'), '2021-1');
  assert.equal(normalizeScan('\u0002ABC\u0003'), 'ABC');
});

test('validateBarcode enforces length and printable ASCII', () => {
  assert.equal(validateBarcode('', 4).ok, false);
  assert.equal(validateBarcode('abc', 4).ok, false);
  assert.equal(validateBarcode('x'.repeat(129), 4).ok, false);
  assert.equal(validateBarcode('ABCéD', 4).ok, false);
  assert.equal(validateBarcode('2021-12345', 4).ok, true);
});

test('DedupeCache suppresses repeats only inside the cooldown', () => {
  const c = new DedupeCache(3000);
  assert.equal(c.isDuplicate('GATE-01|A', 0), false);
  assert.equal(c.isDuplicate('GATE-01|A', 2999), true);
  assert.equal(c.isDuplicate('GATE-02|A', 100), false, 'different gate is not a duplicate');
  assert.equal(c.isDuplicate('GATE-01|A', 3000), false);
});

test('sanitizeSettings clamps values and ignores garbage', () => {
  const s = sanitizeSettings({ cooldownMs: -5, minLength: 999, terminator: 'space', formats: ['qr_code', 'nope'], enabled: 'yes' });
  assert.equal(s.cooldownMs, 500);
  assert.equal(s.minLength, 64);
  assert.equal(s.terminator, DEFAULT_SCANNER_SETTINGS.terminator);
  assert.deepEqual(s.formats, ['qr_code']);
  assert.equal(s.enabled, true);
  assert.deepEqual(sanitizeSettings(null), DEFAULT_SCANNER_SETTINGS);
});

test('directionMode defaults to auto and only accepts auto/fixed', () => {
  assert.equal(DEFAULT_SCANNER_SETTINGS.directionMode, 'auto');
  assert.equal(sanitizeSettings({ directionMode: 'fixed' }).directionMode, 'fixed');
  assert.equal(sanitizeSettings({ directionMode: 'sideways' }).directionMode, 'auto');
});
