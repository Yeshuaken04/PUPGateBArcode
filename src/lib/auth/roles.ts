import type { UserRole } from '@/types/database';

/**
 * Central RBAC definition. This file is imported by BOTH server code (API
 * routes, middleware) and client code (navigation). The server is the
 * enforcement point; the client only uses it to hide controls the user
 * cannot use anyway.
 *
 * Role mapping to the "Super Admin / Admin / Regular User" model:
 *   super_admin  -> Super Admin
 *   admin        -> Admin
 *   guard        -> Regular user (gate operations)
 */
export const ALL_ROLES: UserRole[] = ['super_admin', 'admin', 'guard'];

export const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Super Admin',
  admin: 'Administrator',
  guard: 'Security Guard',
};

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  super_admin: 'Full system control: user & admin management, roles, system configuration, audit logs and monitoring.',
  admin: 'Manages directory, vehicles, gates, reports and security guard accounts.',
  guard: 'Operates the live scanner and barrier, issues visitor passes, views logs.',
};

export type Permission =
  | 'viewDashboard'
  | 'operateScanner'
  | 'manualOpenGate'
  | 'viewStudents'
  | 'manageStudents'
  | 'manageVisitors'
  | 'deleteStudents'
  | 'manageVehicles'
  | 'viewLogs'
  | 'deleteLogs'
  | 'purgeLogs'
  | 'viewReports'
  | 'exportData'
  | 'manageGates'
  | 'manageUsers'
  | 'manageAdmins'
  | 'manageSystemSettings'
  | 'viewAuditLogs'
  | 'viewSystemHealth';

const P: Record<Permission, UserRole[]> = {
  viewDashboard: ['super_admin', 'admin', 'guard'],
  operateScanner: ['super_admin', 'admin', 'guard'],
  manualOpenGate: ['super_admin', 'admin', 'guard'],
  viewStudents: ['super_admin', 'admin', 'guard'],
  manageStudents: ['super_admin', 'admin'],
  manageVisitors: ['super_admin', 'admin', 'guard'],
  deleteStudents: ['super_admin', 'admin'],
  manageVehicles: ['super_admin', 'admin'],
  viewLogs: ['super_admin', 'admin', 'guard'],
  deleteLogs: ['super_admin', 'admin'],
  purgeLogs: ['super_admin'],
  viewReports: ['super_admin', 'admin'],
  exportData: ['super_admin', 'admin'],
  manageGates: ['super_admin', 'admin'],
  manageUsers: ['super_admin', 'admin'],
  manageAdmins: ['super_admin'],
  manageSystemSettings: ['super_admin'],
  viewAuditLogs: ['super_admin'],
  viewSystemHealth: ['super_admin', 'admin'],
};

export function hasPermission(role: UserRole | null | undefined, permission: Permission): boolean {
  if (!role) return false;
  return P[permission]?.includes(role) ?? false;
}

export function isValidRole(value: unknown): value is UserRole {
  return typeof value === 'string' && (ALL_ROLES as string[]).includes(value);
}

/** Roles that `actor` is allowed to assign/modify. Prevents privilege escalation. */
export function assignableRoles(actor: UserRole | null | undefined): UserRole[] {
  if (actor === 'super_admin') return [...ALL_ROLES];
  if (actor === 'admin') return ['guard'];
  return [];
}

/** Can `actor` manage an account whose current role is `target`? */
export function canManageRole(actor: UserRole | null | undefined, target: UserRole): boolean {
  return assignableRoles(actor).includes(target);
}

/**
 * Page-level access map used by middleware (server-side redirect) and the
 * sidebar. Longest matching prefix wins.
 */
export const PAGE_PERMISSIONS: Array<{ prefix: string; permission: Permission }> = [
  { prefix: '/admin/audit', permission: 'viewAuditLogs' },
  { prefix: '/admin/system', permission: 'viewSystemHealth' },
  { prefix: '/users', permission: 'manageUsers' },
  { prefix: '/gates', permission: 'manualOpenGate' },
  { prefix: '/live', permission: 'operateScanner' },
  { prefix: '/reports', permission: 'viewReports' },
  { prefix: '/vehicles', permission: 'viewStudents' },
  { prefix: '/students', permission: 'viewStudents' },
  { prefix: '/barcode', permission: 'viewStudents' },
  { prefix: '/access-logs', permission: 'viewLogs' },
  { prefix: '/dashboard', permission: 'viewDashboard' },
  { prefix: '/settings', permission: 'viewDashboard' },
];

export function permissionForPath(pathname: string): Permission | null {
  let best: { prefix: string; permission: Permission } | null = null;
  for (const entry of PAGE_PERMISSIONS) {
    if (pathname === entry.prefix || pathname.startsWith(entry.prefix + '/')) {
      if (!best || entry.prefix.length > best.prefix.length) best = entry;
    }
  }
  return best?.permission ?? null;
}
