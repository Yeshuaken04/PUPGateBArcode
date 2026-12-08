import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasPermission, assignableRoles, canManageRole, permissionForPath } from '../src/lib/auth/roles.ts';

// roles.ts only has a type-only import, so it runs under node's type stripping.

test('only super_admin can manage admins / system settings / audit', () => {
  for (const p of ['manageAdmins', 'manageSystemSettings', 'viewAuditLogs', 'purgeLogs'] as const) {
    assert.equal(hasPermission('super_admin', p), true, p);
    for (const r of ['admin', 'guard', 'faculty', 'viewer'] as const) assert.equal(hasPermission(r, p), false, `${r}:${p}`);
  }
});

test('admins cannot assign or modify admin / super_admin roles (no escalation)', () => {
  assert.deepEqual(assignableRoles('admin').sort(), ['faculty', 'guard', 'viewer']);
  assert.equal(canManageRole('admin', 'admin'), false);
  assert.equal(canManageRole('admin', 'super_admin'), false);
  assert.equal(canManageRole('super_admin', 'admin'), true);
  assert.deepEqual(assignableRoles('guard'), []);
  assert.deepEqual(assignableRoles(null), []);
});

test('scanner and gate control are limited to operators', () => {
  for (const r of ['super_admin', 'admin', 'guard'] as const) assert.equal(hasPermission(r, 'operateScanner'), true);
  for (const r of ['faculty', 'viewer'] as const) {
    assert.equal(hasPermission(r, 'operateScanner'), false);
    assert.equal(hasPermission(r, 'manualOpenGate'), false);
  }
});

test('guards may manage visitors but not the full directory', () => {
  assert.equal(hasPermission('guard', 'manageVisitors'), true);
  assert.equal(hasPermission('guard', 'manageStudents'), false);
  assert.equal(hasPermission('viewer', 'manageVisitors'), false);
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
