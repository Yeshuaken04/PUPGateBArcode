'use client';

import React, { useEffect, useRef, useState } from 'react';
import { ScanLine, Camera, Keyboard, Server, RotateCcw, Save, Activity } from 'lucide-react';
import DashboardLayout from '@/components/DashboardLayout';
import { useGlobalScanner, describeReason } from '@/components/GlobalScannerProvider';
import { useSession } from '@/components/providers/SessionProvider';
import { useToast } from '@/components/providers/ToastProvider';
import { Badge, Button, Card, CardHeader, Field, Toggle, inputClass } from '@/components/ui';
import { DEFAULT_SCANNER_POLICY, KeystrokeBurstDetector, SCANNER_FORMATS, type ScannerPolicy, type Terminator } from '@/lib/scanner/core';
import { formatDateTime } from '@/lib/utils';

const FORMAT_LABELS: Record<string, string> = {
  code_128: 'Code 128',
  code_39: 'Code 39',
  qr_code: 'QR Code',
  ean_13: 'EAN-13',
  ean_8: 'EAN-8',
  upc_a: 'UPC-A',
  upc_e: 'UPC-E',
  itf: 'ITF',
  codabar: 'Codabar',
  data_matrix: 'Data Matrix',
};

function NumberField({ id, label, hint, value, min, max, onChange }: { id: string; label: string; hint?: string; value: number; min: number; max: number; onChange: (n: number) => void }) {
  return (
    <Field label={label} htmlFor={id} hint={hint}>
      <input id={id} type="number" min={min} max={max} className={inputClass} value={value} onChange={(e) => onChange(Number(e.target.value))} />
    </Field>
  );
}

/** Lets the operator verify the HID timing thresholds with their own scanner. */
function ScannerTester({ minLength, maxInterKeyMs, terminator }: { minLength: number; maxInterKeyMs: number; terminator: Terminator }) {
  const [result, setResult] = useState<string>('Click the box, then scan a barcode (or type and press Enter to see the difference).');
  const detector = useRef(new KeystrokeBurstDetector({ minLength, maxInterKeyMs, terminator }));
  detector.current.config = { minLength, maxInterKeyMs, terminator };
  const times = useRef<number[]>([]);
  const chars = useRef('');

  return (
    <div
      tabIndex={0}
      role="textbox"
      aria-label="Scanner test area"
      data-scanner-ignore=""
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' || e.key === 'Tab') e.preventDefault();
        if (e.key.length === 1) {
          times.current.push(e.timeStamp);
          chars.current += e.key;
        }
        const r = detector.current.feed(e.key, e.timeStamp);
        if (e.key === 'Enter' || e.key === 'Tab') {
          const n = times.current.length;
          const avg = n > 1 ? Math.round((times.current[n - 1] - times.current[0]) / (n - 1)) : 0;
          setResult(
            r.kind === 'scan'
              ? `✔ Detected as SCANNER: "${r.value}" — avg ${r.avgIntervalMs} ms/key`
              : `✖ Treated as human typing: "${chars.current}" — ${n} chars, avg ${avg} ms/key (limit ${maxInterKeyMs} ms, min ${minLength} chars)`
          );
          times.current = [];
          chars.current = '';
        }
      }}
      className="rounded-lg border-2 border-dashed border-slate-900/15 bg-white/40 p-4 text-xs text-slate-700 outline-none focus:border-pup-500 focus:bg-white/90"
    >
      {result}
    </div>
  );
}

