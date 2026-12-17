// Stateless auth: HS256 JWTs signed with config.tokenSecret. Nothing is kept in memory, so a
// token verifies on any replica that shares the secret (the old Next.js SUT kept sessions in
// one process's memory and every protected route answered 401).

const crypto = require('crypto');
const config = require('./config');

const b64url = (input) => Buffer.from(input).toString('base64url');

const sign = (payload) => {
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify(payload));
  const mac = crypto.createHmac('sha256', config.tokenSecret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${mac}`;
};

// Returns the payload, or { error } saying why the token was refused.
const verify = (token, { type = 'access', now = Date.now() } = {}) => {
  const parts = typeof token === 'string' ? token.split('.') : [];
  if (parts.length !== 3) return { error: 'Invalid token' };
  const expected = crypto.createHmac('sha256', config.tokenSecret).update(`${parts[0]}.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return { error: 'Invalid token' };
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
  } catch {
    return { error: 'Invalid token' };
  }
  if (payload.type !== type) return { error: 'Invalid token' };
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) return { error: 'Token expired' };
  return { payload };
};

const issue = (user, expiresInMins = 60) => {
  const now = Math.floor(Date.now() / 1000);
  const base = { sub: user.id, username: user.username, role: user.role, iat: now };
  return {
    accessToken: sign({ ...base, type: 'access', exp: now + expiresInMins * 60 }),
    refreshToken: sign({ ...base, type: 'refresh', exp: now + 30 * 24 * 3600 }),
  };
};

const parseCookies = (header = '') =>
  Object.fromEntries(
    String(header)
      .split(';')
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => {
        const i = p.indexOf('=');
        if (i < 0) return [p, ''];
        try {
          return [p.slice(0, i), decodeURIComponent(p.slice(i + 1))];
        } catch {
          return [p.slice(0, i), p.slice(i + 1)];
        }
      }),
  );

// Bearer header first, then the accessToken cookie that /auth/login sets.
const tokenFrom = (req) => {
  const header = req.headers.authorization;
  if (header && /^bearer\s+/i.test(header)) return header.replace(/^bearer\s+/i, '').trim();
  return parseCookies(req.headers.cookie).accessToken;
};

const parseBasic = (header) => {
  if (!header || !/^basic\s+/i.test(header)) return null;
  const decoded = Buffer.from(header.replace(/^basic\s+/i, ''), 'base64').toString();
  const i = decoded.indexOf(':');
  return i < 0 ? null : { user: decoded.slice(0, i), password: decoded.slice(i + 1) };
};

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

module.exports = { sign, verify, issue, tokenFrom, parseCookies, parseBasic, safeEqual };
