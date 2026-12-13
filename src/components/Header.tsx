'use client';

import React from 'react';
import Link from 'next/link';
import { Menu, SquareActivity, Barcode, Camera, ScanLine } from 'lucide-react';
import { useGlobalScanner } from '@/components/GlobalScannerProvider';

interface HeaderProps {
  onMenuClick: () => void;
  title: string;
  subtitle?: string;
  onOpenGateModal?: () => void;
}

export default function Header({ onMenuClick, title, subtitle, onOpenGateModal }: HeaderProps) {
  const { scannerAllowed, scannerActive, entranceActive, exitActive, scanDirection, setScanDirection, usbStatus, queueLength, lastScan } =
    useGlobalScanner();
  const nextDirection = scanDirection === 'auto' ? 'entry' : scanDirection === 'entry' ? 'exit' : 'auto';
  const cams = (entranceActive ? 1 : 0) + (exitActive ? 1 : 0);

  return (
    <header className="glass sticky top-3 z-30 mx-4 mt-3 flex h-16 items-center justify-between gap-3 rounded-2xl px-4 lg:mx-6 lg:px-5">
      <div className="flex min-w-0 items-center gap-3">
        <button onClick={onMenuClick} className="glass-field rounded-xl p-2 text-slate-600 lg:hidden" aria-label="Open menu">
          <Menu className="h-5 w-5" />
        </button>
        <div className="min-w-0">
          <h1 className="truncate text-base font-bold text-slate-900 lg:text-lg">{title}</h1>
          {subtitle && <p className="hidden truncate text-xs text-slate-500 sm:block">{subtitle}</p>}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {scannerAllowed && (
          <>
            <button
              type="button"
              onClick={() => setScanDirection(nextDirection)}
              title={
                scanDirection === 'auto'
                  ? 'Auto: 1st scan = entry, next scan of the same barcode = exit. Click to force Entry.'
                  : `All scans go to ${scanDirection === 'exit' ? 'Exit (GATE-02)' : 'Entry (GATE-01)'}. Click to switch.`
              }
              className={`hidden items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition md:flex ${
                scanDirection === 'auto'
                  ? 'border-sky-400/40 bg-sky-400/15 text-sky-800 backdrop-blur-sm hover:bg-sky-400/25'
                  : scanDirection === 'exit'
                  ? 'border-rose-400/40 bg-rose-400/15 text-rose-800 backdrop-blur-sm hover:bg-rose-400/25'
                  : 'border-emerald-400/40 bg-emerald-400/15 text-emerald-800 backdrop-blur-sm hover:bg-emerald-400/25'
              }`}
            >
              <Barcode className="h-3.5 w-3.5" aria-hidden />
              {scanDirection === 'auto' ? 'Auto: Entry ⇄ Exit' : scanDirection === 'exit' ? 'Exit only (GATE-02)' : 'Entry only (GATE-01)'}
            </button>

            <Link
              href="/settings#scanner"
              title={
                scannerActive
                  ? `Scanner ready · USB ${usbStatus} · ${cams} camera(s)${lastScan ? ` · last: ${lastScan.value}` : ''}`
                  : 'Scanner disabled on this workstation'
              }
              className={`hidden items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium transition sm:flex ${
                !scannerActive
                  ? 'border-slate-900/10 bg-white/40 text-slate-500'
                  : 'border-emerald-400/40 bg-emerald-400/15 text-emerald-800 backdrop-blur-sm hover:bg-emerald-400/25'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${!scannerActive ? 'bg-slate-400' : queueLength > 0 ? 'animate-pulse bg-amber-500' : 'bg-emerald-500'}`} />
              {scannerActive ? (
                <>
                  <ScanLine className="h-3.5 w-3.5" aria-hidden />
                  {queueLength > 0 ? `Processing (${queueLength})` : 'Scanner ready'}
                  {cams > 0 && (
                    <span className="inline-flex items-center gap-0.5">
                      · <Camera className="h-3 w-3" aria-hidden /> {cams}
                    </span>
                  )}
                </>
              ) : (
                'Scanner off'
              )}
            </Link>
          </>
        )}

        {onOpenGateModal && (
          <button
            onClick={onOpenGateModal}
            className="flex items-center gap-1.5 rounded-xl bg-gradient-to-b from-pup-600 to-pup-800 px-3 py-2 text-xs font-semibold text-white shadow-md shadow-pup-900/25 ring-1 ring-inset ring-white/25 transition hover:brightness-110"
          >
            <SquareActivity className="h-3.5 w-3.5" aria-hidden />
            <span className="hidden sm:inline">Manual override</span>
            <span className="sm:hidden">Open</span>
          </button>
        )}
      </div>
    </header>
  );
}
