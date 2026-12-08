'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import type { IScannerControls } from '@zxing/browser';
import { CheckCircle2, XCircle, Car, Zap, Camera, X, ArrowUpRight, Copy } from 'lucide-react';
import type { ScanApiResponse } from '@/types/database';
import { createClient } from '@/lib/supabase/client';
import { useSession } from '@/components/providers/SessionProvider';
import {
  DedupeCache,
  DEFAULT_SCANNER_SETTINGS,
  KeystrokeBurstDetector,
  inferCredentialType,
  normalizeScan,
  sanitizeSettings,
  validateBarcode,
  type ScannerFormat,
  type ScannerSettings,
} from '@/lib/scanner/core';

export type ScanSource = 'camera' | 'usb_gun' | 'manual' | 'hardware';
export type ScanDirection = 'entry' | 'exit' | 'auto';

export interface GateScanEvent {
  response: ScanApiResponse;
  gateCode: string;
  direction: 'entry' | 'exit';
  source: ScanSource;
  hardwareRelayMsg: string;
  scannedAt: number;
  credential?: string;
  latencyMs?: number;
  /** client-side outcome when the scan never reached the server */
  clientStatus?: 'duplicate' | 'invalid' | 'error';
}

export interface LastScanInfo {
  value: string;
  at: number;
  source: ScanSource;
  outcome: 'allowed' | 'denied' | 'duplicate' | 'invalid' | 'error' | 'pending';
}

interface GlobalScannerContextValue {
  // Settings
  settings: ScannerSettings;
  updateSettings: (patch: Partial<ScannerSettings>) => void;
  resetSettingsToPolicy: () => void;
  scannerAllowed: boolean;
  scannerActive: boolean;

  // Status
  usbStatus: 'listening' | 'disabled';
  lastUsbBurstAt: number | null;
  lastScan: LastScanInfo | null;
  history: GateScanEvent[];
  queueLength: number;
  cameraPermission: PermissionState | 'unsupported' | 'unknown';

  // Device enumeration & selections
  videoDevices: MediaDeviceInfo[];
  entranceDeviceId: string;
  exitDeviceId: string;
  setEntranceDeviceId: (id: string) => void;
  setExitDeviceId: (id: string) => void;
  refreshDeviceList: () => Promise<void>;

  // Camera state & streams (persist across routes)
  entranceActive: boolean;
  exitActive: boolean;
  entranceStream: MediaStream | null;
  exitStream: MediaStream | null;
  entranceError: string | null;
  exitError: string | null;
  setEntranceError: React.Dispatch<React.SetStateAction<string | null>>;
  setExitError: React.Dispatch<React.SetStateAction<string | null>>;
  entranceLastToken: string;
  exitLastToken: string;

  // Camera controls
  autoStartEnabled: boolean;
  setAutoStartEnabled: (val: boolean) => void;
  startEntranceCamera: (overrideDeviceId?: string) => Promise<void>;
  stopEntranceCamera: (userInitiated?: boolean) => void;
  handleSwitchEntranceCamera: (newDeviceId: string) => Promise<void>;
  startExitCamera: (overrideDeviceId?: string) => Promise<void>;
  stopExitCamera: (userInitiated?: boolean) => void;
  handleSwitchExitCamera: (newDeviceId: string) => Promise<void>;
  startBothCameras: () => Promise<void>;
  stopBothCameras: () => void;
  isCameraInUseByOtherGate: (gate: 'entrance' | 'exit', deviceIdToUse?: string) => { inConflict: boolean; conflictingGate: string };

  // Scanning & HID gun configuration
  hidDirection: 'entry' | 'exit';
  setHidDirection: (dir: 'entry' | 'exit') => void;
  /** Effective direction for USB/manual scans: 'auto' or the fixed gate */
  scanDirection: ScanDirection;
  setScanDirection: (dir: ScanDirection) => void;
  busy: boolean;
  lastEvent: GateScanEvent | null;
  triggerScan: (
    scanToken: string,
    credentialType?: string,
    targetGateCode?: string,
    targetDirection?: ScanDirection,
    source?: ScanSource
  ) => Promise<ScanApiResponse | null>;
  dismissPopup: () => void;
}

const GlobalScannerContext = createContext<GlobalScannerContextValue | null>(null);

export function useGlobalScanner() {
  const ctx = useContext(GlobalScannerContext);
  if (!ctx) throw new Error('useGlobalScanner must be used within GlobalScannerProvider');
  return ctx;
}

const SETTINGS_KEY = 'pup_scanner_settings_v2';
const GATE_FOR: Record<'entry' | 'exit', string> = { entry: 'GATE-01', exit: 'GATE-02' };

const REASON_TEXT: Record<string, string> = {
  CREDENTIAL_NOT_FOUND: 'Credential not registered in the directory.',
  DUPLICATE_SCAN_COOLDOWN: 'Already scanned moments ago (cooldown).',
  INVALID_OR_INACTIVE_GATE: 'Gate is not configured or inactive.',
  STUDENT_INACTIVE: 'Person is marked inactive.',
  STUDENT_SUSPENDED: 'Person is suspended.',
  STUDENT_GRADUATED: 'Person has graduated; pass no longer valid.',
  VEHICLE_PASS_EXPIRED: 'Vehicle pass has expired.',
  AUTO_TOGGLE_TOO_SOON: 'Scanned again too soon — wait a few seconds before scanning to exit/enter.',
  DATABASE_ERROR: 'Database error — barrier kept closed.',
  'Authentication required': 'Session expired — please sign in again.',
};

