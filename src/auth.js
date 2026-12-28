import { createHash, randomBytes, timingSafeEqual, scrypt as scryptCallback } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const digest = value => createHash('sha256').update(value).digest();
const safeEqual = (a, b) => timingSafeEqual(digest(a), digest(b));
const COOKIE = 'forge_admin';
const SESSION_SECONDS = 12 * 60 * 60;
const SCRYPT = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 256) throw Error('Use a password of 12–256 characters.');
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 32, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), hash.toString('base64url')].join('$');
}

export async function verifyPassword(password, encoded) {
  if (typeof password !== 'string' || password.length > 256) return false;
  const [algorithm, N, r, p, salt, expected] = encoded.split('$');
  if (algorithm !== 'scrypt' || Number(N) !== SCRYPT.N || Number(r) !== SCRYPT.r || Number(p) !== SCRYPT.p || !salt || !expected) return false;
  try {
    const actual = await scrypt(password, Buffer.from(salt, 'base64url'), 32, SCRYPT);
    const expectedBytes = Buffer.from(expected, 'base64url');
    return expectedBytes.length === actual.length && timingSafeEqual(actual, expectedBytes);
  } catch { return false; }
}

export function createAuth(env = process.env) {
  if (env.FORGE_ADMIN_PASSWORD) throw Error('Use FORGE_ADMIN_PASSWORD_HASH, not a plaintext FORGE_ADMIN_PASSWORD.');
  const username = env.FORGE_ADMIN_USER?.trim() || '';
  const passwordHash = env.FORGE_ADMIN_PASSWORD_HASH || '';
  const secret = env.FORGE_SESSION_SECRET || '';
  const enabled = Boolean(username || passwordHash || secret);
  const secure = env.NODE_ENV === 'production';
  const validHash = /^scrypt\$16384\$8\$1\$[\w-]{22}\$[\w-]{43}$/.test(passwordHash);
  if (enabled && (!username || !validHash || secret.length < 32)) throw Error('Admin setup requires FORGE_ADMIN_USER, FORGE_ADMIN_PASSWORD_HASH and FORGE_SESSION_SECRET (32+ characters). Run npm run admin:password.');
  const key = digest(secret);
  const sign = value => createHash('sha256').update(key).update(value).digest('base64url');
  const cookie = (req, name) => req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith(name + '='))?.slice(name.length + 1) || '';
  const token = (req, value, lifetime = SESSION_SECONDS, purpose = 'session') => {
    const payload = Buffer.from(JSON.stringify({ user: username, exp: Date.now() + lifetime * 1000, nonce: value, purpose })).toString('base64url');
    return payload + '.' + sign(payload);
  };
  const verified = (req, name = COOKIE, purpose = 'session') => {
    const [payload, signature, extra] = cookie(req, name).split('.');
    // Receipts are read from the URL hash and sent in a header, not as a cookie.
    if (!payload || !signature || extra || !safeEqual(signature, sign(payload))) return null;
    try { const data = JSON.parse(Buffer.from(payload, 'base64url').toString()); const now = Date.now(); const maxLifetime = (purpose === 'receipt' || purpose === 'affiliate' ? 30 * 24 : 24) * 60 * 60 * 1000; if (data.exp > now && data.exp - now <= maxLifetime && data.user === username && data.purpose === purpose) return data; return null;
    } catch { return null; }
  };
  const cookieHeader = (value, maxAge = SESSION_SECONDS) => `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  const attempts = new Map();
  const limited = ip => {
    const now = Date.now();
    const entry = attempts.get(ip);
    if (!entry || entry.reset <= now) { attempts.set(ip, { count: 0, reset: now + 15 * 60 * 1000 }); return false; }
    return entry.count >= 10;
  };
  const failed = ip => { const entry = attempts.get(ip); if (entry) entry.count++; if (attempts.size > 5000) attempts.delete(attempts.keys().next().value); };
  return {
    enabled, secure, sign, cookie, cookieHeader, token, verified, limited, failed,
    authenticate: async (user, password) => typeof user === 'string' && typeof password === 'string' && user.length <= 160 && password.length <= 256 && safeEqual(user, username) && await verifyPassword(password, passwordHash),
    csrf: req => token(req, 'csrf', 24 * 60 * 60, 'csrf'),
    csrfValid: req => { const value = req.headers['x-forge-csrf']; return typeof value === 'string' && value.length < 2048 && Boolean(verified({ headers: { cookie: COOKIE + '=' + value } }, COOKIE, 'csrf')) && verified({ headers: { cookie: COOKIE + '=' + value } }, COOKIE, 'csrf').user === verified(req)?.user; },
    receipt: id => token(null, id, 30 * 24 * 60 * 60, 'receipt'),
    receiptValid: (id, value) => typeof value === 'string' && value.length < 2048 && verified({ headers: { cookie: COOKIE + '=' + value } }, COOKIE, 'receipt')?.nonce === id,
  };
}
