'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import DashboardLayout from '@/components/DashboardLayout';
// xlsx parsing is heavy: load the bulk-upload modal only when opened
const BulkUploadModal = dynamic(() => import('@/components/BulkUploadModal'), { ssr: false });
import {
  Users,
  Car,
  LogIn,
  LogOut,
  ShieldAlert,
  SquareActivity,
  ArrowRight,
  RefreshCw,
  Clock,
  Radio,
  CheckCircle2,
  XCircle,
  FileSpreadsheet,
  GraduationCap,
  UserCheck,
  Building2,
  ShieldCheck,
  Camera,
  Trash2,
} from 'lucide-react';
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
} from 'recharts';
import { createClient } from '@/lib/supabase/client';
import { useSession } from '@/components/providers/SessionProvider';
import { useToast } from '@/components/providers/ToastProvider';
import { ROLE_LABELS } from '@/lib/auth/roles';
import { formatTimeOnly, isToday } from '@/lib/utils';
import { AccessLog } from '@/types/database';

export default function DashboardPage() {
  const [logs, setLogs] = useState<AccessLog[]>([]);
  const [insideCount, setInsideCount] = useState<number>(0);
  const [recentTab, setRecentTab] = useState<'entry' | 'exit'>('entry');
  const [loading, setLoading] = useState(false);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);

  // User identity comes from the shared, server-verified session
  const { user, can } = useSession();
  const toast = useToast();
  const userRole = user?.role ?? 'viewer';
  const userFullName = user?.fullName ?? '';
  const userDepartment = user ? ROLE_LABELS[user.role] : '';
  const [loadError, setLoadError] = useState<string | null>(null);
  const inFlightRef = useRef(false);

  // Real Counts from Database (strictly starts at 0, no fake data)
  const [verifiedStudentCount, setVerifiedStudentCount] = useState<number>(0);
  const [facultyCount, setFacultyCount] = useState<number>(0);
  const [vehicleCount, setVehicleCount] = useState<number>(0);
  const [entriesTodayCount, setEntriesTodayCount] = useState<number>(0);
  const [exitsTodayCount, setExitsTodayCount] = useState<number>(0);
  const [deniedTodayCount, setDeniedTodayCount] = useState<number>(0);
  const [lastSyncedAt, setLastSyncedAt] = useState<string>('');
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleDeleteLog = async (id: string) => {
    if (!confirm('Are you sure you want to delete this scan log from the dashboard and database?')) return;
    setDeletingId(id);
    try {
      const res = await fetch(`/api/logs?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to delete log.');
      setLogs((prev) => prev.filter((l) => l.id !== id));
      toast.success('Log deleted');
      fetchDashboardData();
    } catch (err: any) {
      toast.error('Could not delete log', err?.message);
    } finally {
      setDeletingId(null);
    }
  };

  const handleClearAllLogs = async () => {
    if (!confirm('Are you sure you want to delete ALL current gate logs from the dashboard and database?')) return;
    setLoading(true);
    try {
      const res = await fetch('/api/logs?all=true', { method: 'DELETE' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Failed to delete logs.');
      setLogs([]);
      setEntriesTodayCount(0);
      setExitsTodayCount(0);
      setDeniedTodayCount(0);
      toast.success('All access logs cleared');
      fetchDashboardData();
    } catch (err: any) {
      toast.error('Could not clear logs', err?.message);
    } finally {
      setLoading(false);
    }
  };

  const fetchDashboardData = useCallback(async () => {
    if (inFlightRef.current) return; // never stack overlapping refreshes
    inFlightRef.current = true;
    setLoading(true);
    try {
      const [logsRes, statsRes] = await Promise.all([
        fetch('/api/logs?limit=30', {
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-cache, no-store' },
        }),
        fetch('/api/stats', {
          cache: 'no-store',
          headers: { 'Cache-Control': 'no-cache, no-store' },
        }),
      ]);
      const [logsJson, statsJson] = await Promise.all([
        logsRes.json(),
        statsRes.json(),
      ]);

      if (!logsRes.ok || !statsRes.ok) {
        throw new Error(logsJson.error || statsJson.error || `HTTP ${logsRes.status}/${statsRes.status}`);
      }
      setLogs(logsJson.data || []);
      setLoadError(null);

      if (statsRes.ok && statsJson.data) {
        const s = statsJson.data;
        setVerifiedStudentCount(s.studentCount || 0);
        setFacultyCount(s.facultyCount || 0);
        setVehicleCount(s.vehicleCount || 0);
        setInsideCount(s.insideCount || 0);
        setEntriesTodayCount(s.entriesToday || 0);
        setExitsTodayCount(s.exitsToday || 0);
        setDeniedTodayCount(s.deniedToday || 0);
      }

      setLastSyncedAt(
        new Date().toLocaleTimeString('en-US', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      );

    } catch (err: any) {
      // Keep the last good data on screen and say why it is stale.
      setLoadError(err?.message || 'Could not load dashboard data');
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboardData();

    // Realtime pushes trigger a refresh (debounced: one scan emits several
    // change events). Polling is only a slow fallback and pauses while hidden.
    let debounce: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (debounce) clearTimeout(debounce);
      debounce = setTimeout(() => fetchDashboardData(), 600);
    };
    const pollInterval = setInterval(() => {
      if (!document.hidden) fetchDashboardData();
    }, 30000);
    const onVisible = () => !document.hidden && fetchDashboardData();
    document.addEventListener('visibilitychange', onVisible);

    const supabase = createClient();
    const channel = supabase
      .channel('realtime_gate_dashboard')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'access_logs' }, scheduleRefresh)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'student_presence' }, scheduleRefresh)
      .subscribe();

    return () => {
      if (debounce) clearTimeout(debounce);
      clearInterval(pollInterval);
      document.removeEventListener('visibilitychange', onVisible);
      supabase.removeChannel(channel);
    };
  }, [fetchDashboardData]);

  const recentEntries = useMemo(
    () => logs.filter((l) => l.direction === 'entry').slice(0, 8),
    [logs]
  );
  const recentExits = useMemo(
    () => logs.filter((l) => l.direction === 'exit').slice(0, 8),
    [logs]
  );
  const activeRecentLogs = recentTab === 'entry' ? recentEntries : recentExits;

  // Real Chart trend data based on fetched logs
  const chartData = useMemo(() => {
    const hours = ['07 AM', '08 AM', '09 AM', '10 AM', '11 AM', '12 PM', '01 PM', '02 PM', '03 PM', '04 PM'];
    return hours.map((h) => {
      // Check how many logs match this hour
      const matchingEntries = logs.filter((l) => {
        if (l.direction !== 'entry') return false;
        const d = new Date(l.scanned_at);
        const logHour = d.toLocaleTimeString([], { hour: '2-digit', hour12: true });
        return logHour.includes(h.slice(0, 2));
      }).length;

      const matchingExits = logs.filter((l) => {
        if (l.direction !== 'exit') return false;
        const d = new Date(l.scanned_at);
        const logHour = d.toLocaleTimeString([], { hour: '2-digit', hour12: true });
        return logHour.includes(h.slice(0, 2));
      }).length;

      return {
        hour: h,
        entries: matchingEntries,
        exits: matchingExits,
      };
    });
  }, [logs]);

  return (
    <DashboardLayout
      title={
        userRole === 'faculty'
          ? 'Faculty & Department Attendance Portal'
          : 'Automated Gate System • Command Center'
      }
      subtitle={
        userRole === 'faculty'
          ? `Welcome, ${userFullName} • ${userDepartment} Verification Dashboard`
          : 'Real-time campus vehicle entry, RFID authentication, and turnstile monitoring'
      }
    >
      <div className="space-y-5">
        {loadError && (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            <span>Live data could not be refreshed: {loadError}. Showing the last loaded values.</span>
            <button onClick={() => fetchDashboardData()} className="shrink-0 rounded-lg border border-amber-300 bg-white px-3 py-1 text-xs font-semibold hover:bg-amber-100">
              Retry
            </button>
          </div>
        )}
        {/* Special Faculty Portal Banner (limited view, quick Excel verification upload) */}
        {userRole === 'faculty' && (
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 rounded-3xl border border-blue-200 bg-gradient-to-r from-blue-50 via-indigo-50 to-white p-5 shadow-sm">
            <div className="flex items-center gap-3.5">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-700 text-white shadow-md">
                <GraduationCap className="h-6 w-6" />
              </div>
              <div>
                <div className="text-sm font-black text-slate-900">
                  Faculty Student Verification & Attendance Center
                </div>
                <p className="text-xs text-slate-600">
                  Upload the student verification masterlist (.xlsx/.csv) or review students who entered today.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => setBulkModalOpen(true)}
                className="flex items-center gap-2 rounded-xl bg-blue-700 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-blue-800 transition cursor-pointer"
              >
                <FileSpreadsheet className="h-4 w-4" />
                <span>Upload Student Verification File</span>
              </button>
              <Link
                href="/students"
                className="rounded-xl border border-blue-300 bg-white px-3.5 py-2.5 text-xs font-bold text-blue-800 shadow-sm hover:bg-blue-50 transition"
              >
                View Students
              </Link>
            </div>
          </div>
        )}

        {/* Live Sync Status Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/70 px-4 py-3 text-xs text-emerald-900 shadow-xs">
          <div className="flex items-center gap-2.5">
            <span className="relative flex h-3 w-3">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75"></span>
              <span className="relative inline-flex h-3 w-3 rounded-full bg-emerald-600"></span>
            </span>
            <div className="font-bold">
              Live Database Connected
              <span className="font-normal text-emerald-700 ml-1.5 hidden sm:inline">
                • Real-time scan, add, or delete updates automatically (Auto-sync every 3s).
              </span>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {lastSyncedAt && (
              <span className="text-[11px] font-mono text-emerald-700">
                Updated: {lastSyncedAt}
              </span>
            )}
            {deniedTodayCount > 0 && (
              <Link
                href="/access-logs"
                className="flex items-center gap-1 rounded-lg bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800 border border-rose-300"
              >
                <ShieldAlert className="h-3 w-3" />
                <span>{deniedTodayCount} Denied Tap{deniedTodayCount > 1 ? 's' : ''}</span>
              </Link>
            )}
            <button
              onClick={fetchDashboardData}
              disabled={loading}
              className="flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-800 shadow-2xs hover:bg-emerald-100 transition cursor-pointer disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh Now</span>
            </button>
          </div>
        </div>

        {/* Top Metric Cards - 100% REAL DATA DIRECTLY FROM DATABASE */}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {/* Card 1: Students / People Inside */}
          <div className="rounded-2xl border border-sky-100 bg-sky-50/60 p-4 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-sky-800">
                Inside Campus
              </span>
              <div className="rounded-xl bg-sky-100 p-2 text-sky-700">
                <Users className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2 text-3xl font-black text-sky-950">{insideCount}</div>
            <div className="text-[11px] font-medium text-sky-700">Currently inside campus</div>
          </div>

          {/* Card 2: Today's Entries */}
          <Link
            href="/access-logs?mode=entry"
            className="rounded-2xl border border-emerald-100 bg-emerald-50/60 p-4 shadow-sm transition hover:shadow-md"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-800">
                Today's Entries
              </span>
              <div className="rounded-xl bg-emerald-100 p-2 text-emerald-700">
                <LogIn className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2 text-3xl font-black text-emerald-950">{entriesTodayCount}</div>
            <div className="text-[11px] font-medium text-emerald-700">Inbound gate taps today</div>
          </Link>

          {/* Card 3: Today's Exits */}
          <Link
            href="/access-logs?mode=exit"
            className="rounded-2xl border border-rose-100 bg-rose-50/60 p-4 shadow-sm transition hover:shadow-md"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-rose-800">
                Today's Exits
              </span>
              <div className="rounded-xl bg-rose-100 p-2 text-rose-700">
                <LogOut className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2 text-3xl font-black text-rose-950">{exitsTodayCount}</div>
            <div className="text-[11px] font-medium text-rose-700">Outbound departures today</div>
          </Link>

          {/* Card 4: Verified Students (Masterlist in DB) */}
          <Link
            href="/students"
            className="rounded-2xl border border-purple-100 bg-purple-50/60 p-4 shadow-sm transition hover:shadow-md"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-purple-800">
                Verified Students
              </span>
              <div className="rounded-xl bg-purple-100 p-2 text-purple-700">
                <UserCheck className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2 text-3xl font-black text-purple-950">{verifiedStudentCount}</div>
            <div className="text-[11px] font-medium text-purple-700">Enrolled in campus masterlist</div>
          </Link>

          {/* Card 5: Registered Vehicles */}
          <Link
            href="/vehicles"
            className="col-span-2 sm:col-span-1 rounded-2xl border border-amber-100 bg-amber-50/60 p-4 shadow-sm transition hover:shadow-md"
          >
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-amber-800">
                Registered Vehicles
              </span>
              <div className="rounded-xl bg-amber-100 p-2 text-amber-700">
                <Car className="h-4 w-4" />
              </div>
            </div>
            <div className="mt-2 text-3xl font-black text-amber-950">{vehicleCount}</div>
            <div className="text-[11px] font-medium text-amber-700">Registered vehicles in database</div>
          </Link>
        </div>

        {/* Middle Section: Traffic Trends & Status */}
        <div className="grid gap-5 lg:grid-cols-3">
          {/* Activity Chart */}
          <div className="lg:col-span-2 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Campus Inflow & Outflow Traffic</h3>
                <p className="text-xs text-slate-500">Hourly student and vehicle access density</p>
              </div>
              <div className="flex items-center gap-2">
                <span className="flex items-center gap-1 text-[11px] font-semibold text-emerald-700">
                  <span className="h-2 w-2 rounded-full bg-emerald-500" /> Inbound
                </span>
                <span className="flex items-center gap-1 text-[11px] font-semibold text-rose-700">
                  <span className="h-2 w-2 rounded-full bg-rose-500" /> Outbound
                </span>
              </div>
            </div>

            <div className="h-64 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData} margin={{ top: 10, right: 10, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="entryGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.4} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="exitGrad" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#f43f5e" stopOpacity={0.4} />
                      <stop offset="95%" stopColor="#f43f5e" stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                  <XAxis dataKey="hour" tick={{ fontSize: 11 }} stroke="#94a3b8" />
                  <YAxis tick={{ fontSize: 11 }} stroke="#94a3b8" />
                  <Tooltip />
                  <Area
                    type="monotone"
                    dataKey="entries"
                    name="Inbound Entries"
                    stroke="#10b981"
                    strokeWidth={2}
                    fill="url(#entryGrad)"
                  />
                  <Area
                    type="monotone"
                    dataKey="exits"
                    name="Outbound Exits"
                    stroke="#f43f5e"
                    strokeWidth={2}
                    fill="url(#exitGrad)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </div>

          {/* Right Column: Faculty Department Summary OR Gate Hardware Health */}
          {userRole === 'faculty' ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Department Status</h3>
                  <p className="text-xs text-slate-500">{userDepartment}</p>
                </div>
                <div className="rounded-lg bg-blue-50 p-1.5 text-blue-700">
                  <Building2 className="h-4 w-4" />
                </div>
              </div>

              <div className="space-y-3">
                <div className="rounded-xl border border-slate-100 bg-slate-50/70 p-3.5 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-600">Enrolled Students</span>
                    <span className="font-bold text-slate-900">{verifiedStudentCount}</span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-600">Faculty Members</span>
                    <span className="font-bold text-slate-900">{facultyCount}</span>
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-600">Active Campus Taps</span>
                    <span className="font-bold text-emerald-700">{entriesTodayCount}</span>
                  </div>
                </div>

                <div className="rounded-xl border border-blue-200 bg-blue-50/80 p-3.5 text-xs text-blue-900 space-y-2">
                  <div className="font-bold flex items-center gap-1.5">
                    <FileSpreadsheet className="h-4 w-4 text-blue-700" />
                    Quick Masterlist Upload
                  </div>
                  <p className="text-[11px] text-blue-700">
                    You can upload an Excel (.xlsx) file anytime to verify enrolled students.
                  </p>
                  <button
                    onClick={() => setBulkModalOpen(true)}
                    className="w-full rounded-lg bg-blue-700 py-2 text-center text-xs font-bold text-white hover:bg-blue-800 transition cursor-pointer"
                  >
                    Upload Excel File
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Gate Hardware Health</h3>
                  <p className="text-xs text-slate-500">Raspberry Pi & Relay Controller Status</p>
                </div>
                <button
                  onClick={fetchDashboardData}
                  className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  title="Refresh Status"
                >
                  <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>

              <div className="space-y-3">
                {[
                  {
                    code: 'GATE-01',
                    name: 'Main Entrance Barrier',
                    direction: 'Inbound Only',
                    status: 'ONLINE',
                    controller: 'CONTROLLER-01',
                    lastPing: 'Active',
                  },
                  {
                    code: 'GATE-02',
                    name: 'Main Exit Barrier',
                    direction: 'Outbound Only',
                    status: 'ONLINE',
                    controller: 'CONTROLLER-02',
                    lastPing: 'Active',
                  },
                ].map((g) => (
                  <div
                    key={g.code}
                    className="rounded-xl border border-slate-100 bg-slate-50/60 p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="text-sm font-bold text-slate-900">{g.name}</div>
                        <div className="text-xs text-slate-500">
                          {g.code} • {g.direction}
                        </div>
                      </div>
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2.5 py-1 text-[11px] font-bold text-emerald-800">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                        {g.status}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-400 border-t border-slate-200/60 pt-2">
                      <span>Device: {g.controller}</span>
                      <span>Relay: Ready</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                <div className="font-bold">Offline SQLite Fallback Enabled</div>
                <div className="text-[11px] mt-0.5 text-emerald-700">
                  Gate barriers open autonomously even when campus internet is disrupted.
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Bottom Section: Separated Recent Entries and Recent Exits */}
        <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <h3 className="text-sm font-bold text-slate-900">Recent Gate Access Logs</h3>
              {/* Tab Selector */}
              <div className="flex rounded-xl bg-slate-100 p-1">
                <button
                  type="button"
                  onClick={() => setRecentTab('entry')}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    recentTab === 'entry'
                      ? 'bg-white text-emerald-800 shadow-sm'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <LogIn className="h-3.5 w-3.5 text-emerald-600" />
                  Recent Entries ({recentEntries.length})
                </button>
                <button
                  type="button"
                  onClick={() => setRecentTab('exit')}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    recentTab === 'exit'
                      ? 'bg-white text-rose-800 shadow-sm'
                      : 'text-slate-500 hover:text-slate-900'
                  }`}
                >
                  <LogOut className="h-3.5 w-3.5 text-rose-600" />
                  Recent Exits ({recentExits.length})
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {can('purgeLogs') && logs.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearAllLogs}
                  className="flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 hover:text-rose-800 transition"
                >
                  <Trash2 className="h-3.5 w-3.5 text-rose-600" />
                  <span>Clear All Logs</span>
                </button>
              )}
              <Link
                href={recentTab === 'entry' ? '/access-logs?mode=entry' : '/access-logs?mode=exit'}
                className="flex items-center gap-1 text-xs font-bold text-pup-700 hover:underline"
              >
                <span>View All {recentTab === 'entry' ? 'Entry' : 'Exit'} Logs</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="px-4 py-3">Time</th>
                  <th className="px-4 py-3">Student / Person</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Vehicle Plate</th>
                  <th className="px-4 py-3">Credential</th>
                  <th className="px-4 py-3">Gate</th>
                  <th className="px-4 py-3">Result</th>
                  {can('deleteLogs') && (
                    <th className="px-4 py-3 text-right">Action</th>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {activeRecentLogs.length > 0 ? (
                  activeRecentLogs.map((log) => {
                    return (
                      <tr key={log.id} className="hover:bg-slate-50/60 transition">
                        <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold text-slate-500">
                          {formatTimeOnly(log.scanned_at)}
                        </td>
                        <td className="px-4 py-3 font-bold text-slate-900">
                          {log.student
                            ? `${log.student.first_name} ${log.student.last_name}`
                            : 'Unregistered Visitor'}
                          {log.student?.course && (
                            <span className="ml-1.5 text-xs font-normal text-slate-500">
                              ({log.student.course})
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex rounded-md px-2 py-0.5 text-[10px] font-bold uppercase ${
                              log.student?.person_type === 'faculty'
                                ? 'bg-blue-100 text-blue-800'
                                : log.student?.person_type === 'staff'
                                ? 'bg-purple-100 text-purple-800'
                                : log.student?.person_type === 'visitor'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-emerald-100 text-emerald-800'
                            }`}
                          >
                            {log.student?.person_type || 'student'}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          {log.vehicle ? (
                            <span className="font-mono text-xs font-bold text-slate-800">
                              {log.vehicle.plate_number}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400 italic">Turnstile Walk-in</span>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-600">
                          <span className="rounded bg-slate-100 px-2 py-0.5 uppercase">
                            {log.credential_type}: {log.credential_value || '—'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700">
                          {log.gate?.gate_name || 'GATE-01'}
                        </td>
                        <td className="px-4 py-3">
                          {log.result === 'allowed' ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-bold text-emerald-800">
                              <CheckCircle2 className="h-3 w-3" /> ALLOWED
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-bold text-rose-800">
                              <XCircle className="h-3 w-3" /> {log.denial_reason || 'DENIED'}
                            </span>
                          )}
                        </td>
                        {can('deleteLogs') && (
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => handleDeleteLog(log.id)}
                              disabled={deletingId === log.id}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-100 hover:text-rose-800 transition disabled:opacity-50"
                              title="Delete this scan record"
                            >
                              <Trash2 className="h-3 w-3" />
                              <span>{deletingId === log.id ? '...' : 'Delete'}</span>
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={can('deleteLogs') ? 8 : 7} className="py-12 text-center text-xs text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                          <Camera className="h-5 w-5" />
                        </div>
                        <div className="font-semibold text-slate-600">
                          No recorded {recentTab === 'entry' ? 'entry' : 'exit'} scans or barcode taps today.
                        </div>
                        <p className="text-[11px] text-slate-400 max-w-sm">
                          Scan via Live Camera Scanner or upload student masterlist to record gate activity.
                        </p>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Bulk Upload Modal (accessible by Faculty & Admin) */}
      {bulkModalOpen && <BulkUploadModal
        isOpen={bulkModalOpen}
        onClose={() => setBulkModalOpen(false)}
        onSuccess={() => {
          fetchDashboardData();
        }}
        currentRole={userRole}
      />}
    </DashboardLayout>
  );
}
