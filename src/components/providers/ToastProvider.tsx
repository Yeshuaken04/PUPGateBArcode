'use client';

import React, { createContext, useCallback, useContext, useRef, useState } from 'react';
import { CheckCircle2, AlertTriangle, XCircle, Info, X } from 'lucide-react';

type ToastKind = 'success' | 'error' | 'warning' | 'info';
interface Toast {
  id: number;
  kind: ToastKind;
  title: string;
  message?: string;
}

interface ToastApi {
  notify: (kind: ToastKind, title: string, message?: string) => void;
  success: (title: string, message?: string) => void;
  error: (title: string, message?: string) => void;
  warning: (title: string, message?: string) => void;
  info: (title: string, message?: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}

const STYLES: Record<ToastKind, { ring: string; icon: React.ReactNode }> = {
  success: { ring: 'border-l-emerald-500', icon: <CheckCircle2 className="h-5 w-5 text-emerald-600" aria-hidden /> },
  error: { ring: 'border-l-rose-500', icon: <XCircle className="h-5 w-5 text-rose-600" aria-hidden /> },
  warning: { ring: 'border-l-amber-500', icon: <AlertTriangle className="h-5 w-5 text-amber-600" aria-hidden /> },
  info: { ring: 'border-l-slate-400', icon: <Info className="h-5 w-5 text-slate-600" aria-hidden /> },
};

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const notify = useCallback(
    (kind: ToastKind, title: string, message?: string) => {
      const id = nextId.current++;
      setToasts((t) => [...t.slice(-3), { id, kind, title, message }]);
      setTimeout(() => dismiss(id), kind === 'error' ? 8000 : 4500);
    },
    [dismiss]
  );

  const api = React.useMemo<ToastApi>(
    () => ({
      notify,
      success: (t, m) => notify('success', t, m),
      error: (t, m) => notify('error', t, m),
      warning: (t, m) => notify('warning', t, m),
      info: (t, m) => notify('info', t, m),
    }),
    [notify]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed left-1/2 top-4 z-[70] flex w-full max-w-sm -translate-x-1/2 flex-col gap-2 px-4" aria-live="polite" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={`pointer-events-auto glass-strong flex items-start gap-3 rounded-2xl border-l-4 p-3.5 ${STYLES[t.kind].ring}`}>
            <span className="mt-0.5 shrink-0">{STYLES[t.kind].icon}</span>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-slate-900">{t.title}</p>
              {t.message && <p className="mt-0.5 text-xs text-slate-600 break-words">{t.message}</p>}
            </div>
            <button onClick={() => dismiss(t.id)} className="rounded p-0.5 text-slate-500 hover:text-slate-800" aria-label="Dismiss notification">
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
