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
const { default: adminAgency } = await import('../api/admin/agency.js');
const { default: adminSession } = await import('../api/admin/session.js');
const { verifyAdminPassphrase, verifyAdminSession, createAdminSession } = await import('../api/_lib/admin-auth.js');

function request(action, token) {
  return adminData(new Request(`https://lofts.studio/api/admin/data?action=${action}`, {
    headers: { 'x-admin-token': token },
  }));
}

test('new admin login works without the integration key or CRM storage', async () => {
  assert.equal(await verifyAdminPassphrase(passphrase), true);
  assert.equal((await request('verify', passphrase)).status, 401);
  assert.equal((await request('verify', 'shipfaster')).status, 401);
  const signed = await adminSession(new Request('https://lofts.studio/api/admin/session', {
    method: 'POST', headers: { Origin: 'https://lofts.studio', 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase }),
  }));
  assert.equal(signed.status, 200);
  assert.equal((await adminData(new Request('https://lofts.studio/api/admin/data?action=load', {
    headers: { Cookie: signed.headers.get('set-cookie').split(';')[0] },
  }))).status, 503);
});

test('admin auth fails closed when the hash is missing and never accepts URL passwords', async () => {
  const query = `https://lofts.studio/api/admin/data?action=verify&token=${encodeURIComponent(passphrase)}`;
  assert.equal((await adminData(new Request(query))).status, 401);
  const hash = process.env.ADMIN_LOGIN_HASH;
  process.env.ADMIN_LOGIN_HASH = '';
  assert.equal((await request('verify', passphrase)).status, 401);
  process.env.ADMIN_LOGIN_HASH = hash;
});

test('one sign-in creates a secure shared cookie for admin pages and survives a return visit', async () => {
  const login = await adminSession(new Request('https://lofts.studio/api/admin/session', {
    method: 'POST',
    headers: { Origin: 'https://lofts.studio', 'content-type': 'application/json' },
    body: JSON.stringify({ passphrase }),
  }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie');
  assert.match(cookie, /^__Host-lofts-admin=/);
  for (const attribute of ['Max-Age=2592000', 'Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(cookie.includes(attribute));
  const cookieHeader = cookie.split(';')[0];
  const returnVisit = await adminSession(new Request('https://lofts.studio/api/admin/session', { headers: { Cookie: cookieHeader } }));
  assert.equal(returnVisit.status, 200);
  assert.ok(returnVisit.headers.get('set-cookie'), 'return visit renews the session');
  assert.equal((await adminData(new Request('https://lofts.studio/api/admin/data?action=verify', { headers: { Cookie: cookieHeader } }))).status, 200);
  assert.equal((await adminAgency(new Request('https://lofts.studio/api/admin/agency?action=load', { headers: { Cookie: cookieHeader } }))).status, 503);

  const sameOriginMutation = await adminData(new Request('https://lofts.studio/api/admin/data?action=clear', {
    method: 'POST', headers: { Cookie: cookieHeader, Origin: 'https://lofts.studio' },
  }));
  assert.equal(sameOriginMutation.status, 503);

  const foreignMutation = await adminData(new Request('https://lofts.studio/api/admin/data?action=clear', {
    method: 'POST', headers: { Cookie: cookieHeader, Origin: 'https://example.com' },
  }));
  assert.equal(foreignMutation.status, 401);
  const logout = await adminSession(new Request('https://lofts.studio/api/admin/session', {
    method: 'DELETE', headers: { Cookie: cookieHeader, Origin: 'https://lofts.studio' },
  }));
  assert.equal(logout.status, 200);
  assert.match(logout.headers.get('set-cookie'), /Max-Age=0/);
});

test('session expiry and passphrase rotation invalidate old cookies', async () => {
  const now = Date.now();
  const session = await createAdminSession(now);
  assert.equal(await verifyAdminSession(session, now + 29 * 86400000), true);
  assert.equal(await verifyAdminSession(session, now + 31 * 86400000), false);
  assert.equal(await verifyAdminSession(`${session.slice(0, -1)}x`, now), false);
  const hash = process.env.ADMIN_LOGIN_HASH;
  process.env.ADMIN_LOGIN_HASH = `v2:${Date.now()}:${salt}:${'f'.repeat(64)}`;
  assert.equal(await verifyAdminSession(session, now), false);
  process.env.ADMIN_LOGIN_HASH = hash;
});
