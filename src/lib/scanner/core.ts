/**
 * Scanner core logic — framework-free and dependency-free so it can be unit
 * tested with `node --test` (see tests/scanner-core.test.ts).
 */

export const SCANNER_FORMATS = [
  'code_128',
  'code_39',
  'qr_code',
  'ean_13',
  'ean_8',
  'upc_a',
  'upc_e',
  'itf',
  'codabar',
  'data_matrix',
] as const;
export type ScannerFormat = (typeof SCANNER_FORMATS)[number];

export type Terminator = 'enter' | 'tab' | 'enter_or_tab';

/** System-wide policy (stored in system_settings, edited by Super Admin). */
export interface ScannerPolicy {
  cooldownMs: number;
  minLength: number;
  maxInterKeyMs: number;
  terminator: Terminator;
  formats: ScannerFormat[];
}

export const DEFAULT_SCANNER_POLICY: ScannerPolicy = {
  cooldownMs: 3000,
  minLength: 4,
  maxInterKeyMs: 35,
  terminator: 'enter_or_tab',
  formats: [...SCANNER_FORMATS],
};

/** Per-workstation settings (stored in localStorage). */
export interface ScannerSettings extends ScannerPolicy {
  enabled: boolean;
  cameraEnabled: boolean;
  usbEnabled: boolean;
  autoStartCameras: boolean;
  soundEnabled: boolean;
  prefix: string;
  suffix: string;
  /**
   * 'auto'  = server decides per person: outside -> entry, inside -> exit
   *           (scan the same barcode again to exit).
   * 'fixed' = USB uses the selected gate; entrance camera = entry, exit camera = exit.
   */
  directionMode: 'auto' | 'fixed';
}

export const DEFAULT_SCANNER_SETTINGS: ScannerSettings = {
  ...DEFAULT_SCANNER_POLICY,
  enabled: true,
  cameraEnabled: true,
  usbEnabled: true,
  autoStartCameras: true,
  soundEnabled: true,
  prefix: '',
  suffix: '',
  directionMode: 'auto',
};

export const MAX_BARCODE_LENGTH = 128;

/** Merge untrusted persisted JSON over defaults, keeping only valid values. */
export function sanitizeSettings(raw: unknown, base: ScannerSettings = DEFAULT_SCANNER_SETTINGS): ScannerSettings {
  const out: ScannerSettings = { ...base, formats: [...base.formats] };
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  const bool = (k: keyof ScannerSettings) => {
    if (typeof r[k] === 'boolean') (out as any)[k] = r[k];
  };
  const int = (k: keyof ScannerSettings, min: number, max: number) => {
    const v = r[k];
    if (typeof v === 'number' && Number.isFinite(v)) (out as any)[k] = Math.min(max, Math.max(min, Math.round(v)));
  };
  (['enabled', 'cameraEnabled', 'usbEnabled', 'autoStartCameras', 'soundEnabled'] as const).forEach(bool);
  int('cooldownMs', 500, 60000);
  int('minLength', 1, 64);
  int('maxInterKeyMs', 5, 200);
  if (r.terminator === 'enter' || r.terminator === 'tab' || r.terminator === 'enter_or_tab') out.terminator = r.terminator;
  if (r.directionMode === 'auto' || r.directionMode === 'fixed') out.directionMode = r.directionMode;
  if (typeof r.prefix === 'string') out.prefix = r.prefix.slice(0, 16);
  if (typeof r.suffix === 'string') out.suffix = r.suffix.slice(0, 16);
  if (Array.isArray(r.formats)) {
    const f = r.formats.filter((x): x is ScannerFormat => (SCANNER_FORMATS as readonly string[]).includes(x as string));
    if (f.length > 0) out.formats = f;
  }
  return out;
}

/** Strip configured prefix/suffix, control characters and surrounding whitespace. */
export function normalizeScan(raw: string, prefix = '', suffix = ''): string {
  // eslint-disable-next-line no-control-regex
  let v = String(raw ?? '').replace(/[\u0000-\u001F\u007F]/g, '').trim();
  if (prefix && v.startsWith(prefix)) v = v.slice(prefix.length);
  if (suffix && v.endsWith(suffix)) v = v.slice(0, v.length - suffix.length);
  return v.trim();
}

export type ValidationResult = { ok: true; value: string } | { ok: false; reason: string };