export default function SettingsPage() {
  const { can } = useSession();
  const toast = useToast();
  const scanner = useGlobalScanner();
  const { settings, updateSettings } = scanner;

  // System-wide policy (Super Admin)
  const [policy, setPolicy] = useState<ScannerPolicy>(DEFAULT_SCANNER_POLICY);
  const [policyMeta, setPolicyMeta] = useState<{ updatedAt: string | null; migrationApplied: boolean } | null>(null);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [health, setHealth] = useState<{ status: string; database: string; dbLatencyMs: number | null } | null>(null);

  useEffect(() => {
    fetch('/api/settings', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j) => {
        if (j?.data) {
          setPolicy(j.data.scanner);
          setPolicyMeta({ updatedAt: j.data.updatedAt, migrationApplied: j.data.migrationApplied });
        }
      })
      .catch(() => {});
    fetch('/api/health', { cache: 'no-store' })
      .then((r) => r.json())
      .then(setHealth)
      .catch(() => setHealth({ status: 'down', database: 'unreachable', dbLatencyMs: null }));
  }, []);

  const savePolicy = async () => {
    setSavingPolicy(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scanner: policy }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      toast.success('System scanner policy saved', 'Workstations without local overrides use it on next load.');
    } catch (e: any) {
      toast.error('Could not save policy', e.message);
    } finally {
      setSavingPolicy(false);
    }
  };

  const canScan = scanner.scannerAllowed;

  return (
    <DashboardLayout title="Settings" subtitle="Scanner configuration for this workstation and system-wide defaults">
      <div className="grid gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          {canScan ? (
            <Card id="scanner">
              <CardHeader
                title={<span className="inline-flex items-center gap-2"><ScanLine className="h-4 w-4" /> Global scanner — this workstation</span>}
                description="Saved in this browser. Applies on every page while you are signed in."
                actions={
                  <Button variant="secondary" size="sm" onClick={() => { scanner.resetSettingsToPolicy(); toast.info('Reset to system defaults'); }}>
                    <RotateCcw className="h-3.5 w-3.5" /> Reset to system defaults
                  </Button>
                }
              />
              <div className="divide-y divide-slate-900/[0.06] px-5">
                <Toggle id="sc-enabled" label="Enable global scanner" description="Master switch for USB and camera scanning on this workstation." checked={settings.enabled} onChange={(v) => updateSettings({ enabled: v })} />
                <Toggle id="sc-usb" label="USB / keyboard-emulating scanners" description="Detects fast keystroke bursts ending in Enter/Tab anywhere outside text fields." checked={settings.usbEnabled} disabled={!settings.enabled} onChange={(v) => updateSettings({ usbEnabled: v })} />
                <Toggle id="sc-cam" label="Camera scanning" description="Decodes barcodes from connected cameras in the background." checked={settings.cameraEnabled} disabled={!settings.enabled} onChange={(v) => updateSettings({ cameraEnabled: v })} />
                <Toggle id="sc-auto" label="Start cameras automatically" description="Starts cameras after sign-in. Never re-prompts if permission was denied." checked={settings.autoStartCameras} disabled={!settings.enabled || !settings.cameraEnabled} onChange={(v) => updateSettings({ autoStartCameras: v })} />
                <Toggle id="sc-sound" label="Audio feedback" checked={settings.soundEnabled} onChange={(v) => updateSettings({ soundEnabled: v })} />
              </div>
              <div className="grid gap-4 border-t border-slate-900/[0.06] px-5 py-4 sm:grid-cols-2">
                <div className="sm:col-span-2">
                  <Field
                    label="Scan direction"
                    htmlFor="sc-dir"
                    hint={
                      scanner.scanDirection === 'auto'
                        ? 'Auto: first scan of a barcode = entry, next scan of the same barcode = exit (min. 10 s apart).'
                        : 'Fixed: USB/manual scans always go to this gate; the entrance camera logs entries and the exit camera logs exits.'
                    }
                  >
                    <select
                      id="sc-dir"
                      className={inputClass}
                      value={scanner.scanDirection}
                      onChange={(e) => scanner.setScanDirection(e.target.value as 'auto' | 'entry' | 'exit')}
                    >
                      <option value="auto">Auto — alternate Entry ⇄ Exit per person</option>
                      <option value="entry">Entry only (GATE-01)</option>
                      <option value="exit">Exit only (GATE-02)</option>
                    </select>
                  </Field>
                </div>
                <NumberField id="sc-cd" label="Duplicate cooldown (ms)" hint="Same code at the same gate is ignored within this window." value={settings.cooldownMs} min={500} max={60000} onChange={(n) => updateSettings({ cooldownMs: n })} />
                <NumberField id="sc-min" label="Minimum barcode length" value={settings.minLength} min={1} max={64} onChange={(n) => updateSettings({ minLength: n })} />
                <NumberField id="sc-ik" label="Max avg. time between keys (ms)" hint="Scanners: 1–20 ms. Humans: 80+ ms." value={settings.maxInterKeyMs} min={5} max={200} onChange={(n) => updateSettings({ maxInterKeyMs: n })} />
                <Field label="Terminator" htmlFor="sc-term">
                  <select id="sc-term" className={inputClass} value={settings.terminator} onChange={(e) => updateSettings({ terminator: e.target.value as Terminator })}>
                    <option value="enter_or_tab">Enter or Tab</option>
                    <option value="enter">Enter only</option>
                    <option value="tab">Tab only</option>
                  </select>
                </Field>
                <Field label="Scanner prefix (stripped)" htmlFor="sc-pre" hint="Only if your scanner is programmed to add one.">
                  <input id="sc-pre" maxLength={16} className={inputClass} value={settings.prefix} onChange={(e) => updateSettings({ prefix: e.target.value })} />
                </Field>
                <Field label="Scanner suffix (stripped)" htmlFor="sc-suf">
                  <input id="sc-suf" maxLength={16} className={inputClass} value={settings.suffix} onChange={(e) => updateSettings({ suffix: e.target.value })} />
                </Field>
              </div>
              <fieldset className="border-t border-slate-900/[0.06] px-5 py-4">
                <legend className="mb-2 text-xs font-semibold text-slate-700">Camera barcode formats</legend>
                <div className="flex flex-wrap gap-2">
                  {SCANNER_FORMATS.map((f) => {
                    const on = settings.formats.includes(f);
                    return (
                      <label key={f} className={`cursor-pointer rounded-full border px-3 py-1 text-xs ${on ? 'border-pup-300 bg-pup-50/70 text-pup-900' : 'border-slate-900/10 text-slate-500'}`}>
                        <input
                          type="checkbox"
                          className="sr-only"
                          checked={on}
                          onChange={() => {
                            const next = on ? settings.formats.filter((x) => x !== f) : [...settings.formats, f];
                            if (next.length === 0) return toast.warning('At least one format is required');
                            updateSettings({ formats: next });
                          }}
                        />
                        {FORMAT_LABELS[f]}
                      </label>
                    );
                  })}
                </div>
                <p className="mt-2 text-[11px] text-slate-500">Format changes apply the next time a camera starts.</p>
              </fieldset>
              <div className="border-t border-slate-900/[0.06] px-5 py-4">
                <p className="mb-2 text-xs font-semibold text-slate-700">Test your USB scanner</p>
                <ScannerTester minLength={settings.minLength} maxInterKeyMs={settings.maxInterKeyMs} terminator={settings.terminator} />
              </div>
            </Card>
          ) : (
            <Card className="p-5 text-sm text-slate-600">Your role does not operate the gate scanner, so there are no scanner settings for this workstation.</Card>
          )}

          {can('manageSystemSettings') && (
            <Card>
              <CardHeader
                title={<span className="inline-flex items-center gap-2"><Server className="h-4 w-4" /> System-wide scanner policy</span>}
                description={policyMeta?.updatedAt ? `Last changed ${formatDateTime(policyMeta.updatedAt)}` : 'Defaults for workstations without local overrides'}
                actions={
                  <Button size="sm" onClick={savePolicy} loading={savingPolicy} disabled={policyMeta?.migrationApplied === false}>
                    <Save className="h-3.5 w-3.5" /> Save policy
                  </Button>
                }
              />
              {policyMeta?.migrationApplied === false && (
                <p className="mx-5 mt-4 rounded-lg bg-amber-50/70 p-3 text-xs text-amber-900">Apply the 20261208 migration to enable system settings.</p>
              )}
              <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
                <NumberField id="po-cd" label="Duplicate cooldown (ms)" value={policy.cooldownMs} min={500} max={60000} onChange={(n) => setPolicy({ ...policy, cooldownMs: n })} />
                <NumberField id="po-min" label="Minimum barcode length" value={policy.minLength} min={1} max={64} onChange={(n) => setPolicy({ ...policy, minLength: n })} />
                <NumberField id="po-ik" label="Max avg. time between keys (ms)" value={policy.maxInterKeyMs} min={5} max={200} onChange={(n) => setPolicy({ ...policy, maxInterKeyMs: n })} />
                <Field label="Terminator" htmlFor="po-term">
                  <select id="po-term" className={inputClass} value={policy.terminator} onChange={(e) => setPolicy({ ...policy, terminator: e.target.value as Terminator })}>
                    <option value="enter_or_tab">Enter or Tab</option>
                    <option value="enter">Enter only</option>
                    <option value="tab">Tab only</option>
                  </select>
                </Field>
              </div>
            </Card>
          )}
        </div>

        <div className="space-y-5">
          {canScan && (
            <Card>
              <CardHeader title={<span className="inline-flex items-center gap-2"><Activity className="h-4 w-4" /> Scanner status</span>} />
              <dl className="divide-y divide-slate-900/[0.06] px-5 text-sm">
                <div className="flex justify-between py-2.5"><dt className="text-slate-600">Global scanner</dt><dd><Badge tone={scanner.scannerActive ? 'green' : 'slate'}>{scanner.scannerActive ? 'Active' : 'Off'}</Badge></dd></div>
                <div className="flex justify-between py-2.5"><dt className="flex items-center gap-1.5 text-slate-600"><Keyboard className="h-3.5 w-3.5" /> USB scanner</dt><dd><Badge tone={scanner.usbStatus === 'listening' ? 'green' : 'slate'}>{scanner.usbStatus === 'listening' ? 'Listening' : 'Disabled'}</Badge></dd></div>
                <div className="flex justify-between py-2.5"><dt className="text-slate-600">Last USB burst</dt><dd className="text-xs text-slate-700">{scanner.lastUsbBurstAt ? formatDateTime(new Date(scanner.lastUsbBurstAt).toISOString()) : '—'}</dd></div>
                <div className="flex justify-between py-2.5"><dt className="flex items-center gap-1.5 text-slate-600"><Camera className="h-3.5 w-3.5" /> Cameras</dt><dd className="text-xs text-slate-700">{(scanner.entranceActive ? 1 : 0) + (scanner.exitActive ? 1 : 0)} active · {scanner.videoDevices.length} found</dd></div>
                <div className="flex justify-between py-2.5"><dt className="text-slate-600">Camera permission</dt><dd><Badge tone={scanner.cameraPermission === 'granted' ? 'green' : scanner.cameraPermission === 'denied' ? 'red' : 'slate'}>{scanner.cameraPermission}</Badge></dd></div>
                <div className="flex justify-between py-2.5"><dt className="text-slate-600">USB target gate</dt><dd className="text-xs">{scanner.hidDirection === 'exit' ? 'Exit · GATE-02' : 'Entry · GATE-01'}</dd></div>
                <div className="py-2.5">
                  <dt className="text-slate-600">Last scanned barcode</dt>
                  <dd className="mt-1 text-xs">
                    {scanner.lastScan ? (
                      <>
                        <span className="font-mono font-semibold text-slate-900">{scanner.lastScan.value}</span>
                        <span className="ml-2"><Badge tone={scanner.lastScan.outcome === 'allowed' ? 'green' : scanner.lastScan.outcome === 'duplicate' ? 'amber' : scanner.lastScan.outcome === 'pending' ? 'slate' : 'red'}>{scanner.lastScan.outcome}</Badge></span>
                        <div className="mt-0.5 text-slate-500">{formatDateTime(new Date(scanner.lastScan.at).toISOString())} · {scanner.lastScan.source}</div>
                      </>
                    ) : (
                      <span className="text-slate-500">No scans this session</span>
                    )}
                  </dd>
                </div>
              </dl>
            </Card>
          )}

          {canScan && scanner.history.length > 0 && (
            <Card>
              <CardHeader title="Recent scans (this session)" />
              <ul className="max-h-80 divide-y divide-slate-900/[0.06] overflow-y-auto">
                {scanner.history.map((h, i) => (
                  <li key={`${h.scannedAt}-${i}`} className="px-5 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono">{h.credential || h.response.student?.studentNumber || '—'}</span>
                      <Badge tone={h.response.allowed ? 'green' : h.clientStatus === 'duplicate' || h.response.result === 'duplicate' ? 'amber' : 'red'}>
                        {h.response.allowed ? 'allowed' : h.clientStatus || h.response.result}
                      </Badge>
                    </div>
                    <div className="text-slate-500">
                      {h.gateCode} · {h.source}{h.latencyMs !== undefined ? ` · ${h.latencyMs} ms` : ''}
                      {!h.response.allowed && ` · ${describeReason(h.response.reason)}`}
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card>
            <CardHeader title="Service status" />
            <dl className="divide-y divide-slate-900/[0.06] px-5 text-sm">
              <div className="flex justify-between py-2.5"><dt className="text-slate-600">API</dt><dd><Badge tone={health ? (health.status === 'ok' ? 'green' : 'red') : 'slate'}>{health?.status ?? 'checking…'}</Badge></dd></div>
              <div className="flex justify-between py-2.5"><dt className="text-slate-600">Database</dt><dd className="text-xs">{health?.database ?? '…'}{health?.dbLatencyMs != null ? ` · ${health.dbLatencyMs} ms` : ''}</dd></div>
            </dl>
          </Card>
        </div>
      </div>
    </DashboardLayout>
  );
}
