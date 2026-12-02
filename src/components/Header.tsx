'use client';

import React from 'react';
import { Menu, ShieldCheck, SquareActivity, Camera, Barcode } from 'lucide-react';
import Link from 'next/link';
import { useGlobalScanner } from '@/components/GlobalScannerProvider';

interface HeaderProps {
  onMenuClick: () => void;
  title: string;
  subtitle?: string;
  onOpenGateModal?: () => void;
}

export default function Header({
  onMenuClick,
  title,
  subtitle,
  onOpenGateModal,
}: HeaderProps) {
  const { entranceActive, exitActive, hidDirection, setHidDirection } = useGlobalScanner();

  const activeCameraCount = (entranceActive ? 1 : 0) + (exitActive ? 1 : 0);

  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200 bg-white/95 px-4 backdrop-blur-md lg:px-6">
      {/* Left: Mobile Toggle & Page Title */}
      <div className="flex items-center gap-3">
        <button
          onClick={onMenuClick}
          className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
        <div>
          <h1 className="text-base font-black text-slate-900 lg:text-lg">{title}</h1>
          {subtitle && <p className="text-xs text-slate-500 hidden sm:block">{subtitle}</p>}
        </div>
      </div>

      {/* Right: Global Auto-Scanner Status, USB Direction Toggle & Gate Controls */}
      <div className="flex items-center gap-2">
        {/* Global USB Gun Direction Toggle (Works on any page!) */}
        <button
          type="button"
          onClick={() => setHidDirection(hidDirection === 'entry' ? 'exit' : 'entry')}
          title="Active gate direction for USB handheld barcode scanner anywhere in the app"
          className={`hidden md:flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition cursor-pointer ${
            hidDirection === 'exit'
              ? 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
          }`}
        >
          <Barcode className="h-3.5 w-3.5" />
          <span>Auto-Gun: {hidDirection === 'exit' ? 'EXIT (GATE-02)' : 'ENTRY (GATE-01)'}</span>
        </button>

        {/* Live Background Camera Status Pill */}
        <Link
          href="/live"
          className={`hidden sm:flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold transition ${
            activeCameraCount > 0
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
              : 'border-amber-200 bg-amber-50 text-amber-800 hover:bg-amber-100'
          }`}
          title="Background Auto-Scanner Status (stays active across all pages)"
        >
          <span
            className={`h-2 w-2 rounded-full ${
              activeCameraCount > 0 ? 'bg-emerald-500 animate-ping' : 'bg-amber-500'
            }`}
          />
          <span>
            {activeCameraCount > 0
              ? `Auto-Scanner Live (${activeCameraCount} Cam)`
              : 'Auto-Scanner Ready'}
          </span>
        </Link>

        {onOpenGateModal && (
          <button
            onClick={onOpenGateModal}
            className="flex items-center gap-1.5 rounded-xl bg-pup-700 px-3 py-2 text-xs font-bold text-white shadow-sm hover:bg-pup-800 transition cursor-pointer"
          >
            <SquareActivity className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Manual Gate Override</span>
            <span className="sm:hidden">Open</span>
          </button>
        )}

        <Link
          href="/live"
          className="rounded-xl border border-slate-200 p-2 text-slate-600 hover:bg-slate-100"
          title="Live Scanner Console"
        >
          {activeCameraCount > 0 ? (
            <Camera className="h-4 w-4 text-emerald-600" />
          ) : (
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
          )}
        </Link>
      </div>
    </header>
  );
}
