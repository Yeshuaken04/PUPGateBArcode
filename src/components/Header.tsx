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
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-4 backdrop-blur lg:px-6">
      <div className="flex min-w-0 items-center gap-3">
        <button onClick={onMenuClick} className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 lg:hidden" aria-label="Open menu">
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
                  ? 'border-sky-200 bg-sky-50 text-sky-800 hover:bg-sky-100'
                  : scanDirection === 'exit'
                  ? 'border-rose-200 bg-rose-50 text-rose-800 hover:bg-rose-100'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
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
                  ? 'border-slate-200 bg-slate-50 text-slate-500'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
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
            className="flex items-center gap-1.5 rounded-lg bg-pup-700 px-3 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-pup-800"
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