export function describeReason(reason?: string | null): string {
  if (!reason) return 'Not authorized.';
  return REASON_TEXT[reason] || reason;
}

/** Shared AudioContext (previously a new one was created per beep and never closed). */
let audioCtx: AudioContext | null = null;
function beep(kind: 'ok' | 'deny' | 'dup') {
  try {
    if (typeof window === 'undefined') return;
    audioCtx = audioCtx || new (window.AudioContext || (window as any).webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const t = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    if (kind === 'ok') {
      osc.frequency.setValueAtTime(880, t);
      osc.frequency.setValueAtTime(1174.66, t + 0.1);
    } else {
      osc.frequency.setValueAtTime(kind === 'dup' ? 440 : 220, t);
    }
    const dur = kind === 'ok' ? 0.3 : kind === 'dup' ? 0.15 : 0.4;
    gain.gain.setValueAtTime(kind === 'dup' ? 0.15 : 0.3, t);
    gain.gain.exponentialRampToValueAtTime(0.01, t + dur);
    osc.start(t);
    osc.stop(t + dur);
  } catch {
    // Audio is unavailable until the first user gesture; scanning still works.
  }
}

function isEditable(el: EventTarget | null): boolean {
  const target = el as HTMLElement | null;
  if (!target) return false;
  if (typeof target.closest === 'function' && target.closest('[data-scanner-ignore]')) return true;
  const tag = target.tagName?.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target.isContentEditable);
}

async function buildZxingHints(formats: ScannerFormat[]) {
  const { BarcodeFormat, DecodeHintType } = await import('@zxing/library');
  const map: Record<ScannerFormat, number> = {
    code_128: BarcodeFormat.CODE_128,
    code_39: BarcodeFormat.CODE_39,
    qr_code: BarcodeFormat.QR_CODE,
    ean_13: BarcodeFormat.EAN_13,
    ean_8: BarcodeFormat.EAN_8,
    upc_a: BarcodeFormat.UPC_A,
    upc_e: BarcodeFormat.UPC_E,
    itf: BarcodeFormat.ITF,
    codabar: BarcodeFormat.CODABAR,
    data_matrix: BarcodeFormat.DATA_MATRIX,
  };
  const hints = new Map();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, formats.map((f) => map[f]));
  hints.set(DecodeHintType.TRY_HARDER, true);
  return hints;
}

interface ScanJob {
  value: string;
  credentialType: string;
  gateCode: string;
  direction: ScanDirection;
  source: ScanSource;
  resolve: (r: ScanApiResponse | null) => void;
}