export function validateBarcode(value: string, minLength: number): ValidationResult {
  if (!value) return { ok: false, reason: 'Empty scan' };
  if (value.length < minLength) return { ok: false, reason: `Too short (min ${minLength} characters)` };
  if (value.length > MAX_BARCODE_LENGTH) return { ok: false, reason: `Too long (max ${MAX_BARCODE_LENGTH} characters)` };
  if (!/^[\x20-\x7E]+$/.test(value)) return { ok: false, reason: 'Contains unsupported characters' };
  return { ok: true, value };
}

/** Suppresses repeats of the same code at the same gate within `cooldownMs`. */
export class DedupeCache {
  private seen = new Map<string, number>();
  cooldownMs: number;
  constructor(cooldownMs: number) {
    this.cooldownMs = cooldownMs;
  }

  /** Returns true when `key` was already seen within the cooldown window. Records it otherwise. */
  isDuplicate(key: string, now: number): boolean {
    const last = this.seen.get(key);
    if (last !== undefined && now - last < this.cooldownMs) return true;
    this.seen.set(key, now);
    if (this.seen.size > 500) {
      for (const [k, t] of this.seen) if (now - t >= this.cooldownMs) this.seen.delete(k);
    }
    return false;
  }

  clear() {
    this.seen.clear();
  }
}

export interface BurstConfig {
  minLength: number;
  maxInterKeyMs: number;
  terminator: Terminator;
}

export type BurstResult =
  | { kind: 'none' }
  | { kind: 'scan'; value: string; avgIntervalMs: number };

/**
 * Distinguishes keyboard-emulating (HID) barcode scanners from humans.
 * Scanners emit characters with ~1-20 ms between keys and finish with a
 * terminator (Enter / Tab). Humans type at ~80-250 ms per key. A burst is
 * accepted only if it has >= minLength characters, the AVERAGE inter-key
 * interval is <= maxInterKeyMs and the terminator arrives promptly.
 */
export class KeystrokeBurstDetector {
  private chars: string[] = [];
  private times: number[] = [];
  config: BurstConfig;
  constructor(config: BurstConfig) {
    this.config = config;
  }

  reset() {
    this.chars = [];
    this.times = [];
  }

  get pending(): number {
    return this.chars.length;
  }

  private isTerminator(key: string): boolean {
    const t = this.config.terminator;
    return (key === 'Enter' && (t === 'enter' || t === 'enter_or_tab')) || (key === 'Tab' && (t === 'tab' || t === 'enter_or_tab'));
  }

  /** Gap after which a pending buffer is considered stale. */
  private get staleAfterMs(): number {
    return Math.max(100, this.config.maxInterKeyMs * 4);
  }

  feed(key: string, now: number): BurstResult {
    const last = this.times[this.times.length - 1];
    if (last !== undefined && now - last > this.staleAfterMs) this.reset();

    if (this.isTerminator(key)) {
      const result = this.evaluate();
      this.reset();
      return result;
    }

    if (key.length === 1) {
      this.chars.push(key);
      this.times.push(now);
      if (this.chars.length > MAX_BARCODE_LENGTH + 16) this.reset();
    } else if (key !== 'Shift') {
      // Navigation/function keys mean a human is at the keyboard.
      this.reset();
    }
    return { kind: 'none' };
  }

  private evaluate(): BurstResult {
    const n = this.chars.length;
    if (n < Math.max(1, this.config.minLength)) return { kind: 'none' };
    let avg = 0;
    if (n > 1) avg = (this.times[n - 1] - this.times[0]) / (n - 1);
    if (n > 1 && avg > this.config.maxInterKeyMs) return { kind: 'none' };
    // A single-character "burst" has no timing evidence: reject.
    if (n === 1) return { kind: 'none' };
    return { kind: 'scan', value: this.chars.join(''), avgIntervalMs: Math.round(avg * 10) / 10 };
  }
}

/** Map a credential string to the credential type expected by /api/scan. */
export function inferCredentialType(value: string, source: 'camera' | 'usb_gun' | 'manual' | 'hardware'): 'barcode' | 'qr' | 'rfid' | 'manual' {
  if (source === 'manual') return 'manual';
  if (/^QR-/i.test(value)) return 'qr';
  if (/^RFID-/i.test(value)) return 'rfid';
  return 'barcode';
}
