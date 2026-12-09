'use client';

import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LockKeyhole,
  RefreshCw,
  ScanLine,
  ShieldCheck,
  TriangleAlert,
  UserRound,
  Wifi,
} from 'lucide-react';
import { createClient } from '@/lib/supabase/client';

/** Only allow same-site relative redirects (prevents open-redirect phishing). */
function safeRedirect(target: string | null): string {
  if (!target || !target.startsWith('/') || target.startsWith('//') || target.startsWith('/\\') || target.startsWith('/login')) {
    return '/dashboard';
  }
  return target;
}

type SystemStatus = 'checking' | 'online' | 'degraded' | 'offline';

const FEATURES = [
  { icon: ScanLine, label: 'Live barcode & camera scanning' },
  { icon: Wifi, label: 'RFID and sticker gate passes' },
  { icon: ShieldCheck, label: 'Role-based, server-enforced access' },
  { icon: RefreshCw, label: 'Offline gate sync & barrier control' },
];

/** Fine film grain so the glass reads as frosted, not flat. */
const NOISE =
  "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")";

const inputClass =
  'glass-input w-full rounded-2xl border border-white/15 bg-white/[0.06] py-3.5 pl-11 text-sm font-medium text-white placeholder:text-white/35 outline-none transition duration-200 hover:border-white/25 focus:border-amber-300/60 focus:bg-white/[0.10] focus:ring-4 focus:ring-amber-300/15';

