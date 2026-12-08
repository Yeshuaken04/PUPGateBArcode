#!/usr/bin/env node
/**
 * Secure Super Admin bootstrap / promotion.
 *
 * Runs LOCALLY with the service-role key from .env.local — there is no HTTP
 * endpoint for this, and no default credentials exist anywhere in the app.
 *
 *   node scripts/create-super-admin.mjs --email you@pup.edu.ph --name "Your Name"
 *
 * - If the account exists, it is promoted to super_admin (password unchanged).
 * - If not, it is created. The password is read from SUPER_ADMIN_PASSWORD, or
 *   a strong random one is generated and printed ONCE.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createClient } = require('@supabase/supabase-js');

function loadEnv() {
  const env = { ...process.env };
  for (const file of ['.env.local', '.env']) {
    if (!fs.existsSync(file)) continue;
    for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return env;
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}

const env = loadEnv();
const email = (arg('email') || '').trim().toLowerCase();
const fullName = arg('name') || 'Super Administrator';

if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
  console.error('Usage: node scripts/create-super-admin.mjs --email you@domain --name "Full Name"');
  process.exit(1);
}
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (.env.local).');
  process.exit(1);
}

const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function findUserByEmail(target) {
  for (let page = 1; page < 50; page++) {
    const { data, error } = await sb.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw error;
    const hit = data.users.find((u) => (u.email || '').toLowerCase() === target);
    if (hit) return hit;
    if (data.users.length < 200) return null;
  }
  return null;
}

let user = await findUserByEmail(email);
let generated = null;

if (!user) {
  let password = env.SUPER_ADMIN_PASSWORD;
  if (!password) {
    generated = crypto.randomBytes(18).toString('base64url');
    password = generated;
  }
  if (password.length < 12) {
    console.error('SUPER_ADMIN_PASSWORD must be at least 12 characters.');
    process.exit(1);
  }
  const { data, error } = await sb.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName, role: 'super_admin' },
  });
  if (error) {
    console.error('Failed to create user:', error.message);
    process.exit(1);
  }
  user = data.user;
  console.log(`Created auth user ${email}`);
}

const { error: profErr } = await sb
  .from('profiles')
  .upsert({ id: user.id, full_name: fullName, role: 'super_admin', active: true }, { onConflict: 'id' });
if (profErr) {
  console.error('Failed to set profile role:', profErr.message);
  process.exit(1);
}

// Keep metadata in sync so the legacy (pre-migration) trigger cannot reset the role.
await sb.auth.admin.updateUserById(user.id, { user_metadata: { ...(user.user_metadata || {}), full_name: fullName, role: 'super_admin' } });

// Best effort: email column + audit exist only after the 20261208 migration.
await sb.from('profiles').update({ email }).eq('id', user.id);
await sb.from('audit_logs').insert({
  actor_role: 'system',
  action: 'user.promote_super_admin',
  target_type: 'profile',
  target_id: user.id,
  details: { email, via: 'cli' },
});

console.log(`✔ ${email} is now a Super Admin.`);
if (generated) {
  console.log('\nGenerated password (shown once — store it securely and change it after first login):');
  console.log(`  ${generated}\n`);
}
