'use client';

import React, { useState, useEffect, useCallback } from 'react';
import DashboardLayout from '@/components/DashboardLayout';
import {
  SquareActivity,
  ShieldCheck,
  RefreshCw,
  Lock,
  Unlock,
  DoorOpen,
  DoorClosed,
  Radio,
  Cpu,
  Cable,
  Terminal,
  Copy,
  Check,
  BellRing,
  Clock,
  Volume2,
  Power,
  AlertTriangle,
} from 'lucide-react';
import dynamic from 'next/dynamic';
const ManualOpenModal = dynamic(() => import('@/components/ManualOpenModal'), { ssr: false });
import { createClient } from '@/lib/supabase/client';
import { HARDWARE_PINOUT } from '@/lib/controller/pinout';

interface BridgeStatus {
  ok: boolean;
  tcpServerPort?: number;
  httpLanPort?: number;
  connectedControllers?: Array<{ serial: string; controllerId: string; ip: string; lastSeen: string }>;
  cachedStudents?: number;
  pendingOfflineEvents?: number;
}

export default function GatesPage() {
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedGate, setSelectedGate] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<'telemetry' | 'wiring' | 'config'>('telemetry');
  const [bridgeUrl, setBridgeUrl] = useState('http://127.0.0.1:8085');
  const [bridgeStatus, setBridgeStatus] = useState<BridgeStatus | null>(null);
  const [controllerData, setControllerData] = useState<any>(null);
  const [actionToast, setActionToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [voiceMessage, setVoiceMessage] = useState('Welcome to PUP Bataan');
  const [busyCmd, setBusyCmd] = useState<string | null>(null);

  const [gates, setGates] = useState<any[]>([
    {
      id: '15b9bef4-1a49-4ec2-9518-2aae640f0b73',
      gate_code: 'GATE-01',
      gate_name: 'Main Campus Entrance Barrier',
      location: 'Front Gate Vehicle Boom (In Lock / Relay 0)',
      direction: 'Inbound Entry Only',
      device_id: 'CONTROLLER-01',
      active: true,
      relay_pulse_ms: 1000,
      status: 'READY',
      last_seen: 'Waiting for controller ping',
    },
    {
      id: 'c2671244-4cd7-4490-b751-0acfffd354ac',
      gate_code: 'GATE-02',
      gate_name: 'Main Campus Exit Barrier',
      location: 'Exit Gate Vehicle Boom (Out Lock / Relay 1)',
      direction: 'Outbound Exit Only',
      device_id: 'CONTROLLER-02',
      active: true,
      relay_pulse_ms: 1000,
      status: 'READY',
      last_seen: 'Waiting for controller ping',
    },
  ]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem('pup_bridge_url');
      if (saved) setBridgeUrl(saved);
    }
  }, []);

  const loadAllStatus = useCallback(async () => {
    setLoading(true);
    try {
      const supabase = createClient();
      const [gatesResult, ctrlRes] = await Promise.all([
        supabase.from('gates').select('*').order('gate_code', { ascending: true }),
        fetch('/api/controller?action=status', { cache: 'no-store' }).catch(() => null),
      ]);

      if (!gatesResult.error && gatesResult.data && gatesResult.data.length > 0) {
        setGates(
          gatesResult.data.map((g) => ({
            ...g,
            status: g.active ? 'ONLINE' : 'OFFLINE',
            last_seen: g.last_seen_at ? new Date(g.last_seen_at).toLocaleTimeString() : 'Configured',
          }))
        );
      }

      if (ctrlRes && ctrlRes.ok) {
        const ctrlJson = await ctrlRes.json();
        if (ctrlJson?.data) setControllerData(ctrlJson.data);
      }

      // Check local LAN Hardware Bridge if running on campus PC
      try {
        const ac = new AbortController();
        const t = setTimeout(() => ac.abort(), 800);
        const bRes = await fetch(`${bridgeUrl.replace(/\/+$/, '')}/status`, {
          cache: 'no-store',
          signal: ac.signal,
        });
        clearTimeout(t);
        if (bRes.ok) {
          setBridgeStatus(await bRes.json());
        } else {
          setBridgeStatus(null);
        }
      } catch {
        setBridgeStatus(null);
      }
    } catch {
      // keep existing UI state
    } finally {
      setLoading(false);
    }
  }, [bridgeUrl]);

  useEffect(() => {
    loadAllStatus();
    const interval = setInterval(() => { if (!document.hidden) loadAllStatus(); }, 5000);
    return () => clearInterval(interval);
  }, [loadAllStatus]);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setActionToast({ type, text });
    setTimeout(() => setActionToast(null), 3500);
  };

  const dispatchCommand = async (
    gateCode: string,
    relayIndex: 0 | 1 | 2,
    commandType: string,
    reason: string,
    extra: Record<string, any> = {}
  ) => {
    const key = `${gateCode}-${commandType}`;
    setBusyCmd(key);
    try {
      // 1. Send to cloud queue + audit log
      const res = await fetch('/api/controller/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gateCode,
          relayIndex,
          commandType,
          durationSec: 1,
          reason,
          ...extra,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Command failed');

      // 2. Also send direct LAN pulse via Hardware Bridge if connected locally (<20ms)
      let bridgeDispatched = false;
      try {
        const ac = new AbortController();
        const timer = setTimeout(() => ac.abort(), 700);
        const bRes = await fetch(`${bridgeUrl.replace(/\/+$/, '')}/command`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            gateCode,
            relayIndex,
            commandType,
            durationSec: 1,
            card: extra.card || gateCode,
            name: extra.name || 'Barrier Control',
            note: reason,
            voice: extra.voice || (commandType === 'open' ? 'Barrier Open' : undefined),
          }),
          signal: ac.signal,
        });
        clearTimeout(timer);
        if (bRes.ok) bridgeDispatched = true;
      } catch {}

      showToast(
        'ok',
        `${commandType.toUpperCase()} dispatched to ${gateCode} (${
          bridgeDispatched ? 'LAN TCP Bridge + Cloud Queue' : 'Cloud Controller Queue'
        })`
      );
      loadAllStatus();
    } catch (err: any) {
      showToast('err', err.message || 'Failed to execute controller command');
    } finally {
      setBusyCmd(null);
    }
  };

  const saveBridgeUrl = (val: string) => {
    setBridgeUrl(val);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem('pup_bridge_url', val);
    }
  };

  const copyText = (key: string, text: string) => {
    navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const originHost =
    typeof window !== 'undefined' ? window.location.origin : 'https://pupbarrier.netlify.app';

  const controllers: any[] = controllerData?.controllers || [];
  const primaryController = controllers[0] || null;
  const recentCommands: any[] = controllerData?.recentCommands || [];
  const packetTraces: any[] = controllerData?.packetTraces || [];

  return (
    <DashboardLayout
      title="Hardware Barrier & Cloud Controller Console"
      subtitle="Control Cloud Online 2-Ways Controller (Plus B Edition) relays, view live sensor status, and configure LAN Bridge"
    >
      <div className="space-y-5">
        {/* Status Toast */}
        {actionToast && (
          <div
            className={`flex items-center gap-2 rounded-2xl border px-4 py-3 text-xs font-bold shadow-sm ${
              actionToast.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-rose-200 bg-rose-50 text-rose-900'
            }`}
          >
            {actionToast.type === 'ok' ? (
              <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
            )}
            <span>{actionToast.text}</span>
          </div>
        )}

        {/* Top Hardware Connection Summary Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-2.5">
              <div
                className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                  bridgeStatus?.ok || primaryController?.online
                    ? 'bg-emerald-100 text-emerald-800'
                    : 'bg-amber-100 text-amber-800'
                }`}
              >
                <Cpu className="h-5 w-5" />
              </div>
              <div>
                <div className="text-xs font-black text-slate-900 uppercase">
                  Cloud Controller(Plus) B Driver
                </div>
                <div className="text-[11px] text-slate-500">
                  {bridgeStatus?.ok
                    ? `Local LAN Bridge Active (TCP:${bridgeStatus.tcpServerPort} • HTTP:${bridgeStatus.httpLanPort}) • ${
                        bridgeStatus.connectedControllers?.length || 0
                      } TCP Board(s)`
                    : primaryController?.online
                    ? `Cloud HTTP Controller Connected (${primaryController.serial})`
                    : 'Run start-barrier-bridge.bat on guardhouse PC or point Controller HTTP to LAN server'}
                </div>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-bold ${
                bridgeStatus?.ok
                  ? 'bg-emerald-100 text-emerald-800'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  bridgeStatus?.ok ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'
                }`}
              />
              {bridgeStatus?.ok ? 'LAN BRIDGE CONNECTED' : 'CLOUD QUEUE MODE'}
            </span>
            <button
              onClick={loadAllStatus}
              title="Refresh hardware telemetry"
              className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-50 transition cursor-pointer"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Gate Cards: GATE-01 (In Lock / Relay 0) & GATE-02 (Out Lock / Relay 1) */}
        <div className="grid gap-5 md:grid-cols-2">
          {gates.map((g) => {
            const isExit = g.gate_code === 'GATE-02';
            const relayIdx: 0 | 1 = isExit ? 1 : 0;
            const lockLabel = isExit ? 'Out Lock (Relay 1 / Reader OUT)' : 'In Lock (Relay 0 / Reader IN)';
            const matchedCtrl =
              controllers.find((c) => c.gateCode === g.gate_code || c.serial === g.device_id) ||
              primaryController;

            const isDoorOpen = isExit
              ? matchedCtrl?.decodedStatus?.exitOpen
              : matchedCtrl?.decodedStatus?.entryOpen;
            const isLocked = isExit
              ? matchedCtrl?.decodedStatus?.outLocked
              : matchedCtrl?.decodedStatus?.inLocked;
            const sensorActive = isExit
              ? matchedCtrl?.decodedInputs?.exitSensor
              : matchedCtrl?.decodedInputs?.entrySensor;

            return (
              <div
                key={g.id}
                className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm space-y-4"
              >
                <div className="flex items-start justify-between">
                  <div className="flex items-center gap-3">
                    <div
                      className={`flex h-12 w-12 items-center justify-center rounded-2xl ${
                        isExit ? 'bg-rose-50 text-rose-800' : 'bg-emerald-50 text-emerald-800'
                      }`}
                    >
                      <SquareActivity className="h-6 w-6" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-slate-900">{g.gate_name}</h3>
                      <p className="text-xs text-slate-500 font-mono">
                        {g.gate_code} • {lockLabel}
                      </p>
                    </div>
                  </div>

                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
                    <span className="h-2 w-2 rounded-full bg-emerald-500 animate-ping" />
                    {matchedCtrl?.online ? 'HARDWARE LIVE' : g.status}
                  </span>
                </div>

                {/* Hardware Telemetry Summary */}
                <div className="rounded-xl border border-slate-100 bg-slate-50 p-4 space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500">Terminal / Pinout:</span>
                    <span className="font-semibold text-slate-800">
                      {isExit ? 'Out lock (NC/COM/NO) • ActIndex=1' : 'In lock (NC/COM/NO) • ActIndex=0'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Controller Hardware ID:</span>
                    <span className="font-mono font-bold text-slate-800">
                      {matchedCtrl?.serial || g.device_id || 'CLOUDB-PLUS'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Relay Pulse Setting:</span>
                    <span className="font-semibold text-slate-800">1 sec (CloudB Gate Std)</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500">Last Controller Heartbeat:</span>
                    <span className="text-emerald-700 font-semibold">
                      {matchedCtrl?.lastHeartbeatAt
                        ? new Date(matchedCtrl.lastHeartbeatAt).toLocaleTimeString()
                        : g.last_seen}
                    </span>
                  </div>

                  {/* Live Bitmask Telemetry Badges */}
                  <div className="flex flex-wrap gap-1.5 pt-2 border-t border-slate-200/70">
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                        isDoorOpen ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      Barrier: {isDoorOpen ? 'OPEN' : 'CLOSED'}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                        isLocked ? 'bg-rose-100 text-rose-800' : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      Lock: {isLocked ? 'LOCKED' : 'NORMAL'}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                        sensorActive ? 'bg-amber-100 text-amber-800' : 'bg-slate-200 text-slate-700'
                      }`}
                    >
                      Loop Sensor ({isExit ? 'Msg B' : 'Msg A'}): {sensorActive ? 'DETECTED' : 'IDLE'}
                    </span>
                  </div>
                </div>

                {/* Direct CloudB Hardware Relay Controls */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <button
                    type="button"
                    disabled={busyCmd !== null}
                    onClick={() =>
                      dispatchCommand(g.gate_code, relayIdx, 'open', `Quick Open ${g.gate_code}`)
                    }
                    className="flex items-center justify-center gap-1.5 rounded-xl bg-emerald-700 px-3 py-2 text-[11px] font-bold text-white hover:bg-emerald-800 transition disabled:opacity-50 cursor-pointer"
                  >
                    <DoorOpen className="h-3.5 w-3.5" />
                    <span>Open (1s)</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyCmd !== null}
                    onClick={() =>
                      dispatchCommand(g.gate_code, relayIdx, 'hold_open', `Hold Open ${g.gate_code}`)
                    }
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] font-bold text-amber-900 hover:bg-amber-100 transition disabled:opacity-50 cursor-pointer"
                  >
                    <Radio className="h-3.5 w-3.5" />
                    <span>Hold Open</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyCmd !== null}
                    onClick={() =>
                      dispatchCommand(g.gate_code, relayIdx, 'close', `Close Barrier ${g.gate_code}`)
                    }
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50 transition disabled:opacity-50 cursor-pointer"
                  >
                    <DoorClosed className="h-3.5 w-3.5" />
                    <span>Close</span>
                  </button>
                  <button
                    type="button"
                    disabled={busyCmd !== null}
                    onClick={() =>
                      dispatchCommand(
                        g.gate_code,
                        relayIdx,
                        isLocked ? 'unlock' : 'lock',
                        `${isLocked ? 'Unlock' : 'Lock'} ${g.gate_code}`
                      )
                    }
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-bold text-rose-800 hover:bg-rose-100 transition disabled:opacity-50 cursor-pointer"
                  >
                    {isLocked ? <Unlock className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
                    <span>{isLocked ? 'Unlock' : 'Lock'}</span>
                  </button>
                </div>

                {/* Audited Manual Override Modal Trigger (Existing Feature Preserved) */}
                <div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedGate(g);
                      setModalOpen(true);
                    }}
                    className="w-full rounded-xl bg-pup-700 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-pup-800 transition cursor-pointer"
                  >
                    Manual Open Barrier (Audited Override)
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        {/* Cloud Controller(Plus) B Console Tabs */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setActiveTab('telemetry')}
                className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition cursor-pointer ${
                  activeTab === 'telemetry'
                    ? 'bg-pup-700 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Terminal className="h-4 w-4" />
                <span>Bridge, System Tools & Live Packets</span>
              </button>
              <button
                onClick={() => setActiveTab('wiring')}
                className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition cursor-pointer ${
                  activeTab === 'wiring'
                    ? 'bg-pup-700 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Cable className="h-4 w-4" />
                <span>Controller Board Pinout & Wiring</span>
              </button>
              <button
                onClick={() => setActiveTab('config')}
                className={`flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition cursor-pointer ${
                  activeTab === 'config'
                    ? 'bg-pup-700 text-white shadow-sm'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                <Cpu className="h-4 w-4" />
                <span>HTTP / TCP Setup Guide</span>
              </button>
            </div>
          </div>

          {activeTab === 'telemetry' && (
            <div className="space-y-5">
              {/* Local LAN Bridge Endpoint + Peripheral Controls */}
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <div className="text-xs font-bold uppercase text-slate-700">
                    Local Guardhouse Bridge URL (Instant TCP/HTTP Relay)
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={bridgeUrl}
                      onChange={(e) => saveBridgeUrl(e.target.value)}
                      placeholder="http://127.0.0.1:8085"
                      className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono font-semibold outline-none focus:border-pup-700"
                    />
                    <button
                      type="button"
                      onClick={loadAllStatus}
                      className="rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800 transition cursor-pointer"
                    >
                      Test Ping
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => dispatchCommand('GATE-01', 0, 'sync_time', 'Sync Controller Clock')}
                      className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                    >
                      <Clock className="h-3.5 w-3.5 text-pup-700" />
                      <span>Sync Clock (0x07)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => dispatchCommand('GATE-01', 2, 'alarm_on', 'Test Alarm Relay')}
                      className="flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-900 hover:bg-amber-100"
                    >
                      <BellRing className="h-3.5 w-3.5" />
                      <span>Trigger Alarm (0x18)</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => dispatchCommand('GATE-01', 2, 'alarm_off', 'Silence Alarm Relay')}
                      className="flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-100"
                    >
                      <span>Silence Alarm</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => dispatchCommand('GATE-01', 0, 'restart', 'Remote Restart Controller')}
                      className="flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-800 hover:bg-rose-100"
                    >
                      <Power className="h-3.5 w-3.5" />
                      <span>Restart Board (0x05)</span>
                    </button>
                  </div>
                </div>

                {/* RS-485 Voice & LCD Broadcast Test */}
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                  <div className="text-xs font-bold uppercase text-slate-700 flex items-center gap-1.5">
                    <Volume2 className="h-4 w-4 text-pup-700" />
                    <span>RS-485 Voice & LCD Display Test (Max 40 chars)</span>
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      maxLength={40}
                      value={voiceMessage}
                      onChange={(e) => setVoiceMessage(e.target.value)}
                      placeholder="Voice / LCD prompt..."
                      className="flex-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold outline-none focus:border-pup-700"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        dispatchCommand('GATE-01', 0, 'lcd_voice', 'RS485 Voice Broadcast', {
                          voice: voiceMessage,
                        })
                      }
                      className="rounded-xl bg-pup-700 px-4 py-2 text-xs font-bold text-white hover:bg-pup-800 transition cursor-pointer"
                    >
                      Broadcast
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Requires RS-485 voice/LCD module connected to <code className="font-mono font-bold">485A (A+/B-)</code> at 9600 baud.
                  </p>
                </div>
              </div>

              {/* Command Queue & Packet Capture Diagnostics */}
              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 text-xs font-bold uppercase text-slate-700">
                    Recent Hardware Commands Queue
                  </div>
                  <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 text-xs">
                    {recentCommands.length > 0 ? (
                      recentCommands.map((c) => (
                        <div key={c.id} className="px-4 py-2.5 flex items-center justify-between gap-2">
                          <div>
                            <span className="font-mono font-bold text-slate-900">
                              {c.gateCode} • {String(c.commandType).toUpperCase()}
                            </span>
                            <div className="text-[11px] text-slate-500">
                              {c.note || c.source} • Relay {c.relayIndex}
                            </div>
                          </div>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                              c.status === 'acked'
                                ? 'bg-emerald-100 text-emerald-800'
                                : c.status === 'dispatched'
                                ? 'bg-blue-100 text-blue-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {c.status}
                          </span>
                        </div>
                      ))
                    ) : (
                      <div className="p-6 text-center text-slate-400">
                        No hardware commands queued yet. Trigger a scan or manual barrier open to view live dispatch logs.
                      </div>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 overflow-hidden">
                  <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 text-xs font-bold uppercase text-slate-700">
                    Live Controller Packet Capture Trace
                  </div>
                  <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 text-xs font-mono">
                    {packetTraces.length > 0 ? (
                      packetTraces.map((p) => (
                        <div key={p.id} className="px-4 py-2.5 space-y-1">
                          <div className="flex items-center justify-between">
                            <span
                              className={`font-bold ${
                                p.direction === 'tx' ? 'text-pup-700' : 'text-emerald-700'
                              }`}
                            >
                              [{p.direction.toUpperCase()} • {p.protocol.toUpperCase()}] {p.summary}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {new Date(p.timestamp).toLocaleTimeString()}
                            </span>
                          </div>
                          {p.payload && (
                            <div className="text-[10px] text-slate-500 truncate">{p.payload}</div>
                          )}
                        </div>
                      ))
                    ) : (
                      <div className="p-6 text-center text-slate-400 font-sans">
                        Waiting for incoming HTTP or TCP controller packets (`GetStatus` / `SearchCardAcs`).
                      </div>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'wiring' && (
            <div className="overflow-hidden rounded-xl border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 font-bold uppercase text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="p-3">Category</th>
                    <th className="p-3">Cloud Controller(Plus) Terminal</th>
                    <th className="p-3">PUP Barrier Function</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {HARDWARE_PINOUT.map((row) => (
                    <tr key={row.terminal} className="hover:bg-slate-50">
                      <td className="p-3 font-bold text-pup-800">{row.category}</td>
                      <td className="p-3 font-mono font-bold text-slate-900">{row.terminal}</td>
                      <td className="p-3 text-slate-600">{row.function}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {activeTab === 'config' && (
            <div className="space-y-4 text-xs text-slate-700">
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-1">
                <div className="font-bold text-amber-950">
                  Important Network Rule from Integration Guide:
                </div>
                <p className="text-amber-900 leading-relaxed">
                  The physical Cloud Controller board communicates via plain <strong>HTTP</strong> or binary{' '}
                  <strong>TCP/IP</strong> only (TLS/HTTPS is not supported on the board). On your campus PC, launch{' '}
                  <code className="rounded bg-amber-100 px-1.5 py-0.5 font-mono font-bold">
                    start-barrier-bridge.bat
                  </code>{' '}
                  so the board connects over LAN while the bridge syncs securely with{' '}
                  <code className="font-mono font-bold">{originHost}</code>.
                </p>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5">
                  <div className="font-bold text-slate-900 uppercase">
                    Option A: Controller Web Panel (`admin` / `888888`) — TCP Mode (Recommended)
                  </div>
                  <ul className="space-y-1.5 text-slate-600 list-disc pl-4">
                    <li>
                      Enable <strong>TCP Protocol</strong> and check <strong>&quot;Device as client&quot;</strong>.
                    </li>
                    <li>
                      <strong>Server IP:</strong> Your Guardhouse PC LAN IP (e.g. <code>192.168.0.100</code>)
                    </li>
                    <li>
                      <strong>Server Port:</strong> <code>8001</code> (or leave unchecked &amp; set{' '}
                      <code>CONTROLLER_IP</code> in <code>hardware-bridge/config.env</code> to connect to port{' '}
                      <code>8000</code>).
                    </li>
                    <li>Provides instant &lt;20ms webcam barcode &amp; manual override barrier actuation.</li>
                  </ul>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2.5">
                  <div className="font-bold text-slate-900 uppercase">
                    Option B: Controller Web Panel — LAN HTTP Mode (Port 8080 or 3000)
                  </div>
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-slate-200 px-3 py-2 font-mono">
                      <span className="truncate">Heartbeat URL: /data/Acs.aspx?method=GetStatus&amp;</span>
                      <button
                        type="button"
                        onClick={() => copyText('hb', '/data/Acs.aspx?method=GetStatus&')}
                        className="text-pup-700 hover:text-pup-900 shrink-0"
                      >
                        {copiedKey === 'hb' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                      </button>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-white border border-slate-200 px-3 py-2 font-mono">
                      <span className="truncate">Scan URL: /data/Acs.aspx?method=SearchCardAcs&amp;</span>
                      <button
                        type="button"
                        onClick={() => copyText('sc', '/data/Acs.aspx?method=SearchCardAcs&')}
                        className="text-pup-700 hover:text-pup-900 shrink-0"
                      >
                        {copiedKey === 'sc' ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <ManualOpenModal
          isOpen={modalOpen}
          onClose={() => setModalOpen(false)}
          gates={gates}
          defaultGateId={selectedGate?.id}
        />
      </div>
    </DashboardLayout>
  );
}
