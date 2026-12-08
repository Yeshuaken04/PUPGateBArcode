#!/usr/bin/env node
/**
 * Black-box security/integration checks against a running server.
 *   npm run build && npx next start -p 3123
 *   node tests/integration.mjs http://localhost:3123
 *
 * Only exercises unauthenticated / forged-credential paths, so it never
 * writes records to the database or actuates a barrier.
 */
const BASE = (process.argv[2] || 'http://localhost:3123').replace(/\/$/, '');
let pass = 0;
let fail = 0;

async function check(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`  ✔ ${name}`);
  } catch (e) {
    fail++;
    console.log(`  ✖ ${name}\n      ${e.message}`);
  }
}
function expect(cond, msg) {
  if (!cond) throw new Error(msg);
}
const req = (path, init = {}) => fetch(BASE + path, { redirect: 'manual', ...init });

console.log(`Target: ${BASE}\n\nPage authentication`);
await check('protected page redirects to /login', async () => {
  const r = await req('/dashboard');
  expect([302, 307].includes(r.status), `status ${r.status}`);
  expect((r.headers.get('location') || '').includes('/login?redirectTo=%2Fdashboard'), `location ${r.headers.get('location')}`);
});
await check('forged legacy demo cookie no longer grants access', async () => {
  const r = await req('/users', { headers: { cookie: 'pup_gate_demo_session=super_admin' } });
  expect([302, 307].includes(r.status) && (r.headers.get('location') || '').includes('/login'), `status ${r.status} → ${r.headers.get('location')}`);
});
await check('forged Supabase auth cookie is rejected', async () => {
  const r = await req('/admin/audit', { headers: { cookie: 'sb-x-auth-token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.forged' } });
  expect([302, 307].includes(r.status), `status ${r.status}`);
});
await check('login page is public and ships no credentials', async () => {
  const r = await req('/login');
  expect(r.status === 200, `status ${r.status}`);
  const html = await r.text();
  expect(!/PUPBataan@123|guard123|pup_bataan_gate_device_secret/.test(html), 'credential string found in HTML');
});

console.log('\nAPI authorization (no session → 401)');
const protectedCalls = [
  ['GET', '/api/me'],
  ['GET', '/api/students'],
  ['POST', '/api/students', { student_number: '2099-00001', first_name: 'X', last_name: 'Y' }],
  ['DELETE', '/api/students?id=2021-12345'],
  ['POST', '/api/students/bulk', { students: [{}] }],
  ['GET', '/api/vehicles'],
  ['DELETE', '/api/vehicles?id=00000000-0000-0000-0000-000000000000'],
  ['GET', '/api/logs?limit=1'],
  ['DELETE', '/api/logs?all=true'],
  ['GET', '/api/stats'],
  ['POST', '/api/gate/open', { gateId: 'GATE-01', reason: 'integration test' }],
  ['POST', '/api/controller/command', { commandType: 'open', gateCode: 'GATE-01' }],
  ['GET', '/api/controller?action=status'],
  ['GET', '/api/controller'],
  ['GET', '/api/settings'],
  ['PUT', '/api/settings', { scanner: {} }],
  ['GET', '/api/admin/users'],
  ['POST', '/api/admin/users', { email: 'x@y.z', full_name: 'X', role: 'super_admin', password: 'abcdefgh12345' }],
  ['PATCH', '/api/admin/users', { id: '00000000-0000-0000-0000-000000000000', role: 'super_admin' }],
  ['GET', '/api/admin/audit'],
  ['GET', '/api/admin/system'],
  ['POST', '/api/scan', { credential: '2021-12345', gateCode: 'GATE-01', direction: 'entry' }],
];
for (const [method, path, body] of protectedCalls) {
  await check(`${method} ${path}`, async () => {
    const r = await req(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    expect(r.status === 401, `expected 401, got ${r.status}: ${(await r.text()).slice(0, 120)}`);
  });
}

console.log('\nDevice authentication');
await check('scan with the previously leaked client-side secret requires the real server secret', async () => {
  const r = await req('/api/scan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong-secret-value-000000000000' },
    body: JSON.stringify({ credential: 'X', gateCode: 'GATE-01' }),
  });
  expect(r.status === 401, `status ${r.status}`);
});
await check('sync endpoint rejects missing device token', async () => {
  const r = await req('/api/sync');
  expect(r.status === 401, `status ${r.status}`);
});
await check('bridge poll rejects missing device token', async () => {
  const r = await req('/api/controller?action=poll');
  expect(r.status === 401, `status ${r.status}`);
});
await check('gate heartbeat spoofing via /api/health?gate= is rejected', async () => {
  const r = await req('/api/health?gate=GATE-01');
  expect(r.status === 401 || r.status === 503, `status ${r.status}`);
});

console.log('\nPublic health');
await check('/api/health returns coarse status only', async () => {
  const r = await req('/api/health');
  const j = await r.json();
  expect([200, 503].includes(r.status), `status ${r.status}`);
  expect(j.uptime === undefined, 'process uptime leaked');
  expect(typeof j.database === 'string', 'no database field');
  console.log(`      (database=${j.database}, dbLatencyMs=${j.dbLatencyMs})`);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
