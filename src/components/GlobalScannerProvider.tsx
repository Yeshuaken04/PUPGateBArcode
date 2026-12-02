'use client';

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
} from 'react';
import { usePathname } from 'next/navigation';
import Link from 'next/link';
import { BrowserMultiFormatReader, IScannerControls } from '@zxing/browser';
import { BarcodeFormat, DecodeHintType } from '@zxing/library';
import { CheckCircle2, XCircle, Car, Zap, Camera, X, ArrowUpRight } from 'lucide-react';
import { ScanApiResponse } from '@/types/database';
import { createClient } from '@/lib/supabase/client';

export interface GateScanEvent {
  response: ScanApiResponse;
  gateCode: string;
  direction: 'entry' | 'exit';
  source: 'camera' | 'usb_gun' | 'manual' | 'hardware';
  hardwareRelayMsg: string;
  scannedAt: number;
}

interface GlobalScannerContextValue {
  // Device enumeration & selections
  videoDevices: MediaDeviceInfo[];
  entranceDeviceId: string;
  exitDeviceId: string;
  setEntranceDeviceId: (id: string) => void;
  setExitDeviceId: (id: string) => void;
  refreshDeviceList: () => Promise<void>;

  // Camera state & streams (persist across routes!)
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
  isCameraInUseByOtherGate: (
    gate: 'entrance' | 'exit',
    deviceIdToUse?: string
  ) => { inConflict: boolean; conflictingGate: string };

  // Scanning & HID gun configuration
  hidDirection: 'entry' | 'exit';
  setHidDirection: (dir: 'entry' | 'exit') => void;
  busy: boolean;
  lastEvent: GateScanEvent | null;
  triggerScan: (
    scanToken: string,
    credentialType?: string,
    targetGateCode?: string,
    targetDirection?: 'entry' | 'exit',
    source?: GateScanEvent['source']
  ) => Promise<ScanApiResponse | null>;
  dismissPopup: () => void;
}

const GlobalScannerContext = createContext<GlobalScannerContextValue | null>(null);

export function useGlobalScanner() {
  const ctx = useContext(GlobalScannerContext);
  if (!ctx) {
    throw new Error('useGlobalScanner must be used within GlobalScannerProvider');
  }
  return ctx;
}

function createReaderHints() {
  const hints = new Map();
  hints.set(DecodeHintType.POSSIBLE_FORMATS, [
    BarcodeFormat.CODE_128,
    BarcodeFormat.CODE_39,
    BarcodeFormat.QR_CODE,
    BarcodeFormat.EAN_13,
    BarcodeFormat.EAN_8,
    BarcodeFormat.UPC_A,
    BarcodeFormat.UPC_E,
    BarcodeFormat.ITF,
    BarcodeFormat.CODABAR,
    BarcodeFormat.DATA_MATRIX,
  ]);
  hints.set(DecodeHintType.TRY_HARDER, true);
  return hints;
}

