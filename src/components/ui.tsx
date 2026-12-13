import React from 'react';
import { cn } from '@/lib/utils';

/* Small, consistent UI primitives shared by pages. Tailwind only, no extra deps. */

export function Card({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cn('glass rounded-2xl', className)} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({ title, description, actions }: { title: React.ReactNode; description?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-900/[0.07] px-5 py-4">
      <div className="min-w-0">
        <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-slate-500">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'ghost';
const VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-gradient-to-b from-pup-600 to-pup-800 text-white shadow-md shadow-pup-900/25 ring-1 ring-inset ring-white/25 hover:brightness-110',
  secondary: 'glass-field text-slate-700 hover:text-slate-900',
  danger: 'bg-gradient-to-b from-rose-500 to-rose-700 text-white shadow-md shadow-rose-900/25 ring-1 ring-inset ring-white/25 hover:brightness-110',
  ghost: 'text-slate-600 hover:bg-white/60',
};

export function Button({
  variant = 'primary',
  size = 'md',
  className,
  loading,
  children,
  disabled,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: 'sm' | 'md'; loading?: boolean }) {
  return (
    <button
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-xl font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-pup-500 focus-visible:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'px-2.5 py-1.5 text-xs' : 'px-3.5 py-2 text-sm',
        VARIANTS[variant],
        className
      )}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading && <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-r-transparent" aria-hidden />}
      {children}
    </button>
  );
}

const BADGE: Record<string, string> = {
  green: 'bg-emerald-400/15 text-emerald-800 ring-emerald-500/25 backdrop-blur-sm',
  red: 'bg-rose-400/15 text-rose-800 ring-rose-500/25 backdrop-blur-sm',
  amber: 'bg-amber-400/20 text-amber-900 ring-amber-500/25 backdrop-blur-sm',
  slate: 'bg-white/55 text-slate-700 ring-slate-900/10 backdrop-blur-sm',
  brand: 'bg-pup-500/10 text-pup-800 ring-pup-500/25 backdrop-blur-sm',
  blue: 'bg-sky-400/15 text-sky-800 ring-sky-500/25 backdrop-blur-sm',
};

export function Badge({ tone = 'slate', children, className }: { tone?: keyof typeof BADGE; children: React.ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset', BADGE[tone], className)}>
      {children}
    </span>
  );
}

export function EmptyState({ icon, title, message, action }: { icon?: React.ReactNode; title: string; message?: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
      {icon && <div className="mb-3 text-slate-300">{icon}</div>}
      <p className="text-sm font-semibold text-slate-700">{title}</p>
      {message && <p className="mt-1 max-w-sm text-xs text-slate-500">{message}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function Field({ label, htmlFor, hint, error, children }: { label: string; htmlFor: string; hint?: string; error?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1 block text-xs font-semibold text-slate-700">
        {label}
      </label>
      {children}
      {error ? <p className="mt-1 text-xs text-rose-600">{error}</p> : hint ? <p className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

export const inputClass =
  'glass-field w-full rounded-xl px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 outline-none focus:ring-4 focus:ring-pup-500/15';

export function Toggle({ id, checked, onChange, label, description, disabled }: { id: string; checked: boolean; onChange: (v: boolean) => void; label: string; description?: string; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div>
        <label htmlFor={id} className="text-sm font-medium text-slate-900">
          {label}
        </label>
        {description && <p className="text-xs text-slate-500">{description}</p>}
      </div>
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition focus:outline-none focus-visible:ring-2 focus-visible:ring-pup-500 disabled:opacity-50',
          checked ? 'bg-emerald-500/90 shadow-inner shadow-emerald-900/20' : 'bg-slate-900/15 shadow-inner'
        )}
      >
        <span className={cn('inline-block h-5 w-5 transform rounded-full bg-white shadow-md ring-1 ring-black/5 transition', checked ? 'translate-x-5' : 'translate-x-0.5')} />
      </button>
    </div>
  );
}

export function StatTile({ label, value, hint, tone = 'slate' }: { label: string; value: React.ReactNode; hint?: string; tone?: 'slate' | 'green' | 'red' | 'amber' }) {
  const color = { slate: 'text-slate-900', green: 'text-emerald-700', red: 'text-rose-700', amber: 'text-amber-700' }[tone];
  return (
    <Card className="p-4">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className={cn('mt-1 text-2xl font-bold tabular-nums', color)}>{value}</p>
      {hint && <p className="mt-0.5 text-[11px] text-slate-500">{hint}</p>}
    </Card>
  );
}
