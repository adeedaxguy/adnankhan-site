import {
  adminSessionCookie,
  clearAdminSessionCookie,
  createAdminSession,
  readAdminSessionCookie,
  verifyAdminPassphrase,
  verifyAdminSession,
} from '../_lib/admin-auth.js';

export const config = { runtime: 'edge' };

function json(body, status = 200, cookie = '') {
  const headers = { 'content-type': 'application/json', 'Cache-Control': 'no-store' };
  if (cookie) headers['Set-Cookie'] = cookie;
  return new Response(JSON.stringify(body), { status, headers });
}

export default async function handler(request) {
  const origin = request.headers.get('origin');
  if (request.method !== 'GET' && origin !== new URL(request.url).origin) return json({ error: 'Invalid origin.' }, 403);

  if (request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    if (!await verifyAdminPassphrase(String(body.passphrase || ''))) return json({ error: 'Wrong passphrase.' }, 401);
    return json({ ok: true }, 200, adminSessionCookie(await createAdminSession()));
  }

  if (request.method === 'GET') {
    const token = readAdminSessionCookie(request);
    if (!await verifyAdminSession(token)) return json({ error: 'Sign in required.' }, 401);
    // Renew on a return visit so active admins do not have to sign in monthly.
    return json({ ok: true }, 200, adminSessionCookie(await createAdminSession()));
  }

  if (request.method === 'DELETE') return json({ ok: true }, 200, clearAdminSessionCookie());
  return json({ error: 'Method not allowed.' }, 405);
}
