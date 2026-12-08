'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { hasPermission, type Permission } from '@/lib/auth/roles';
import { createClient } from '@/lib/supabase/client';
import type { UserRole } from '@/types/database';

export interface SessionUser {
  id: string;
  email: string | null;
  role: UserRole;
  fullName: string;
}

interface SessionContextValue {
  user: SessionUser | null;
  loading: boolean;
  error: string | null;
  can: (permission: Permission) => boolean;
  refresh: () => Promise<void>;
  signOut: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used within SessionProvider');
  return ctx;
}

/**
 * Loads the signed-in user's server-verified role ONCE for the whole app
 * (previously every page re-queried Supabase on mount). UI permission checks
 * are convenience only: every API route re-checks on the server.
 */
export function SessionProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isLogin = pathname?.startsWith('/login') ?? false;
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(!isLogin);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/me', { cache: 'no-store' });
      if (res.status === 401) {
        setUser(null);
        setError(null);
        return;
      }
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Could not load session');
      setUser(json.data);
      setError(null);
    } catch (e: any) {
      setError(e?.message || 'Could not load session');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isLogin) {
      setUser(null);
      setLoading(false);
      return;
    }
    if (!user) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLogin]);

  // React to sign-out / token expiry in this or another tab
  useEffect(() => {
    const supabase = createClient();
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setUser(null);
        router.replace('/login');
      }
    });
    return () => data.subscription.unsubscribe();
  }, [router]);

  const signOut = useCallback(async () => {
    try {
      await createClient().auth.signOut();
    } finally {
      setUser(null);
      router.replace('/login');
      router.refresh();
    }
  }, [router]);

  const value = useMemo<SessionContextValue>(
    () => ({
      user,
      loading,
      error,
      can: (p: Permission) => hasPermission(user?.role, p),
      refresh,
      signOut,
    }),
    [user, loading, error, refresh, signOut]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
