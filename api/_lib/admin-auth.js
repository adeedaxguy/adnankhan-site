function safeEqual(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  let difference = left.length ^ right.length;
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

export async function verifyAdminPassphrase(passphrase) {
  const bootstrap = /^v2:(\d{13}):([0-9a-f]{32}):([0-9a-f]{64})$/.exec(process.env.ADMIN_LOGIN_HASH || '');
  if (!bootstrap || !passphrase) return false;
  const bytes = new TextEncoder().encode(`${bootstrap[2]}:${passphrase}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const candidate = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  return safeEqual(candidate, bootstrap[3]);
}