export default function LoginPage() {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [system, setSystem] = useState<SystemStatus>('checking');

  // Real service status from the public health probe (no data, coarse status only).
  useEffect(() => {
    let cancelled = false;
    fetch('/api/health', { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!cancelled) setSystem(res.ok && body?.status === 'ok' ? 'online' : 'degraded');
      })
      .catch(() => {
        if (!cancelled) setSystem('offline');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const fail = (message: string) => {
    setError(message);
    setShaking(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanUser = username.trim().toLowerCase();
    if (!cleanUser || !password) {
      fail('Please enter your username or email and password.');
      return;
    }

    setBusy(true);
    try {
      const supabase = createClient();
      const email = cleanUser.includes('@') ? cleanUser : `${cleanUser}@pup.edu.ph`;
      const { error: authError } = await supabase.auth.signInWithPassword({ email, password });

      if (authError) {
        fail(
          /fetch|network/i.test(authError.message)
            ? 'Cannot reach the authentication server. Check your internet connection.'
            : 'Invalid username or password.'
        );
        return;
      }

      // Server-verified role/status check (also rejects deactivated accounts)
      const me = await fetch('/api/me', { cache: 'no-store' });
      if (!me.ok) {
        await supabase.auth.signOut();
        fail(
          me.status === 401
            ? 'This account is deactivated or has no assigned role. Contact a system administrator.'
            : 'Signed in, but your profile could not be loaded. Please try again.'
        );
        return;
      }

      const params = new URLSearchParams(window.location.search);
      // Full navigation so every provider initialises with the new session
      window.location.assign(safeRedirect(params.get('redirectTo')));
    } catch (err: any) {
      fail(err?.message || 'Login failed. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const trackCapsLock = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (typeof e.getModifierState === 'function') setCapsLock(e.getModifierState('CapsLock'));
  };

  const statusView = {
    checking: { dot: 'bg-white/50', ping: false, text: 'Checking system status…' },
    online: { dot: 'bg-emerald-400', ping: true, text: 'All systems operational' },
    degraded: { dot: 'bg-amber-400', ping: false, text: 'Database unreachable — sign-in may fail' },
    offline: { dot: 'bg-rose-400', ping: false, text: 'You appear to be offline' },
  }[system];

  return (
    <main className="relative min-h-screen overflow-hidden bg-[#12020a] text-white">
      {/* ---------- Backdrop ---------- */}
      <div aria-hidden className="pointer-events-none absolute inset-0">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top_left,#5c0717_0%,#2a040d_45%,#0b0106_100%)]" />

        {/* Drifting light — gives the glass something to refract */}
        <div className="absolute -left-40 -top-40 h-[40rem] w-[40rem] rounded-full bg-pup-600/55 blur-[130px] will-change-transform motion-safe:animate-blob" />
        <div className="absolute -bottom-48 right-[-8rem] h-[34rem] w-[34rem] rounded-full bg-amber-500/25 blur-[130px] will-change-transform motion-safe:animate-blob [animation-delay:-7s]" />
        <div className="absolute right-[18%] top-[22%] h-[26rem] w-[26rem] rounded-full bg-rose-500/30 blur-[120px] will-change-transform motion-safe:animate-blob [animation-delay:-14s]" />

        {/* Faint grid, fading out toward the edges */}
        <div
          className="absolute inset-0 opacity-[0.07] [mask-image:radial-gradient(ellipse_at_center,black_35%,transparent_75%)]"
          style={{
            backgroundImage:
              'linear-gradient(rgba(255,255,255,0.9) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.9) 1px, transparent 1px)',
            backgroundSize: '56px 56px',
          }}
        />

        {/* Oversized seal watermark */}
        <img
          src="/logo200.svg"
          alt=""
          className="absolute -left-24 bottom-[-6rem] hidden w-[34rem] opacity-[0.05] lg:block"
        />

        <div className="absolute inset-0 opacity-[0.08] mix-blend-overlay" style={{ backgroundImage: NOISE }} />
      </div>

      {/* ---------- Content ---------- */}
      <div className="relative z-10 mx-auto grid min-h-screen w-full max-w-6xl items-center gap-12 px-5 py-10 sm:px-8 lg:grid-cols-[1.1fr_1fr] lg:gap-16">
        {/* Brand side (desktop) */}
        <section className="hidden lg:block motion-safe:animate-fade-up">
          <div className="flex items-center gap-4">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/20 bg-white/10 p-2 shadow-lg shadow-black/30 backdrop-blur-xl">
              <img src="/logo200.svg" alt="PUP logo" className="h-full w-full object-contain" />
            </div>
            <div>
              <div className="text-3xl font-black tracking-tight">PUP BATAAN</div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.3em] text-amber-200/80">
                Vehicle Gate Pass &amp; Barrier System
              </div>
            </div>
          </div>

          <h1 className="mt-12 text-5xl font-black leading-[1.05] tracking-tight">
            Secure campus access,
            <span className="block bg-gradient-to-r from-amber-200 via-rose-200 to-pup-300 bg-clip-text text-transparent">
              one scan at a time.
            </span>
          </h1>
          <p className="mt-5 max-w-md text-[15px] leading-7 text-white/65">
            Barcode stickers, RFID verification and live camera scanning, synchronized with the campus barrier in real
            time.
          </p>

          <ul className="mt-10 grid max-w-lg grid-cols-2 gap-3">
            {FEATURES.map(({ icon: Icon, label }, i) => (
              <li
                key={label}
                className="flex items-center gap-3 rounded-2xl border border-white/10 bg-white/[0.05] px-4 py-3.5 text-[13px] font-medium text-white/85 backdrop-blur-md transition hover:border-white/20 hover:bg-white/[0.08] motion-safe:animate-fade-up"
                style={{ animationDelay: `${150 + i * 80}ms` }}
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-amber-300/25 to-pup-500/25 ring-1 ring-inset ring-white/15">
                  <Icon className="h-4 w-4 text-amber-200" />
                </span>
                {label}
              </li>
            ))}
          </ul>
        </section>

        {/* Glass sign-in card */}
        <section className="mx-auto w-full max-w-[440px] motion-safe:animate-fade-up [animation-delay:120ms]">
          <div className="relative">
            {/* Soft colored halo behind the glass */}
            <div
              aria-hidden
              className="absolute -inset-3 rounded-[36px] bg-gradient-to-br from-amber-300/25 via-pup-500/20 to-rose-400/25 opacity-70 blur-2xl"
            />

            <div
              onAnimationEnd={(e) => {
                if (e.target === e.currentTarget) setShaking(false);
              }}
              className={`relative overflow-hidden rounded-[30px] border border-white/15 bg-white/[0.07] p-7 shadow-[0_30px_80px_-20px_rgba(0,0,0,0.75)] ring-1 ring-inset ring-white/5 backdrop-blur-2xl backdrop-saturate-150 sm:p-9 ${
                shaking ? 'motion-safe:animate-shake' : ''
              }`}
            >
              {/* Light catching the top edge + inner sheen */}
              <div aria-hidden className="pointer-events-none absolute inset-x-10 top-0 h-px bg-gradient-to-r from-transparent via-white/70 to-transparent" />
              <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-b from-white/[0.09] via-transparent to-transparent" />

              <div className="relative">
                {/* Mobile brand */}
                <div className="mb-7 flex items-center gap-3 lg:hidden">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-white/20 bg-white/10 p-1.5">
                    <img src="/logo200.svg" alt="PUP logo" className="h-full w-full object-contain" />
                  </div>
                  <div>
                    <div className="text-lg font-black leading-tight">PUP BATAAN</div>
                    <div className="text-[10px] font-semibold uppercase tracking-[0.25em] text-amber-200/80">
                      Vehicle Gate System
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-3 py-1 text-[10px] font-bold uppercase tracking-[0.2em] text-amber-100/90">
                    <KeyRound className="h-3 w-3" />
                    Secure sign in
                  </span>
                  <span className="inline-flex items-center gap-2 text-[11px] font-medium text-white/55" aria-live="polite">
                    <span className="relative flex h-2 w-2">
                      {statusView.ping && (
                        <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-60 motion-safe:animate-ping" />
                      )}
                      <span className={`relative inline-flex h-2 w-2 rounded-full ${statusView.dot}`} />
                    </span>
                    <span className="hidden sm:inline">{statusView.text}</span>
                  </span>
                </div>

                <h2 className="mt-5 text-[28px] font-black leading-tight tracking-tight">Welcome back</h2>
                <p className="mt-1.5 text-sm text-white/55">Sign in with your authorized campus account.</p>

                {system !== 'checking' && system !== 'online' && (
                  <p className="mt-3 text-xs text-amber-200/80 sm:hidden">{statusView.text}</p>
                )}

                {error && (
                  <div
                    role="alert"
                    id="login-error"
                    className="mt-5 flex items-start gap-2.5 rounded-2xl border border-rose-300/30 bg-rose-500/15 p-3.5 text-[13px] font-medium text-rose-100 backdrop-blur-md"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
                    <span>{error}</span>
                  </div>
                )}

                <form className="mt-6 space-y-4" onSubmit={handleSubmit} noValidate>
                  <div>
                    <label htmlFor="login-user" className="mb-1.5 block text-xs font-semibold text-white/70">
                      Username or email
                    </label>
                    <div className="relative">
                      <UserRound className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" />
                      <input
                        id="login-user"
                        type="text"
                        required
                        autoComplete="username"
                        autoFocus
                        spellCheck={false}
                        autoCapitalize="none"
                        value={username}
                        onChange={(e) => setUsername(e.target.value)}
                        placeholder="admin or name@pup.edu.ph"
                        aria-invalid={Boolean(error)}
                        aria-describedby={error ? 'login-error' : undefined}
                        className={`${inputClass} pr-4`}
                      />
                    </div>
                  </div>

                  <div>
                    <label htmlFor="login-password" className="mb-1.5 block text-xs font-semibold text-white/70">
                      Password
                    </label>
                    <div className="relative">
                      <LockKeyhole className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-white/40" />
                      <input
                        id="login-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="current-password"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        onKeyDown={trackCapsLock}
                        onKeyUp={trackCapsLock}
                        onBlur={() => setCapsLock(false)}
                        placeholder="••••••••••••"
                        aria-invalid={Boolean(error)}
                        aria-describedby={error ? 'login-error' : undefined}
                        className={`${inputClass} pr-12`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'Hide password' : 'Show password'}
                        aria-pressed={showPassword}
                        className="absolute right-2 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-xl text-white/45 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    {capsLock && (
                      <p className="mt-2 flex items-center gap-1.5 text-xs font-medium text-amber-200">
                        <TriangleAlert className="h-3.5 w-3.5" />
                        Caps Lock is on
                      </p>
                    )}
                  </div>

                  <button
                    type="submit"
                    disabled={busy}
                    className="group relative mt-2 flex w-full items-center justify-center gap-2 overflow-hidden rounded-2xl bg-gradient-to-r from-pup-700 via-pup-600 to-rose-600 py-3.5 text-sm font-bold text-white shadow-lg shadow-pup-950/50 ring-1 ring-inset ring-white/20 transition duration-200 hover:shadow-xl hover:shadow-pup-700/40 hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/70 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-70 disabled:hover:brightness-100"
                  >
                    {/* sweeping shine */}
                    <span
                      aria-hidden
                      className="absolute inset-y-0 -left-1/3 w-1/3 -skew-x-12 bg-gradient-to-r from-transparent via-white/30 to-transparent transition-transform duration-700 ease-out group-hover:translate-x-[420%] group-disabled:hidden"
                    />
                    {busy ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>Signing in…</span>
                      </>
                    ) : (
                      <>
                        <span>Sign in</span>
                        <ArrowRight className="h-4 w-4 transition-transform duration-200 group-hover:translate-x-1" />
                      </>
                    )}
                  </button>
                </form>

                <div className="mt-7 flex items-start gap-2.5 border-t border-white/10 pt-5 text-xs leading-5 text-white/50">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300/80" />
                  <span>
                    For authorized PUP personnel and security officers only. Need an account? Ask your system
                    administrator.
                  </span>
                </div>
              </div>
            </div>
          </div>

          <p className="mt-6 text-center text-[11px] text-white/35" suppressHydrationWarning>
            © {new Date().getFullYear()} PUP Bataan · Automated Vehicle Gate Pass &amp; Barrier System
          </p>
        </section>
      </div>
    </main>
  );
}