export function GlobalScannerProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isLoginPage = pathname?.startsWith('/login') ?? false;
  const { user, can } = useSession();
  const scannerAllowed = Boolean(user) && can('operateScanner');

  // ---------------- Settings ----------------
  const [settings, setSettings] = useState<ScannerSettings>(DEFAULT_SCANNER_SETTINGS);
  const [policy, setPolicy] = useState<ScannerSettings>(DEFAULT_SCANNER_SETTINGS);
  const hasLocalSettingsRef = useRef(false);
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [hidDirection, setHidDirectionState] = useState<'entry' | 'exit'>('entry');
  const [entranceDeviceId, setEntranceDeviceIdState] = useState('');
  const [exitDeviceId, setExitDeviceIdState] = useState('');

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        hasLocalSettingsRef.current = true;
        setSettings(sanitizeSettings(JSON.parse(raw)));
      } else if (window.localStorage.getItem('pup_auto_scanner_cameras') === 'false') {
        // migrate legacy preference
        setSettings((s) => ({ ...s, autoStartCameras: false }));
      }
      setEntranceDeviceIdState(window.localStorage.getItem('pup_entrance_camera_id') || '');
      setExitDeviceIdState(window.localStorage.getItem('pup_exit_camera_id') || '');
      if (window.localStorage.getItem('pup_hid_direction') === 'exit') setHidDirectionState('exit');
    } catch {
      // corrupted storage: keep defaults
    }
    setPrefsLoaded(true);
  }, []);

  // System-wide policy from the server (Super Admin managed)
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    fetch('/api/settings', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled || !json?.data?.scanner) return;
        const merged = sanitizeSettings(json.data.scanner, DEFAULT_SCANNER_SETTINGS);
        setPolicy(merged);
        if (!hasLocalSettingsRef.current) {
          setSettings((s) => ({ ...s, ...json.data.scanner }));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user]);

  const updateSettings = useCallback((patch: Partial<ScannerSettings>) => {
    setSettings((prev) => {
      const next = sanitizeSettings({ ...prev, ...patch }, prev);
      hasLocalSettingsRef.current = true;
      try {
        window.localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const resetSettingsToPolicy = useCallback(() => {
    hasLocalSettingsRef.current = false;
    try {
      window.localStorage.removeItem(SETTINGS_KEY);
    } catch {}
    setSettings(policy);
  }, [policy]);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const setHidDirection = useCallback((dir: 'entry' | 'exit') => {
    setHidDirectionState(dir);
    try {
      window.localStorage.setItem('pup_hid_direction', dir);
    } catch {}
  }, []);
  const setEntranceDeviceId = useCallback((id: string) => {
    setEntranceDeviceIdState(id);
    if (id) try { window.localStorage.setItem('pup_entrance_camera_id', id); } catch {}
  }, []);
  const setExitDeviceId = useCallback((id: string) => {
    setExitDeviceIdState(id);
    if (id) try { window.localStorage.setItem('pup_exit_camera_id', id); } catch {}
  }, []);

  const scannerActive = scannerAllowed && settings.enabled && !isLoginPage;

  // ---------------- Feedback ----------------
  const [lastEvent, setLastEvent] = useState<GateScanEvent | null>(null);
  const [popupVisible, setPopupVisible] = useState(false);
  const [history, setHistory] = useState<GateScanEvent[]>([]);
  const [lastScan, setLastScan] = useState<LastScanInfo | null>(null);
  const popupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [entranceLastToken, setEntranceLastToken] = useState('');
  const [exitLastToken, setExitLastToken] = useState('');
  const lastSeenEventIdsRef = useRef<Set<string>>(new Set());

  const publish = useCallback((evt: GateScanEvent) => {
    setLastEvent(evt);
    setHistory((h) => [evt, ...h].slice(0, 25));
    setPopupVisible(true);
    if (popupTimerRef.current) clearTimeout(popupTimerRef.current);
    popupTimerRef.current = setTimeout(() => setPopupVisible(false), evt.response.allowed ? 4500 : 6500);
    if (settingsRef.current.soundEnabled) {
      beep(evt.response.allowed ? 'ok' : evt.clientStatus === 'duplicate' ? 'dup' : 'deny');
    }
  }, []);

  const dismissPopup = useCallback(() => setPopupVisible(false), []);

  // ---------------- Scan queue (sequential; never drops a scan) ----------------
  const queueRef = useRef<ScanJob[]>([]);
  const processingRef = useRef(false);
  const [queueLength, setQueueLength] = useState(0);
  const [busy, setBusy] = useState(false);
  const dedupeRef = useRef(new DedupeCache(DEFAULT_SCANNER_SETTINGS.cooldownMs));
  dedupeRef.current.cooldownMs = settings.cooldownMs;

  const runJob = useCallback(
    async (job: ScanJob): Promise<ScanApiResponse | null> => {
      const t0 = performance.now();
      setLastScan({ value: job.value, at: Date.now(), source: job.source, outcome: 'pending' });
      let data: ScanApiResponse;
      try {
        const res = await fetch('/api/scan', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({
            credential: job.value,
            type: job.credentialType,
            gateCode: job.gateCode,
            direction: job.direction,
          }),
        });
        data = await res.json().catch(() => ({
          allowed: false,
          action: 'KEEP_CLOSED',
          result: 'denied',
          reason: `HTTP ${res.status}`,
          deviceEventId: '',
          timestamp: new Date().toISOString(),
        }));
      } catch (err: any) {
        data = {
          allowed: false,
          action: 'KEEP_CLOSED',
          result: 'denied',
          reason: navigator.onLine ? err?.message || 'Network error' : 'Offline — check network connection',
          deviceEventId: '',
          timestamp: new Date().toISOString(),
        };
      }
      const latencyMs = Math.round(performance.now() - t0);

      // In auto mode the server decides the direction; use what it actually processed.
      const serverDir = (data as any)?.gate?.direction;
      const dir: 'entry' | 'exit' =
        job.direction !== 'auto' ? job.direction : serverDir === 'exit' ? 'exit' : 'entry';
      const gateCode = job.direction !== 'auto' ? job.gateCode : (data as any)?.gate?.code || GATE_FOR[dir];

      if (dir === 'entry') setEntranceLastToken(job.value);
      else setExitLastToken(job.value);
      if (data.deviceEventId) lastSeenEventIdsRef.current.add(data.deviceEventId);

      let hardwareRelayMsg = '';
      if (data.allowed) {
        const relayIdx = dir === 'exit' ? 1 : 0;
        const lockName = relayIdx === 1 ? 'Out Lock B' : 'In Lock A';
        let bridgeOk = false;
        try {
          const bridgeUrl = window.localStorage.getItem('pup_bridge_url') || 'http://127.0.0.1:8085';
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 700);
          const bRes = await fetch(`${bridgeUrl.replace(/\/+$/, '')}/command`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              commandType: 'open',
              relayIndex: relayIdx,
              gateCode: gateCode,
              durationSec: 1,
              card: data.student?.studentNumber || job.value,
              name: data.student?.fullName || 'Authorized',
              note: dir === 'entry' ? 'Entry Authorized' : 'Exit Authorized',
              voice: dir === 'entry' ? 'Welcome to PUP Bataan' : 'Thank you',
            }),
            signal: ac.signal,
          });
          clearTimeout(timer);
          bridgeOk = bRes.ok;
        } catch {
          // No LAN bridge on this workstation — the cloud command queue actuates the barrier.
        }
        hardwareRelayMsg = bridgeOk ? `${lockName} pulsed (LAN bridge + cloud queue)` : `${lockName} queued for cloud controller`;
      }

      setLastScan({
        value: job.value,
        at: Date.now(),
        source: job.source,
        outcome: data.allowed ? 'allowed' : data.result === 'duplicate' ? 'duplicate' : 'denied',
      });
      publish({
        response: data,
        gateCode: gateCode,
        direction: dir,
        source: job.source,
        hardwareRelayMsg,
        scannedAt: Date.now(),
        credential: job.value,
        latencyMs,
      });
      return data;
    },
    [publish]
  );

  const pump = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;
    setBusy(true);
    try {
      while (queueRef.current.length > 0) {
        const job = queueRef.current.shift()!;
        setQueueLength(queueRef.current.length);
        const r = await runJob(job);
        job.resolve(r);
      }
    } finally {
      processingRef.current = false;
      setBusy(false);
      setQueueLength(0);
    }
  }, [runJob]);

  const triggerScan = useCallback(
    (
      scanToken: string,
      credentialType?: string,
      targetGateCode?: string,
      requestedDirection: ScanDirection = 'entry',
      source: ScanSource = 'manual'
    ): Promise<ScanApiResponse | null> => {
      const s = settingsRef.current;
      const targetDirection = requestedDirection;
      const displayDir: 'entry' | 'exit' = targetDirection === 'exit' ? 'exit' : 'entry';
      const gateCode = targetDirection === 'auto' ? 'AUTO' : targetGateCode || GATE_FOR[targetDirection];
      const value = normalizeScan(scanToken, source === 'manual' ? '' : s.prefix, source === 'manual' ? '' : s.suffix);
      const now = Date.now();

      const reject = (status: 'invalid' | 'duplicate', reason: string) => {
        setLastScan({ value: value || scanToken, at: now, source, outcome: status });
        publish({
          response: {
            allowed: false,
            action: 'KEEP_CLOSED',
            result: status === 'duplicate' ? 'duplicate' : 'denied',
            reason,
            deviceEventId: '',
            timestamp: new Date(now).toISOString(),
          },
          gateCode: targetDirection === 'auto' ? 'Auto' : gateCode,
          direction: displayDir,
          source,
          hardwareRelayMsg: '',
          scannedAt: now,
          credential: value || scanToken,
          clientStatus: status,
        });
        return Promise.resolve(null);
      };

      const check = validateBarcode(value, source === 'manual' ? 1 : s.minLength);
      if (!check.ok) return reject('invalid', `Rejected scan: ${check.reason}`);

      // Manual entry is intentional and is not subject to the client cooldown
      // (the server still enforces its own 3.5 s duplicate window).
      if (source !== 'manual' && dedupeRef.current.isDuplicate(`${gateCode}|${value.toUpperCase()}`, now)) {
        return reject('duplicate', `Duplicate ignored (same code within ${Math.round(s.cooldownMs / 100) / 10}s)`);
      }

      return new Promise((resolve) => {
        queueRef.current.push({
          value,
          credentialType: credentialType || inferCredentialType(value, source),
          gateCode: targetDirection === 'auto' ? GATE_FOR.entry : gateCode,
          direction: targetDirection,
          source,
          resolve,
        });
        setQueueLength(queueRef.current.length);
        void pump();
      });
    },
    [publish, pump]
  );

  // ---------------- USB / HID keyboard scanner ----------------
  const scanDirection: ScanDirection = settings.directionMode === 'auto' ? 'auto' : hidDirection;
  const scanDirectionRef = useRef<ScanDirection>(scanDirection);
  scanDirectionRef.current = scanDirection;
  const setScanDirection = useCallback(
    (d: ScanDirection) => {
      if (d === 'auto') {
        updateSettings({ directionMode: 'auto' });
      } else {
        updateSettings({ directionMode: 'fixed' });
        setHidDirection(d);
      }
    },
    [setHidDirection, updateSettings]
  );

  const [lastUsbBurstAt, setLastUsbBurstAt] = useState<number | null>(null);
  const usbListening = scannerActive && settings.usbEnabled;

  useEffect(() => {
    if (!usbListening) return;
    const detector = new KeystrokeBurstDetector({
      minLength: settings.minLength,
      maxInterKeyMs: settings.maxInterKeyMs,
      terminator: settings.terminator,
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) {
        detector.reset();
        return;
      }
      // Typing in form fields is left alone so scanners never corrupt forms.
      if (isEditable(e.target)) {
        detector.reset();
        return;
      }
      const result = detector.feed(e.key, e.timeStamp || performance.now());
      if (result.kind === 'scan') {
        e.preventDefault(); // stop Enter from clicking a focused button / Tab moving focus
        setLastUsbBurstAt(Date.now());
        const dir = scanDirectionRef.current;
        void triggerScan(result.value, undefined, dir === 'auto' ? undefined : GATE_FOR[dir], dir, 'usb_gun');
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [usbListening, settings.minLength, settings.maxInterKeyMs, settings.terminator, triggerScan]);

  // ---------------- Cameras ----------------
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [devicesLoaded, setDevicesLoaded] = useState(false);
  const [cameraPermission, setCameraPermission] = useState<PermissionState | 'unsupported' | 'unknown'>('unknown');
  const [entranceActive, setEntranceActive] = useState(false);
  const [exitActive, setExitActive] = useState(false);
  const [entranceStream, setEntranceStream] = useState<MediaStream | null>(null);
  const [exitStream, setExitStream] = useState<MediaStream | null>(null);
  const [entranceError, setEntranceError] = useState<string | null>(null);
  const [exitError, setExitError] = useState<string | null>(null);

  const hiddenEntranceVideoRef = useRef<HTMLVideoElement | null>(null);
  const hiddenExitVideoRef = useRef<HTMLVideoElement | null>(null);
  type CamRefs = {
    controls: IScannerControls | null;
    nativeTimer: ReturnType<typeof setInterval> | null;
    stream: MediaStream | null;
    lastValue: string;
    lastTime: number;
  };
  const camRefs = useRef<Record<'entry' | 'exit', CamRefs>>({
    entry: { controls: null, nativeTimer: null, stream: null, lastValue: '', lastTime: 0 },
    exit: { controls: null, nativeTimer: null, stream: null, lastValue: '', lastTime: 0 },
  });
  const autoAttemptedRef = useRef(false);

  // Permission state without prompting (Chromium/Firefox support 'camera')
  useEffect(() => {
    if (!scannerActive) return;
    let status: PermissionStatus | null = null;
    const nav: any = navigator;
    if (!nav.permissions?.query) {
      setCameraPermission('unsupported');
      return;
    }
    nav.permissions
      .query({ name: 'camera' })
      .then((s: PermissionStatus) => {
        status = s;
        setCameraPermission(s.state);
        s.onchange = () => setCameraPermission(s.state);
      })
      .catch(() => setCameraPermission('unsupported'));
    return () => {
      if (status) status.onchange = null;
    };
  }, [scannerActive]);

  const refreshDeviceList = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === 'videoinput');
      setVideoDevices(inputs);
      if (inputs.length > 0) {
        setEntranceDeviceIdState((prev) => (prev && inputs.some((d) => d.deviceId === prev) ? prev : inputs[0].deviceId));
        setExitDeviceIdState((prev) => {
          if (prev && inputs.some((d) => d.deviceId === prev)) return prev;
          return inputs.length > 1 ? inputs[1].deviceId : inputs[0].deviceId;
        });
      }
    } catch {
      // enumeration may fail before permission is granted
    } finally {
      setDevicesLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!scannerActive || !settings.cameraEnabled) return;
    refreshDeviceList();
    const md = navigator.mediaDevices;
    if (md?.addEventListener) {
      md.addEventListener('devicechange', refreshDeviceList);
      return () => md.removeEventListener('devicechange', refreshDeviceList);
    }
  }, [scannerActive, settings.cameraEnabled, refreshDeviceList]);

  const stopCamera = useCallback((dir: 'entry' | 'exit') => {
    const r = camRefs.current[dir];
    if (r.nativeTimer) clearInterval(r.nativeTimer);
    r.nativeTimer = null;
    try {
      r.controls?.stop();
    } catch {}
    r.controls = null;
    try {
      r.stream?.getTracks().forEach((t) => {
        t.onended = null;
        t.stop();
      });
    } catch {}
    r.stream = null;
    const vid = dir === 'entry' ? hiddenEntranceVideoRef.current : hiddenExitVideoRef.current;
    if (vid) vid.srcObject = null;
    if (dir === 'entry') {
      setEntranceStream(null);
      setEntranceActive(false);
      setExitError((p) => (p && p.includes('Entrance Gate') ? null : p));
    } else {
      setExitStream(null);
      setExitActive(false);
      setEntranceError((p) => (p && p.includes('Exit Gate') ? null : p));
    }
  }, []);

  const stopEntranceCamera = useCallback(
    (userInitiated = false) => {
      if (userInitiated) updateSettings({ autoStartCameras: false });
      stopCamera('entry');
    },
    [stopCamera, updateSettings]
  );
  const stopExitCamera = useCallback(
    (userInitiated = false) => {
      if (userInitiated) updateSettings({ autoStartCameras: false });
      stopCamera('exit');
    },
    [stopCamera, updateSettings]
  );

  const isCameraInUseByOtherGate = useCallback(
    (gate: 'entrance' | 'exit', deviceIdToUse?: string) => {
      const defEnt = videoDevices[0]?.deviceId || '';
      const defExit = (videoDevices.length > 1 ? videoDevices[1]?.deviceId : videoDevices[0]?.deviceId) || '';
      const effEnt = entranceDeviceId || defEnt;
      const effExit = exitDeviceId || defExit;
      if (gate === 'exit') {
        if (!entranceActive) return { inConflict: false, conflictingGate: '' };
        if (videoDevices.length <= 1 || (deviceIdToUse || effExit) === effEnt)
          return { inConflict: true, conflictingGate: 'Entrance Gate (GATE-01)' };
      } else {
        if (!exitActive) return { inConflict: false, conflictingGate: '' };
        if (videoDevices.length <= 1 || (deviceIdToUse || effEnt) === effExit)
          return { inConflict: true, conflictingGate: 'Exit Gate (GATE-02)' };
      }
      return { inConflict: false, conflictingGate: '' };
    },
    [videoDevices, entranceDeviceId, exitDeviceId, entranceActive, exitActive]
  );

  const describeCameraError = (err: any): string => {
    switch (err?.name) {
      case 'NotAllowedError':
      case 'SecurityError':
        return 'Camera permission denied. Allow camera access in the browser site settings, then press Start.';
      case 'NotFoundError':
      case 'OverconstrainedError':
        return 'Selected camera not found. It may be unplugged — choose another device.';
      case 'NotReadableError':
        return 'Camera is in use by another application or tab.';
      default:
        return err?.message || 'Could not start camera.';
    }
  };

  const startCamera = useCallback(
    async (dir: 'entry' | 'exit', overrideDeviceId?: string) => {
      const setErr = dir === 'entry' ? setEntranceError : setExitError;
      const setActive = dir === 'entry' ? setEntranceActive : setExitActive;
      const setStream = dir === 'entry' ? setEntranceStream : setExitStream;
      const videoEl = dir === 'entry' ? hiddenEntranceVideoRef.current : hiddenExitVideoRef.current;
      const chosen = overrideDeviceId || (dir === 'entry' ? entranceDeviceId : exitDeviceId);
      setErr(null);

      if (!navigator.mediaDevices?.getUserMedia) {
        setErr('Camera API unavailable. Use HTTPS (or localhost) in a modern browser.');
        return;
      }
      const conflict = isCameraInUseByOtherGate(dir === 'entry' ? 'entrance' : 'exit', chosen);
      if (conflict.inConflict) {
        setErr(`Camera conflict: this camera is already active on the ${conflict.conflictingGate}. Choose a different camera.`);
        setActive(false);
        return;
      }
      if (!videoEl) return;
      stopCamera(dir);

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: chosen
            ? { deviceId: { exact: chosen }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { facingMode: { ideal: dir === 'entry' ? 'environment' : 'user' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        const r = camRefs.current[dir];
        r.stream = stream;
        setStream(stream);

        // Device unplugged / revoked
        stream.getVideoTracks().forEach((track) => {
          track.onended = () => {
            stopCamera(dir);
            setErr('Camera disconnected. Reconnect it and press Start, or pick another device.');
          };
        });

        videoEl.srcObject = stream;
        await videoEl.play().catch(() => {});

        const gateCode = GATE_FOR[dir];
        const onDetected = (raw: string) => {
          const token = raw.trim();
          if (!token) return;
          const now = Date.now();
          // Per-camera debounce of identical frames; the shared cooldown applies in triggerScan.
          if (token === r.lastValue && now - r.lastTime < 1200) return;
          r.lastValue = token;
          r.lastTime = now;
          if (settingsRef.current.directionMode === 'auto') {
            void triggerScan(token, undefined, undefined, 'auto', 'camera');
          } else {
            void triggerScan(token, undefined, gateCode, dir, 'camera');
          }
        };

        const formats = settingsRef.current.formats;
        if ('BarcodeDetector' in window) {
          try {
            const supported: string[] = await (window as any).BarcodeDetector.getSupportedFormats();
            const usable = formats.filter((f) => supported.includes(f));
            if (usable.length > 0) {
              const detector = new (window as any).BarcodeDetector({ formats: usable });
              let detecting = false;
              r.nativeTimer = setInterval(async () => {
                if (detecting || document.hidden || videoEl.readyState < videoEl.HAVE_ENOUGH_DATA) return;
                detecting = true;
                try {
                  const codes = await detector.detect(videoEl);
                  if (codes?.[0]?.rawValue) onDetected(codes[0].rawValue);
                } catch {
                } finally {
                  detecting = false;
                }
              }, 200);
            }
          } catch {}
        }

        // ZXing as the universal decoder (loaded on demand)
        const { BrowserMultiFormatReader } = await import('@zxing/browser');
        const reader = new BrowserMultiFormatReader(await buildZxingHints(formats), { delayBetweenScanAttempts: 150 });
        r.controls = await reader.decodeFromStream(stream, videoEl, (res) => {
          const txt = res?.getText();
          if (txt) onDetected(txt);
        });

        setActive(true);
        setCameraPermission((p) => (p === 'unsupported' ? p : 'granted'));
        refreshDeviceList();
      } catch (err: any) {
        stopCamera(dir);
        if (err?.name === 'NotAllowedError') setCameraPermission('denied');
        setErr(describeCameraError(err));
      }
    },
    [entranceDeviceId, exitDeviceId, isCameraInUseByOtherGate, refreshDeviceList, stopCamera, triggerScan]
  );

  const startEntranceCamera = useCallback((id?: string) => startCamera('entry', id), [startCamera]);
  const startExitCamera = useCallback((id?: string) => startCamera('exit', id), [startCamera]);

  const handleSwitch = useCallback(
    async (dir: 'entry' | 'exit', newId: string) => {
      (dir === 'entry' ? setEntranceDeviceId : setExitDeviceId)(newId);
      const conflict = isCameraInUseByOtherGate(dir === 'entry' ? 'entrance' : 'exit', newId);
      const setErr = dir === 'entry' ? setEntranceError : setExitError;
      if (conflict.inConflict) {
        setErr(`Camera conflict: that camera is in use by ${conflict.conflictingGate}. Select a different camera.`);
        stopCamera(dir);
        return;
      }
      setErr(null);
      if ((dir === 'entry' ? entranceActive : exitActive)) {
        stopCamera(dir);
        setTimeout(() => startCamera(dir, newId), 250);
      }
    },
    [entranceActive, exitActive, isCameraInUseByOtherGate, setEntranceDeviceId, setExitDeviceId, startCamera, stopCamera]
  );
  const handleSwitchEntranceCamera = useCallback((id: string) => handleSwitch('entry', id), [handleSwitch]);
  const handleSwitchExitCamera = useCallback((id: string) => handleSwitch('exit', id), [handleSwitch]);

  const startBothCameras = useCallback(async () => {
    updateSettings({ autoStartCameras: true, cameraEnabled: true });
    setEntranceError(null);
    setExitError(null);
    const defEnt = entranceDeviceId || videoDevices[0]?.deviceId || '';
    const defExit = exitDeviceId || (videoDevices.length > 1 ? videoDevices[1]?.deviceId : videoDevices[0]?.deviceId) || '';
    await startCamera('entry', defEnt);
    if (videoDevices.length <= 1 || defEnt === defExit) {
      setExitError('Only one camera available: it is assigned to the Entrance gate. Connect a second camera for the Exit gate.');
      return;
    }
    await startCamera('exit', defExit);
  }, [entranceDeviceId, exitDeviceId, startCamera, updateSettings, videoDevices]);

  const stopBothCameras = useCallback(() => {
    updateSettings({ autoStartCameras: false });
    stopCamera('entry');
    stopCamera('exit');
  }, [stopCamera, updateSettings]);

  // Auto-start once per session — never re-prompts if permission was denied.
  useEffect(() => {
    if (!scannerActive || !settings.cameraEnabled || !settings.autoStartCameras) return;
    if (!prefsLoaded || !devicesLoaded || autoAttemptedRef.current) return;
    if (cameraPermission === 'denied' || cameraPermission === 'unknown') return;
    if (videoDevices.length === 0) return;
    autoAttemptedRef.current = true;
    const timer = setTimeout(async () => {
      const defEnt = entranceDeviceId || videoDevices[0]?.deviceId || '';
      const defExit = exitDeviceId || (videoDevices.length > 1 ? videoDevices[1]?.deviceId : '') || '';
      await startCamera('entry', defEnt);
      if (videoDevices.length >= 2 && defExit && defExit !== defEnt) await startCamera('exit', defExit);
    }, 300);
    return () => clearTimeout(timer);
  }, [
    scannerActive,
    settings.cameraEnabled,
    settings.autoStartCameras,
    prefsLoaded,
    devicesLoaded,
    cameraPermission,
    videoDevices,
    entranceDeviceId,
    exitDeviceId,
    startCamera,
  ]);

  // Release cameras when scanning is disabled, cameras are turned off, or the user signs out.
  useEffect(() => {
    if (!scannerActive || !settings.cameraEnabled) {
      stopCamera('entry');
      stopCamera('exit');
      if (!scannerActive) autoAttemptedRef.current = false;
    }
  }, [scannerActive, settings.cameraEnabled, stopCamera]);

  useEffect(
    () => () => {
      stopCamera('entry');
      stopCamera('exit');
    },
    [stopCamera]
  );

  // ---------------- External hardware scans (controller / gate agent) ----------------
  useEffect(() => {
    if (!user || isLoginPage) return;
    let active = true;
    let baselineId: string | null = null;
    let inFlight = false;

    const check = async () => {
      if (inFlight || document.hidden) return;
      inFlight = true;
      try {
        const res = await fetch('/api/logs?limit=1', { cache: 'no-store' });
        if (!res.ok || !active) return;
        const latest = (await res.json())?.data?.[0];
        if (!latest?.id) return;
        if (baselineId === null) {
          baselineId = latest.id;
          return;
        }
        if (latest.id === baselineId) return;
        baselineId = latest.id;
        // Skip events this workstation produced itself
        if (latest.device_event_id && lastSeenEventIdsRef.current.has(latest.device_event_id)) return;

        const allowed = latest.result === 'allowed';
        publish({
          response: {
            allowed,
            action: allowed ? 'OPEN' : 'KEEP_CLOSED',
            result: latest.result,
            reason: latest.denial_reason,
            student: latest.student
              ? {
                  id: latest.student.id,
                  studentNumber: latest.student.student_number,
                  fullName: `${latest.student.first_name} ${latest.student.last_name}`.trim(),
                  personType: latest.student.person_type,
                  course: latest.student.course,
                  status: latest.student.status,
                }
              : null,
            vehicle: latest.vehicle
              ? { plateNumber: latest.vehicle.plate_number, brandModel: latest.vehicle.brand_model, type: latest.vehicle.vehicle_type }
              : null,
            deviceEventId: latest.device_event_id || latest.id,
            timestamp: latest.scanned_at,
          },
          gateCode: latest.gate?.gate_code || GATE_FOR[latest.direction === 'exit' ? 'exit' : 'entry'],
          direction: latest.direction === 'exit' ? 'exit' : 'entry',
          source: 'hardware',
          hardwareRelayMsg: allowed ? 'Cloud controller hardware triggered' : '',
          scannedAt: Date.now(),
          credential: latest.credential_value,
        });
      } catch {
        // transient network errors are ignored; next tick retries
      } finally {
        inFlight = false;
      }
    };

    check();
    // Realtime gives instant updates; polling is only a slow fallback (was 2.5 s).
    const poll = setInterval(check, 15000);
    const onVisible = () => !document.hidden && check();
    document.addEventListener('visibilitychange', onVisible);

    const supabase = createClient();
    const channel = supabase
      .channel('global-access-logs-watch')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'access_logs' }, () => check())
      .subscribe();

    return () => {
      active = false;
      clearInterval(poll);
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  }, [user, isLoginPage, publish]);

  const value = useMemo<GlobalScannerContextValue>(
    () => ({
      settings,
      updateSettings,
      resetSettingsToPolicy,
      scannerAllowed,
      scannerActive,
      usbStatus: usbListening ? 'listening' : 'disabled',
      lastUsbBurstAt,
      lastScan,
      history,
      queueLength,
      cameraPermission,
      videoDevices,
      entranceDeviceId,
      exitDeviceId,
      setEntranceDeviceId,
      setExitDeviceId,
      refreshDeviceList,
      entranceActive,
      exitActive,
      entranceStream,
      exitStream,
      entranceError,
      exitError,
      setEntranceError,
      setExitError,
      entranceLastToken,
      exitLastToken,
      autoStartEnabled: settings.autoStartCameras,
      setAutoStartEnabled: (v: boolean) => updateSettings({ autoStartCameras: v }),
      startEntranceCamera,
      stopEntranceCamera,
      handleSwitchEntranceCamera,
      startExitCamera,
      stopExitCamera,
      handleSwitchExitCamera,
      startBothCameras,
      stopBothCameras,
      isCameraInUseByOtherGate,
      hidDirection,
      setHidDirection,
      scanDirection,
      setScanDirection,
      busy,
      lastEvent,
      triggerScan,
      dismissPopup,
    }),
    [
      settings, updateSettings, resetSettingsToPolicy, scannerAllowed, scannerActive, usbListening, lastUsbBurstAt,
      lastScan, history, queueLength, cameraPermission, videoDevices, entranceDeviceId, exitDeviceId,
      setEntranceDeviceId, setExitDeviceId, refreshDeviceList, entranceActive, exitActive, entranceStream,
      exitStream, entranceError, exitError, entranceLastToken, exitLastToken, startEntranceCamera,
      stopEntranceCamera, handleSwitchEntranceCamera, startExitCamera, stopExitCamera, handleSwitchExitCamera,
      startBothCameras, stopBothCameras, isCameraInUseByOtherGate, hidDirection, setHidDirection, scanDirection, setScanDirection, busy,
      lastEvent, triggerScan, dismissPopup,
    ]
  );

  const ev = lastEvent;
  const tone = !ev
    ? ''
    : ev.response.allowed
    ? 'border-emerald-500'
    : ev.clientStatus === 'duplicate' || ev.response.result === 'duplicate'
    ? 'border-amber-400'
    : 'border-rose-500';

  return (
    <GlobalScannerContext.Provider value={value}>
      {children}

      {/* Offscreen decoders keep cameras scanning on every route */}
      <div aria-hidden="true" className="pointer-events-none fixed -left-[9999px] -top-[9999px] h-px w-px overflow-hidden opacity-0">
        <video ref={hiddenEntranceVideoRef} playsInline muted />
        <video ref={hiddenExitVideoRef} playsInline muted />
      </div>

      {!isLoginPage && popupVisible && ev && (
        <div className="fixed bottom-4 right-4 z-[60] w-[calc(100%-2rem)] max-w-sm" role="alert" aria-live="assertive">
          <div className={`rounded-2xl border-l-4 border bg-white p-4 shadow-2xl ${tone}`}>
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                {ev.response.allowed ? (
                  <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-600" aria-hidden />
                ) : ev.clientStatus === 'duplicate' || ev.response.result === 'duplicate' ? (
                  <Copy className="h-6 w-6 shrink-0 text-amber-500" aria-hidden />
                ) : (
                  <XCircle className="h-6 w-6 shrink-0 text-rose-600" aria-hidden />
                )}
                <div>
                  <div className="text-sm font-bold text-slate-900">
                    {ev.response.allowed
                      ? `${ev.direction === 'entry' ? 'Entry' : 'Exit'} granted — barrier open`
                      : ev.clientStatus === 'duplicate' || ev.response.result === 'duplicate'
                      ? 'Duplicate scan'
                      : ev.clientStatus === 'invalid'
                      ? 'Scan rejected'
                      : 'Access denied'}
                  </div>
                  <div className="text-[11px] font-medium text-slate-500">
                    {ev.gateCode} ·{' '}
                    {ev.source === 'camera' ? 'Camera' : ev.source === 'usb_gun' ? 'USB scanner' : ev.source === 'hardware' ? 'Gate controller' : 'Manual entry'}
                    {ev.latencyMs !== undefined ? ` · ${ev.latencyMs} ms` : ''}
                  </div>
                </div>
              </div>
              <button onClick={dismissPopup} className="rounded-lg p-1 text-slate-400 hover:bg-slate-100" aria-label="Dismiss">
                <X className="h-4 w-4" />
              </button>
            </div>

            {ev.response.student ? (
              <div className="mt-3 rounded-xl border border-slate-100 bg-slate-50 p-2.5">
                <div className="text-sm font-semibold text-slate-900">{ev.response.student.fullName}</div>
                <div className="font-mono text-[11px] text-slate-600">
                  {ev.response.student.studentNumber}
                  {ev.response.student.course ? ` · ${ev.response.student.course}` : ''}
                </div>
                {ev.response.vehicle && (
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold text-pup-800">
                    <Car className="h-3.5 w-3.5" aria-hidden />
                    {ev.response.vehicle.plateNumber} ({ev.response.vehicle.brandModel})
                  </div>
                )}
              </div>
            ) : null}
            {!ev.response.allowed && (
              <p className="mt-2 text-xs text-slate-700">
                {describeReason(ev.response.reason)}
                {ev.credential ? <span className="ml-1 font-mono text-slate-500">[{ev.credential}]</span> : null}
              </p>
            )}

            <div className="mt-2.5 flex items-center justify-between text-[11px] font-medium">
              {ev.response.allowed && ev.hardwareRelayMsg ? (
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <Zap className="h-3 w-3" aria-hidden />
                  {ev.hardwareRelayMsg}
                </span>
              ) : (
                <span className="text-slate-400">{ev.clientStatus ? 'Not sent to server' : 'Logged to database'}</span>
              )}
              {pathname !== '/live' && scannerAllowed && (
                <Link href="/live" className="inline-flex items-center gap-0.5 text-pup-700 hover:underline">
                  <Camera className="h-3 w-3" aria-hidden />
                  Live view
                  <ArrowUpRight className="h-3 w-3" aria-hidden />
                </Link>
              )}
            </div>
          </div>
        </div>
      )}
    </GlobalScannerContext.Provider>
  );
}