export function GlobalScannerProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const isLoginPage = pathname?.startsWith('/login');

  // Camera devices & persisted preferences
  const [videoDevices, setVideoDevices] = useState<MediaDeviceInfo[]>([]);
  const [entranceDeviceId, setEntranceDeviceIdState] = useState<string>('');
  const [exitDeviceId, setExitDeviceIdState] = useState<string>('');
  const [autoStartEnabled, setAutoStartEnabledState] = useState<boolean>(true);
  const [hidDirection, setHidDirectionState] = useState<'entry' | 'exit'>('entry');
  const [prefsLoaded, setPrefsLoaded] = useState(false);
  const [devicesLoaded, setDevicesLoaded] = useState(false);

  // Camera runtime state
  const [entranceActive, setEntranceActive] = useState(false);
  const [exitActive, setExitActive] = useState(false);
  const [entranceStream, setEntranceStream] = useState<MediaStream | null>(null);
  const [exitStream, setExitStream] = useState<MediaStream | null>(null);
  const [entranceError, setEntranceError] = useState<string | null>(null);
  const [exitError, setExitError] = useState<string | null>(null);
  const [entranceLastToken, setEntranceLastToken] = useState('');
  const [exitLastToken, setExitLastToken] = useState('');

  // Scan execution & global popup alert state
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [lastEvent, setLastEvent] = useState<GateScanEvent | null>(null);
  const [popupVisible, setPopupVisible] = useState(false);
  const popupTimerRef = useRef<any>(null);

  // Hidden offscreen video nodes so cameras keep decoding even outside /live
  const hiddenEntranceVideoRef = useRef<HTMLVideoElement | null>(null);
  const hiddenExitVideoRef = useRef<HTMLVideoElement | null>(null);
  const entranceControlsRef = useRef<IScannerControls | null>(null);
  const exitControlsRef = useRef<IScannerControls | null>(null);
  const entranceNativeTimerRef = useRef<any>(null);
  const exitNativeTimerRef = useRef<any>(null);
  const entranceStreamRef = useRef<MediaStream | null>(null);
  const exitStreamRef = useRef<MediaStream | null>(null);

  const entranceLastScannedRef = useRef<{ value: string; time: number }>({ value: '', time: 0 });
  const exitLastScannedRef = useRef<{ value: string; time: number }>({ value: '', time: 0 });
  const autoAttemptedRef = useRef(false);
  const lastSeenLogIdRef = useRef<string | null>(null);

  // Load saved preferences from localStorage
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const savedAuto = window.localStorage.getItem('pup_auto_scanner_cameras');
    if (savedAuto === 'false') setAutoStartEnabledState(false);

    const savedEntDev = window.localStorage.getItem('pup_entrance_camera_id');
    if (savedEntDev) setEntranceDeviceIdState(savedEntDev);

    const savedExitDev = window.localStorage.getItem('pup_exit_camera_id');
    if (savedExitDev) setExitDeviceIdState(savedExitDev);

    const savedHidDir = window.localStorage.getItem('pup_hid_direction');
    if (savedHidDir === 'exit') setHidDirectionState('exit');

    setPrefsLoaded(true);
  }, []);

  const setAutoStartEnabled = (val: boolean) => {
    setAutoStartEnabledState(val);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('pup_auto_scanner_cameras', val ? 'true' : 'false');
    }
  };

  const setEntranceDeviceId = (id: string) => {
    setEntranceDeviceIdState(id);
    if (typeof window !== 'undefined' && id) {
      window.localStorage.setItem('pup_entrance_camera_id', id);
    }
  };

  const setExitDeviceId = (id: string) => {
    setExitDeviceIdState(id);
    if (typeof window !== 'undefined' && id) {
      window.localStorage.setItem('pup_exit_camera_id', id);
    }
  };

  const setHidDirection = (dir: 'entry' | 'exit') => {
    setHidDirectionState(dir);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('pup_hid_direction', dir);
    }
  };

  // Audio feedback chime/buzz
  const playSound = useCallback((allowed: boolean) => {
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);

      if (allowed) {
        osc.frequency.setValueAtTime(880, audioCtx.currentTime);
        osc.frequency.setValueAtTime(1174.66, audioCtx.currentTime + 0.1);
        gain.gain.setValueAtTime(0.3, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.3);
        osc.start(audioCtx.currentTime);
        osc.stop(audioCtx.currentTime + 0.3);
      } else {
        osc.frequency.setValueAtTime(220, audioCtx.currentTime);
        gain.gain.setValueAtTime(0.4, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.4);
        osc.start(audioCtx.currentTime);
        osc.stop(audioCtx.currentTime + 0.4);
      }
    } catch {
      // Ignore if AudioContext not yet unlocked by user gesture
    }
  }, []);

  const showFloatingEvent = useCallback((evt: GateScanEvent) => {
    setLastEvent(evt);
    setPopupVisible(true);
    if (popupTimerRef.current) clearTimeout(popupTimerRef.current);
    popupTimerRef.current = setTimeout(() => {
      setPopupVisible(false);
    }, 5500);
  }, []);

  const dismissPopup = () => setPopupVisible(false);

  // Trigger scan -> validate -> actuate barrier -> chime -> show toast
  const triggerScan = useCallback(
    async (
      scanToken: string,
      credentialType: string = 'barcode',
      targetGateCode: string = 'GATE-01',
      targetDirection: 'entry' | 'exit' = 'entry',
      source: GateScanEvent['source'] = 'manual'
    ): Promise<ScanApiResponse | null> => {
      const cleaned = scanToken.trim();
      if (!cleaned || busyRef.current) return null;

      busyRef.current = true;
      setBusy(true);

      try {
        const res = await fetch('/api/scan', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer pup_bataan_gate_device_secret_secure_key_2026',
          },
          body: JSON.stringify({
            credential: cleaned,
            type: credentialType,
            gateCode: targetGateCode,
            direction: targetDirection,
          }),
        });

        const data: ScanApiResponse = await res.json();
        playSound(Boolean(data.allowed));

        if (targetDirection === 'entry') {
          setEntranceLastToken(cleaned);
        } else {
          setExitLastToken(cleaned);
        }

        let hardwareRelayMsg = '';
        if (data.allowed) {
          const relayIdx = targetDirection === 'exit' ? 1 : 0;
          const lockName = relayIdx === 1 ? 'Out Lock B' : 'In Lock A';
          let bridgeOk = false;

          try {
            const bridgeUrl =
              (typeof window !== 'undefined' && window.localStorage.getItem('pup_bridge_url')) ||
              'http://127.0.0.1:8085';
            const ac = new AbortController();
            const timer = setTimeout(() => ac.abort(), 700);
            const bRes = await fetch(`${bridgeUrl.replace(/\/+$/, '')}/command`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                commandType: 'open',
                relayIndex: relayIdx,
                gateCode: targetGateCode,
                durationSec: 1,
                card: data.student?.studentNumber || cleaned,
                name: data.student?.fullName || 'Authorized',
                note: targetDirection === 'entry' ? 'Entry Authorized' : 'Exit Authorized',
                voice: targetDirection === 'entry' ? 'Welcome to PUP Bataan' : 'Thank you',
              }),
              signal: ac.signal,
            });
            clearTimeout(timer);
            bridgeOk = bRes.ok;
          } catch {
            // Remote browser mode — Cloud Queue handles actuation
          }

          hardwareRelayMsg = bridgeOk
            ? `${lockName} Pulsed (LAN Bridge + Cloud Queue)`
            : `${lockName} Queued for Cloud Controller`;
        }

        if (data.deviceEventId) {
          lastSeenLogIdRef.current = data.deviceEventId;
        }

        showFloatingEvent({
          response: data,
          gateCode: targetGateCode,
          direction: targetDirection,
          source,
          hardwareRelayMsg,
          scannedAt: Date.now(),
        });

        return data;
      } catch (err: any) {
        playSound(false);
        const failRes: ScanApiResponse = {
          allowed: false,
          action: 'KEEP_CLOSED',
          result: 'denied',
          reason: err?.message || 'Scan network error',
          deviceEventId: '',
          timestamp: new Date().toISOString(),
        };
        showFloatingEvent({
          response: failRes,
          gateCode: targetGateCode,
          direction: targetDirection,
          source,
          hardwareRelayMsg: '',
          scannedAt: Date.now(),
        });
        return failRes;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [playSound, showFloatingEvent]
  );

  // Enumerate connected video devices
  const refreshDeviceList = useCallback(async () => {
    try {
      if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = devices.filter((d) => d.kind === 'videoinput');
      setVideoDevices(videoInputs);

      if (videoInputs.length > 0) {
        setEntranceDeviceIdState((prev) =>
          prev && videoInputs.some((d) => d.deviceId === prev) ? prev : videoInputs[0].deviceId
        );
        setExitDeviceIdState((prev) => {
          if (prev && videoInputs.some((d) => d.deviceId === prev)) return prev;
          return videoInputs.length > 1 ? videoInputs[1].deviceId : videoInputs[0].deviceId;
        });
      }
    } catch {
      // Ignore enumeration errors before permission prompt
    } finally {
      setDevicesLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (isLoginPage) return;
    refreshDeviceList();
    if (navigator.mediaDevices?.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', refreshDeviceList);
      return () => {
        navigator.mediaDevices.removeEventListener('devicechange', refreshDeviceList);
      };
    }
  }, [isLoginPage, refreshDeviceList]);

  // Conflict check between Entrance and Exit camera devices
  const isCameraInUseByOtherGate = useCallback(
    (
      gate: 'entrance' | 'exit',
      deviceIdToUse?: string
    ): { inConflict: boolean; conflictingGate: string } => {
      const defaultEntrance = videoDevices[0]?.deviceId || '';
      const defaultExit =
        (videoDevices.length > 1 ? videoDevices[1]?.deviceId : videoDevices[0]?.deviceId) || '';

      const effectiveEntranceDevice = entranceDeviceId || defaultEntrance;
      const effectiveExitDevice = exitDeviceId || defaultExit;

      if (gate === 'exit') {
        if (!entranceActive) return { inConflict: false, conflictingGate: '' };
        if (videoDevices.length <= 1) {
          return { inConflict: true, conflictingGate: 'Entrance Gate (GATE-01)' };
        }
        const candidateExit = deviceIdToUse || effectiveExitDevice;
        if (candidateExit === effectiveEntranceDevice) {
          return { inConflict: true, conflictingGate: 'Entrance Gate (GATE-01)' };
        }
      } else {
        if (!exitActive) return { inConflict: false, conflictingGate: '' };
        if (videoDevices.length <= 1) {
          return { inConflict: true, conflictingGate: 'Exit Gate (GATE-02)' };
        }
        const candidateEntrance = deviceIdToUse || effectiveEntranceDevice;
        if (candidateEntrance === effectiveExitDevice) {
          return { inConflict: true, conflictingGate: 'Exit Gate (GATE-02)' };
        }
      }

      return { inConflict: false, conflictingGate: '' };
    },
    [videoDevices, entranceDeviceId, exitDeviceId, entranceActive, exitActive]
  );

  // Helper to attach native BarcodeDetector alongside ZXing for ultra-reliable auto-recognition
  const startDualDecoderOnStream = useCallback(
    async (
      videoEl: HTMLVideoElement,
      stream: MediaStream,
      direction: 'entry' | 'exit',
      gateCode: string,
      lastScannedRef: React.MutableRefObject<{ value: string; time: number }>,
      controlsRef: React.MutableRefObject<IScannerControls | null>,
      nativeTimerRef: React.MutableRefObject<any>
    ) => {
      videoEl.srcObject = stream;
      await videoEl.play().catch(() => {});

      const onDetected = (raw: string) => {
        const cleanToken = raw.trim();
        if (!cleanToken) return;
        const now = Date.now();
        if (
          cleanToken === lastScannedRef.current.value &&
          now - lastScannedRef.current.time < 2500
        ) {
          return;
        }
        lastScannedRef.current = { value: cleanToken, time: now };
        triggerScan(cleanToken, 'barcode', gateCode, direction, 'camera');
      };

      // 1. Native Chromium BarcodeDetector loop (hardware-accelerated when available)
      if (typeof window !== 'undefined' && 'BarcodeDetector' in window) {
        try {
          const detector = new (window as any).BarcodeDetector({
            formats: ['code_128', 'code_39', 'qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'itf', 'codabar'],
          });
          if (nativeTimerRef.current) clearInterval(nativeTimerRef.current);
          nativeTimerRef.current = setInterval(async () => {
            if (videoEl.readyState === videoEl.HAVE_ENOUGH_DATA && !busyRef.current) {
              try {
                const codes = await detector.detect(videoEl);
                if (codes && codes.length > 0 && codes[0].rawValue) {
                  onDetected(codes[0].rawValue);
                }
              } catch {}
            }
          }, 220);
        } catch {}
      }

      // 2. ZXing continuous video stream decoder (universal cross-browser engine)
      const reader = new BrowserMultiFormatReader(createReaderHints(), {
        delayBetweenScanAttempts: 120,
      });
      const controls = await reader.decodeFromStream(stream, videoEl, (scanResult) => {
        if (scanResult) {
          const txt = scanResult.getText();
          if (txt) onDetected(txt);
        }
      });
      controlsRef.current = controls;
    },
    [triggerScan]
  );

  const stopEntranceCamera = useCallback((userInitiated = false) => {
    if (userInitiated) {
      setAutoStartEnabled(false);
    }
    if (entranceNativeTimerRef.current) {
      clearInterval(entranceNativeTimerRef.current);
      entranceNativeTimerRef.current = null;
    }
    if (entranceControlsRef.current) {
      try {
        entranceControlsRef.current.stop();
      } catch {}
      entranceControlsRef.current = null;
    }
    if (entranceStreamRef.current) {
      try {
        entranceStreamRef.current.getTracks().forEach((t) => t.stop());
      } catch {}
      entranceStreamRef.current = null;
    }
    if (hiddenEntranceVideoRef.current) {
      hiddenEntranceVideoRef.current.srcObject = null;
    }
    setEntranceStream(null);
    setEntranceActive(false);
    setExitError((prev) => (prev && prev.includes('Entrance Gate') ? null : prev));
  }, []);

  const stopExitCamera = useCallback((userInitiated = false) => {
    if (userInitiated) {
      setAutoStartEnabled(false);
    }
    if (exitNativeTimerRef.current) {
      clearInterval(exitNativeTimerRef.current);
      exitNativeTimerRef.current = null;
    }
    if (exitControlsRef.current) {
      try {
        exitControlsRef.current.stop();
      } catch {}
      exitControlsRef.current = null;
    }
    if (exitStreamRef.current) {
      try {
        exitStreamRef.current.getTracks().forEach((t) => t.stop());
      } catch {}
      exitStreamRef.current = null;
    }
    if (hiddenExitVideoRef.current) {
      hiddenExitVideoRef.current.srcObject = null;
    }
    setExitStream(null);
    setExitActive(false);
    setEntranceError((prev) => (prev && prev.includes('Exit Gate') ? null : prev));
  }, []);

  const startEntranceCamera = useCallback(
    async (overrideDeviceId?: string) => {
      setEntranceError(null);
      const chosenDeviceId = overrideDeviceId || entranceDeviceId;

      const conflictCheck = isCameraInUseByOtherGate('entrance', chosenDeviceId);
      if (conflictCheck.inConflict) {
        setEntranceError(
          `Camera Conflict Error: This camera is already active on the ${conflictCheck.conflictingGate}. A single camera cannot be shared simultaneously for both Entrance and Exit. Please choose a different camera.`
        );
        setEntranceActive(false);
        return;
      }

      try {
        if (!hiddenEntranceVideoRef.current) return;
        // Stop existing entrance stream before re-opening
        if (entranceStreamRef.current) {
          stopEntranceCamera(false);
        }

        const constraints: MediaStreamConstraints = {
          video: chosenDeviceId
            ? { deviceId: { exact: chosenDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        entranceStreamRef.current = stream;
        setEntranceStream(stream);

        await startDualDecoderOnStream(
          hiddenEntranceVideoRef.current,
          stream,
          'entry',
          'GATE-01',
          entranceLastScannedRef,
          entranceControlsRef,
          entranceNativeTimerRef
        );

        setEntranceActive(true);
        refreshDeviceList();
      } catch (err: any) {
        setEntranceError(
          err?.message || 'Could not start Entrance camera. Please verify camera permissions.'
        );
        setEntranceActive(false);
      }
    },
    [
      entranceDeviceId,
      isCameraInUseByOtherGate,
      refreshDeviceList,
      startDualDecoderOnStream,
      stopEntranceCamera,
    ]
  );

  const startExitCamera = useCallback(
    async (overrideDeviceId?: string) => {
      setExitError(null);
      const chosenDeviceId = overrideDeviceId || exitDeviceId;

      const conflictCheck = isCameraInUseByOtherGate('exit', chosenDeviceId);
      if (conflictCheck.inConflict) {
        setExitError(
          `Camera Conflict Error: This camera is already active on the ${conflictCheck.conflictingGate}. A single camera cannot be shared simultaneously for both Entrance and Exit. Please choose a different camera.`
        );
        setExitActive(false);
        return;
      }

      try {
        if (!hiddenExitVideoRef.current) return;
        if (exitStreamRef.current) {
          stopExitCamera(false);
        }

        const constraints: MediaStreamConstraints = {
          video: chosenDeviceId
            ? { deviceId: { exact: chosenDeviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
            : { facingMode: { ideal: 'user' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        exitStreamRef.current = stream;
        setExitStream(stream);

        await startDualDecoderOnStream(
          hiddenExitVideoRef.current,
          stream,
          'exit',
          'GATE-02',
          exitLastScannedRef,
          exitControlsRef,
          exitNativeTimerRef
        );

        setExitActive(true);
        refreshDeviceList();
      } catch (err: any) {
        setExitError(
          err?.message || 'Could not start Exit camera. Please verify camera permissions.'
        );
        setExitActive(false);
      }
    },
    [
      exitDeviceId,
      isCameraInUseByOtherGate,
      refreshDeviceList,
      startDualDecoderOnStream,
      stopExitCamera,
    ]
  );

  const handleSwitchEntranceCamera = async (newDeviceId: string) => {
    setEntranceDeviceId(newDeviceId);
    const conflictCheck = isCameraInUseByOtherGate('entrance', newDeviceId);
    if (conflictCheck.inConflict) {
      setEntranceError(
        `Camera Conflict Error: Cannot switch Entrance to this camera because it is currently in use by ${conflictCheck.conflictingGate}. Please select a different camera.`
      );
      stopEntranceCamera(false);
      return;
    }
    setEntranceError(null);
    if (entranceActive) {
      stopEntranceCamera(false);
      setTimeout(() => {
        startEntranceCamera(newDeviceId);
      }, 250);
    }
  };

  const handleSwitchExitCamera = async (newDeviceId: string) => {
    setExitDeviceId(newDeviceId);
    const conflictCheck = isCameraInUseByOtherGate('exit', newDeviceId);
    if (conflictCheck.inConflict) {
      setExitError(
        `Camera Conflict Error: Cannot switch Exit to this camera because it is currently in use by ${conflictCheck.conflictingGate}. Please select a different camera.`
      );
      stopExitCamera(false);
      return;
    }
    setExitError(null);
    if (exitActive) {
      stopExitCamera(false);
      setTimeout(() => {
        startExitCamera(newDeviceId);
      }, 250);
    }
  };

  const startBothCameras = useCallback(async () => {
    setAutoStartEnabled(true);
    setEntranceError(null);
    setExitError(null);

    const defaultEntrance = videoDevices[0]?.deviceId || '';
    const defaultExit =
      (videoDevices.length > 1 ? videoDevices[1]?.deviceId : videoDevices[0]?.deviceId) || '';
    const targetEntrance = entranceDeviceId || defaultEntrance;
    const targetExit = exitDeviceId || defaultExit;

    if (targetEntrance === targetExit || videoDevices.length <= 1) {
      await startEntranceCamera(targetEntrance);
      setExitError(
        'Camera Conflict Error: This camera is already in use by Entrance Gate (GATE-01). Operating both gates concurrently requires two distinct cameras. Please select another camera device for Exit.'
      );
      return;
    }

    await startEntranceCamera(targetEntrance);
    await startExitCamera(targetExit);
  }, [
    videoDevices,
    entranceDeviceId,
    exitDeviceId,
    startEntranceCamera,
    startExitCamera,
  ]);

  const stopBothCameras = useCallback(() => {
    stopEntranceCamera(true);
    stopExitCamera(true);
  }, [stopEntranceCamera, stopExitCamera]);

  // AUTO-START cameras automatically once when entering the authenticated app
  useEffect(() => {
    if (isLoginPage || !prefsLoaded || !devicesLoaded || !autoStartEnabled) return;
    if (autoAttemptedRef.current) return;
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;

    autoAttemptedRef.current = true;
    const timer = setTimeout(async () => {
      if (entranceActive || exitActive) return;
      const defaultEnt = entranceDeviceId || videoDevices[0]?.deviceId || '';
      const defaultExit =
        exitDeviceId || (videoDevices.length > 1 ? videoDevices[1]?.deviceId : '') || '';

      if (videoDevices.length >= 2 && defaultEnt && defaultExit && defaultEnt !== defaultExit) {
        await startEntranceCamera(defaultEnt);
        await startExitCamera(defaultExit);
      } else {
        await startEntranceCamera(defaultEnt);
      }
    }, 350);

    return () => clearTimeout(timer);
  }, [
    isLoginPage,
    prefsLoaded,
    devicesLoaded,
    autoStartEnabled,
    videoDevices,
    entranceDeviceId,
    exitDeviceId,
    entranceActive,
    exitActive,
    startEntranceCamera,
    startExitCamera,
  ]);

  // Stop cameras if navigating back to /login
  useEffect(() => {
    if (isLoginPage) {
      autoAttemptedRef.current = false;
      stopEntranceCamera(false);
      stopExitCamera(false);
    }
  }, [isLoginPage, stopEntranceCamera, stopExitCamera]);

  // Clean up on full app unmount
  useEffect(() => {
    return () => {
      stopEntranceCamera(false);
      stopExitCamera(false);
    };
  }, [stopEntranceCamera, stopExitCamera]);

  // GLOBAL USB BARCODE / HID RFID KEYBOARD SCANNER LISTENER (WORKS ON ALL PAGES!)
  useEffect(() => {
    if (isLoginPage || typeof window === 'undefined') return;

    let buffer = '';
    let lastKeyTime = 0;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase() || '';
      const isEditingField =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        Boolean(target?.isContentEditable);

      // Ignore regular typing inside form fields (the live input form handles its own Enter submit)
      if (isEditingField) {
        buffer = '';
        return;
      }

      const now = Date.now();
      if (now - lastKeyTime > 250) {
        buffer = '';
      }
      lastKeyTime = now;

      if (e.key === 'Enter') {
        const scanned = buffer.trim();
        buffer = '';
        if (scanned.length >= 3) {
          e.preventDefault();
          const gateCode = hidDirection === 'exit' ? 'GATE-02' : 'GATE-01';
          triggerScan(scanned, 'barcode', gateCode, hidDirection, 'usb_gun');
        }
        return;
      }

      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        buffer += e.key;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isLoginPage, hidDirection, triggerScan]);

  // EXTERNAL HARDWARE SCAN WATCHER (Monitors scans from Cloud Controller Board / Hardware Bridge on ANY page)
  useEffect(() => {
    if (isLoginPage) return;

    let initialBaselineId: string | null = null;
    let active = true;

    const checkLatestExternalScan = async () => {
      try {
        const res = await fetch('/api/logs?limit=1', { cache: 'no-store' });
        if (!res.ok || !active) return;
        const json = await res.json();
        const latest = json?.data?.[0];
        if (!latest?.id) return;

        if (initialBaselineId === null) {
          initialBaselineId = latest.id;
          return;
        }

        if (latest.id !== initialBaselineId) {
          initialBaselineId = latest.id;

          // Skip toast if we ourselves just triggered this event locally via camera/USB gun
          if (lastSeenLogIdRef.current && latest.device_event_id === lastSeenLogIdRef.current) {
            return;
          }

          const allowed = latest.result === 'allowed';
          playSound(allowed);
          showFloatingEvent({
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
                ? {
                    plateNumber: latest.vehicle.plate_number,
                    brandModel: latest.vehicle.brand_model,
                    type: latest.vehicle.vehicle_type,
                  }
                : null,
              deviceEventId: latest.device_event_id || latest.id,
              timestamp: latest.scanned_at,
            },
            gateCode: latest.gate?.gate_code || (latest.direction === 'exit' ? 'GATE-02' : 'GATE-01'),
            direction: latest.direction === 'exit' ? 'exit' : 'entry',
            source: 'hardware',
            hardwareRelayMsg: allowed ? 'Cloud Controller Hardware Triggered' : '',
            scannedAt: Date.now(),
          });
        }
      } catch {
        // Ignore transient network errors
      }
    };

    checkLatestExternalScan();
    const poll = setInterval(checkLatestExternalScan, 2500);

    // Optional Supabase Realtime instant push
    let channel: any = null;
    try {
      const supabase = createClient();
      channel = supabase
        .channel('global-access-logs-watch')
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'access_logs' },
          () => {
            checkLatestExternalScan();
          }
        )
        .subscribe();
    } catch {}

    return () => {
      active = false;
      clearInterval(poll);
      if (channel) {
        try {
          createClient().removeChannel(channel);
        } catch {}
      }
    };
  }, [isLoginPage, playSound, showFloatingEvent]);

  return (
    <GlobalScannerContext.Provider
      value={{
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
        autoStartEnabled,
        setAutoStartEnabled,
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
        busy,
        lastEvent,
        triggerScan,
        dismissPopup,
      }}
    >
      {children}

      {/* Hidden Persistent Offscreen Video Decoders (keeps background cameras scanning on every route!) */}
      <div
        aria-hidden="true"
        className="fixed -left-[9999px] -top-[9999px] h-px w-px overflow-hidden opacity-0 pointer-events-none"
      >
        <video ref={hiddenEntranceVideoRef} playsInline muted />
        <video ref={hiddenExitVideoRef} playsInline muted />
      </div>

      {/* Floating Real-Time Scan Notification Toast (appears on ANY page when NOT on /live, or even on /live) */}
      {!isLoginPage && popupVisible && lastEvent && (
        <div className="fixed bottom-5 right-5 z-[60] w-full max-w-sm animate-in fade-in slide-in-from-bottom-4">
          <div
            className={`rounded-2xl border-2 p-4 shadow-2xl backdrop-blur-md ${
              lastEvent.response.allowed
                ? 'border-emerald-500 bg-white/95 text-slate-900'
                : 'border-rose-500 bg-white/95 text-slate-900'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                {lastEvent.response.allowed ? (
                  <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                ) : (
                  <XCircle className="h-5 w-5 text-rose-600 shrink-0" />
                )}
                <div>
                  <div className="text-xs font-black uppercase tracking-wide">
                    {lastEvent.response.allowed
                      ? `${lastEvent.direction === 'entry' ? 'ENTRANCE' : 'EXIT'} BARRIER OPEN`
                      : 'ACCESS DENIED'}
                  </div>
                  <div className="text-[10px] font-bold text-slate-500 uppercase">
                    {lastEvent.gateCode} •{' '}
                    {lastEvent.source === 'camera'
                      ? 'Auto Camera'
                      : lastEvent.source === 'usb_gun'
                      ? 'USB Barcode Gun'
                      : lastEvent.source === 'hardware'
                      ? 'Hardware Controller'
                      : 'Manual Scan'}
                  </div>
                </div>
              </div>
              <button
                onClick={dismissPopup}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {lastEvent.response.student ? (
              <div className="mt-2.5 rounded-xl bg-slate-50 p-2.5 border border-slate-100">
                <div className="text-xs font-black text-slate-900">
                  {lastEvent.response.student.fullName}
                </div>
                <div className="text-[11px] font-mono text-slate-600">
                  {lastEvent.response.student.studentNumber}
                  {lastEvent.response.student.course
                    ? ` • ${lastEvent.response.student.course}`
                    : ''}
                </div>
                {lastEvent.response.vehicle && (
                  <div className="mt-1 flex items-center gap-1.5 text-[11px] font-bold text-pup-800">
                    <Car className="h-3.5 w-3.5" />
                    <span>
                      {lastEvent.response.vehicle.plateNumber} ({lastEvent.response.vehicle.brandModel})
                    </span>
                  </div>
                )}
              </div>
            ) : (
              <div className="mt-2 text-xs font-semibold text-rose-700">
                {lastEvent.response.reason || 'Credential not recognized in directory.'}
              </div>
            )}

            <div className="mt-2.5 flex items-center justify-between text-[10px] font-bold">
              {lastEvent.response.allowed && lastEvent.hardwareRelayMsg ? (
                <span className="inline-flex items-center gap-1 text-emerald-700">
                  <Zap className="h-3 w-3" />
                  {lastEvent.hardwareRelayMsg}
                </span>
              ) : (
                <span className="text-slate-400">Logged to database</span>
              )}
              {pathname !== '/live' && (
                <Link
                  href="/live"
                  className="inline-flex items-center gap-0.5 text-pup-700 hover:underline"
                >
                  <Camera className="h-3 w-3" />
                  <span>Live View</span>
                  <ArrowUpRight className="h-3 w-3" />
                </Link>
              )}
            </div>
          </div>
        </div>
      )}
    </GlobalScannerContext.Provider>
  );
}
