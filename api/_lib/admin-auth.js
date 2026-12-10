function safeEqual(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  let difference = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

const COOKIE_NAME = '__Host-lofts-admin';
const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;

async function sessionKey() {
  const loginHash = process.env.ADMIN_LOGIN_HASH || '';
  if (!/^v2:\d{13}:[0-9a-f]{32}:[0-9a-f]{64}$/.test(loginHash)) return null;
  const seed = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`lofts-admin-session-v1:${loginHash}`));
  return crypto.subtle.importKey('raw', seed, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
}

async function signSession(value) {
  const key = await sessionKey();
  if (!key) return '';
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function createAdminSession(now = Date.now()) {
  const payload = `v1.${now + SESSION_MS}.${Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')}`;
  const signature = await signSession(payload);
  return signature ? `${payload}.${signature}` : '';
}

export async function verifyAdminSession(token, now = Date.now()) {
  const match = /^v1\.(\d{13})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(String(token || ''));
  if (!match) return false;
  const expiresAt = Number(match[1]);
  if (expiresAt <= now || expiresAt > now + SESSION_MS) return false;
  return safeEqual(await signSession(`v1.${match[1]}.${match[2]}`), match[3]);
}

export function adminSessionCookie(token) {
  return `${COOKIE_NAME}=${token}; Max-Age=${SESSION_MS / 1000}; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export function clearAdminSessionCookie() {
  return `${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`;
}

export function readAdminSessionCookie(request) {
  const cookie = request.headers.get('cookie') || '';
  return cookie.split(';').map(part => part.trim()).find(part => part.startsWith(`${COOKIE_NAME}=`))?.slice(COOKIE_NAME.length + 1) || '';
}

export async function verifyAdminRequest(request) {
  const cookie = readAdminSessionCookie(request);
  if (!cookie || !await verifyAdminSession(cookie)) return false;
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
    const origin = request.headers.get('origin');
    if (origin !== new URL(request.url).origin) return false;
  }
  return true;
}

export async function verifyAdminPassphrase(passphrase) {
  const bootstrap = /^v2:(\d{13}):([0-9a-f]{32}):([0-9a-f]{64})$/.exec(process.env.ADMIN_LOGIN_HASH || '');
  if (!bootstrap || !passphrase) return false;
  const bytes = new TextEncoder().encode(`${bootstrap[2]}:${passphrase}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const candidate = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return safeEqual(candidate, bootstrap[3]);
}
