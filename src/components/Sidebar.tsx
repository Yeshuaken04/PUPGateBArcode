'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  LayoutDashboard,
  Users,
  Car,
  LogIn,
  LogOut,
  Camera,
  SquareActivity,
  BarChart3,
  UserCog,
  Settings,
  X,
  Barcode,
  UserCheck,
  ScrollText,
  Activity,
} from 'lucide-react';
import { useSession } from '@/components/providers/SessionProvider';
import { ROLE_LABELS, type Permission } from '@/lib/auth/roles';

interface SidebarProps {
  open: boolean;
  onClose: () => void;
}

interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  permission: Permission;
  /** hide for roles holding this permission (used for the guard-specific visitor shortcut) */
  hideIf?: Permission;
}

const SECTIONS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: 'Operations',
    items: [
      { label: 'Dashboard', href: '/dashboard', icon: LayoutDashboard, permission: 'viewDashboard' },
      { label: 'Live Scanner', href: '/live', icon: Camera, permission: 'operateScanner' },
      { label: 'Gate Control', href: '/gates', icon: SquareActivity, permission: 'manualOpenGate' },
    ],
  },
  {
    title: 'Records',
    items: [
      { label: 'Directory', href: '/students', icon: Users, permission: 'manageStudents' },
      { label: 'Visitor Passes', href: '/students?type=visitor', icon: UserCheck, permission: 'manageVisitors', hideIf: 'manageStudents' },
      { label: 'Directory (read-only)', href: '/students', icon: Users, permission: 'viewStudents', hideIf: 'manageVisitors' },
      { label: 'Vehicles', href: '/vehicles', icon: Car, permission: 'viewStudents' },
      { label: 'Barcode Passes', href: '/barcode', icon: Barcode, permission: 'viewStudents' },
      { label: 'Entry Logs', href: '/access-logs?mode=entry', icon: LogIn, permission: 'viewLogs' },
      { label: 'Exit Logs', href: '/access-logs?mode=exit', icon: LogOut, permission: 'viewLogs' },
      { label: 'Reports', href: '/reports', icon: BarChart3, permission: 'viewReports' },
    ],
  },
  {
    title: 'Administration',
    items: [
      { label: 'Users & Roles', href: '/users', icon: UserCog, permission: 'manageUsers' },
      { label: 'System Monitor', href: '/admin/system', icon: Activity, permission: 'viewSystemHealth' },
      { label: 'Audit Log', href: '/admin/audit', icon: ScrollText, permission: 'viewAuditLogs' },
      { label: 'Settings', href: '/settings', icon: Settings, permission: 'viewDashboard' },
    ],
  },
];

function NavLinks({ onNavigate }: { onNavigate: () => void }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const { can } = useSession();

  const isActive = (href: string) => {
    const [base, query] = href.split('?');
    if (pathname !== base) return false;
    if (!query) return !search.get('mode') && !search.get('type');
    const q = new URLSearchParams(query);
    return Array.from(q.entries()).every(([k, v]) => search.get(k) === v);
  };

  return (
    <>
      {SECTIONS.map((section) => {
        const items = section.items.filter((i) => can(i.permission) && !(i.hideIf && can(i.hideIf)));
        if (items.length === 0) return null;
        return (
          <div key={section.title} className="mb-4">
            <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-pup-300">{section.title}</div>
            <ul className="space-y-0.5">
              {items.map((item) => {
                const active = isActive(item.href);
                const Icon = item.icon;
                return (
                  <li key={item.label}>
                    <Link
                      href={item.href}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      className={`flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300 ${
                        active ? 'bg-white/90 text-pup-800 shadow-lg shadow-black/15 ring-1 ring-white/60 backdrop-blur' : 'text-pup-100 hover:bg-white/12 hover:text-white'
                      }`}
                    >
                      <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-pup-700' : 'text-pup-200'}`} />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </>
  );
}

export default function Sidebar({ open, onClose }: SidebarProps) {
  const { user, signOut } = useSession();

  return (
    <>
      {open && <div className="fixed inset-0 z-40 bg-pup-950/40 backdrop-blur-sm lg:hidden" onClick={onClose} aria-hidden />}

      <aside
        aria-label="Main navigation"
        className={`glass-dark fixed inset-y-3 left-3 z-50 flex w-64 flex-col overflow-hidden rounded-3xl text-white transition-transform duration-200 lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-[120%]'
        }`}
      >
        <div className="flex h-16 items-center justify-between border-b border-white/15 px-4">
          <Link href="/dashboard" className="flex items-center gap-2.5" onClick={onClose}>
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/90 p-1 shadow-lg shadow-black/20 ring-1 ring-white/50">
              <img src="/logo200.svg" alt="" className="h-7 w-7 object-contain" />
            </span>
            <span>
              <span className="block text-sm font-bold tracking-wide">PUP BATAAN</span>
              <span className="block text-[11px] text-amber-300">Automated Gate System</span>
            </span>
          </Link>
          <button onClick={onClose} className="rounded-lg p-1 text-pup-200 hover:bg-white/10 lg:hidden" aria-label="Close menu">
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto px-3 py-4">
          <React.Suspense fallback={null}>
            <NavLinks onNavigate={onClose} />
          </React.Suspense>
        </nav>

        <div className="border-t border-white/15 p-3">
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-white/15 bg-white/10 p-2.5 backdrop-blur-md">
            <div className="min-w-0">
              <div className="truncate text-xs font-semibold">{user?.fullName || '…'}</div>
              <div className="truncate text-[11px] text-amber-300">{user ? ROLE_LABELS[user.role] : ''}</div>
            </div>
            <button
              onClick={signOut}
              title="Sign out"
              aria-label="Sign out"
              className="rounded-lg p-2 text-pup-200 transition hover:bg-white/10 hover:text-white"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
