import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ALL_ROLES, hasPermission, assignableRoles, canManageRole, isValidRole, permissionForPath } from '../src/lib/auth/roles.ts';

// roles.ts only has a type-only import, so it runs under node's type stripping.

test('only super_admin can manage admins / system settings / audit', () => {
  for (const p of ['manageAdmins', 'manageSystemSettings', 'viewAuditLogs', 'purgeLogs'] as const) {
    assert.equal(hasPermission('super_admin', p), true, p);
    for (const r of ['admin', 'guard'] as const) assert.equal(hasPermission(r, p), false, `${r}:${p}`);
  }
});

test('admins cannot assign or modify admin / super_admin roles (no escalation)', () => {
  assert.deepEqual(assignableRoles('admin'), ['guard']);
  assert.equal(canManageRole('admin', 'admin'), false);
  assert.equal(canManageRole('admin', 'super_admin'), false);
  assert.equal(canManageRole('super_admin', 'admin'), true);
  assert.deepEqual(assignableRoles('guard'), []);
  assert.deepEqual(assignableRoles(null), []);
});

test('only three roles exist; retired faculty/viewer roles get no access', () => {
  assert.deepEqual(ALL_ROLES, ['super_admin', 'admin', 'guard']);
  for (const retired of ['faculty', 'viewer']) {
    assert.equal(isValidRole(retired), false, retired);
    assert.equal(hasPermission(retired as any, 'viewDashboard'), false, retired);
    assert.equal(canManageRole('super_admin', retired as any), false, retired);
  }
});

test('scanner and gate control are available to every operator role', () => {
  for (const r of ['super_admin', 'admin', 'guard'] as const) {
    assert.equal(hasPermission(r, 'operateScanner'), true);
    assert.equal(hasPermission(r, 'manualOpenGate'), true);
  }
});

test('guards may manage visitors but not the full directory', () => {
  assert.equal(hasPermission('guard', 'manageVisitors'), true);
  assert.equal(hasPermission('guard', 'manageStudents'), false);
  assert.equal(hasPermission('guard', 'viewReports'), false);
});

test('page permission resolution uses the longest prefix', () => {
  assert.equal(permissionForPath('/admin/audit'), 'viewAuditLogs');
  assert.equal(permissionForPath('/admin/system'), 'viewSystemHealth');
  assert.equal(permissionForPath('/users'), 'manageUsers');
  assert.equal(permissionForPath('/live'), 'operateScanner');
  assert.equal(permissionForPath('/usersx'), null);
});

test('unknown role has no permissions', () => {
  assert.equal(hasPermission(undefined, 'viewDashboard'), false);
  assert.equal(hasPermission('hacker' as any, 'viewDashboard'), false);
});

test('pgrstQuote neutralises PostgREST filter injection', async () => {
  const { pgrstQuote } = await import('../src/lib/utils.ts');
  // A malicious card value must stay ONE quoted literal, not extra .or() clauses
  assert.equal(pgrstQuote('X,status.eq.active'), '"X,status.eq.active"');
  assert.equal(pgrstQuote('a"b'), '"a\\"b"');
  assert.equal(pgrstQuote('c\\d'), '"c\\\\d"');
});
