import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

const passphrase = 'new-private-login-2026-a-random-string';
const salt = 'b35f13a831c947579a7d9c4e8d70c013';
process.env.ADMIN_LOGIN_HASH = `v2:${Date.now()}:${salt}:${createHash('sha256').update(`${salt}:${passphrase}`).digest('hex')}`;
process.env.ADMIN_SECRET = '';
process.env.KV_REST_API_URL = '';
process.env.KV_REST_API_TOKEN = '';

const { default: adminData } = await import('../api/admin/data.js');
const { verifyAdminPassphrase } = await import('../api/_lib/admin-auth.js');

function request(action, token) {
  return adminData(new Request(`https://lofts.studio/api/admin/data?action=${action}`, {
    headers: { 'x-admin-token': token },
  }));
}

test('new admin login works without the integration key or CRM storage', async () => {
  assert.equal(await verifyAdminPassphrase(passphrase), true);
  assert.equal((await request('verify', passphrase)).status, 200);
  assert.equal((await request('verify', 'shipfaster')).status, 401);
  assert.equal((await request('load', passphrase)).status, 503);
});

test('admin auth fails closed when the hash is missing and never accepts URL passwords', async () => {
  const query = `https://lofts.studio/api/admin/data?action=verify&token=${encodeURIComponent(passphrase)}`;
  assert.equal((await adminData(new Request(query))).status, 401);
  const hash = process.env.ADMIN_LOGIN_HASH;
  process.env.ADMIN_LOGIN_HASH = '';
  assert.equal((await request('verify', passphrase)).status, 401);
  process.env.ADMIN_LOGIN_HASH = hash;
});
