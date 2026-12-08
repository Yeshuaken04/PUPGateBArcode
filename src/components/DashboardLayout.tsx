'use client';

import React, { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import dynamic from 'next/dynamic';
import Sidebar from '@/components/Sidebar';
import Header from '@/components/Header';
import { useSession } from '@/components/providers/SessionProvider';
import { useToast } from '@/components/providers/ToastProvider';

// The manual-override modal is only needed on demand: keep it out of the initial bundle.
const ManualOpenModal = dynamic(() => import('@/components/ManualOpenModal'), { ssr: false });

interface DashboardLayoutProps {
  children: React.ReactNode;
  title: string;
  subtitle?: string;
  actions?: React.ReactNode;
}

function DeniedNotice() {
  const params = useSearchParams();
  const toast = useToast();
  const denied = params.get('denied');
  useEffect(() => {
    if (denied) toast.warning('Access restricted', `Your role cannot open ${denied}.`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [denied]);
  return null;
}

export default function DashboardLayout({ children, title, subtitle, actions }: DashboardLayoutProps) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [gateModalOpen, setGateModalOpen] = useState(false);
  const { user, loading, error, can } = useSession();

  return (
    <div className="min-h-screen bg-slate-50">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[80] focus:rounded-lg focus:bg-white focus:px-3 focus:py-2 focus:shadow">
        Skip to content
      </a>
      <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />

      <div className="flex min-h-screen flex-col lg:pl-64">
        <Header
          onMenuClick={() => setSidebarOpen(true)}
          title={title}
          subtitle={subtitle}
          onOpenGateModal={can('manualOpenGate') ? () => setGateModalOpen(true) : undefined}
        />

        <main id="main" className="mx-auto w-full max-w-7xl flex-1 p-4 lg:p-6">
          <React.Suspense fallback={null}>
            <DeniedNotice />
          </React.Suspense>
          {error && !user && (
            <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">
              Could not verify your session: {error}
            </div>
          )}
          {actions && <div className="mb-4 flex flex-wrap items-center justify-end gap-2">{actions}</div>}
          {loading && !user ? (
            <div className="space-y-3" aria-busy="true" aria-label="Loading">
              <div className="h-24 animate-pulse rounded-2xl bg-slate-200/70" />
              <div className="h-64 animate-pulse rounded-2xl bg-slate-200/50" />
            </div>
          ) : (
            children
          )}
        </main>

        {gateModalOpen && <ManualOpenModal isOpen={gateModalOpen} onClose={() => setGateModalOpen(false)} />}
      </div>
    </div>
  );
}
