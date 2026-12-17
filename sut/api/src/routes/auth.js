// Login, token refresh and the auth schemes load scripts exercise (bearer, basic, API key,
// cookie). Error messages follow dummyjson's so migrated extractors and checks keep working.

const config = require('../config');
const data = require('../data');
const auth = require('../auth');
const { readJson } = require('../body');
const { describeAuth } = require('../log');

// The authenticated user, or null after answering 401.
const requireUser = (ctx) => {
  const token = auth.tokenFrom(ctx.req);
  if (!token) {
    ctx.error(401, 'Access Token is required', { code: 'TOKEN_REQUIRED', headers: { 'WWW-Authenticate': 'Bearer realm="sut"' } });
    return null;
  }
  const { payload, error } = auth.verify(token);
  if (error) {
    ctx.error(401, error === 'Token expired' ? 'Token Expired!' : 'Invalid/Expired Token!', {
      code: error === 'Token expired' ? 'TOKEN_EXPIRED' : 'TOKEN_INVALID',
      headers: { 'WWW-Authenticate': 'Bearer realm="sut", error="invalid_token"' },
    });
    return null;
  }
  const user = data.users.find((u) => u.id === payload.sub);
  if (!user) {
    ctx.error(401, 'Invalid/Expired Token!', { code: 'TOKEN_INVALID' });
    return null;
  }
  return user;
};

const tokenCookies = ({ accessToken, refreshToken }, expiresInMins) => [
  `accessToken=${accessToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${expiresInMins * 60}`,
  `refreshToken=${refreshToken}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}`,
];

const login = async (ctx) => {
  const body = await readJson(ctx);
  const { username, password } = body;
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return ctx.error(400, 'Username and password required', { code: 'MISSING_FIELDS' });
  }
  const expiresInMins = body.expiresInMins === undefined ? 60 : body.expiresInMins;
  if (!Number.isInteger(expiresInMins) || expiresInMins < 1 || expiresInMins > 1440) {
    return ctx.error(422, 'expiresInMins must be an integer from 1 to 1440', { code: 'VALIDATION_FAILED', details: [{ field: 'expiresInMins', message: '1-1440' }] });
  }
  const user = data.users.find((u) => u.username === username);
  if (!user || !auth.safeEqual(user.password, password)) {
    return ctx.error(400, 'Invalid credentials', { code: 'INVALID_CREDENTIALS' });
  }
  const tokens = auth.issue(user, expiresInMins);
  const { id, email, firstName, lastName, gender, image } = user;
  return ctx.json(200, { id, username, email, firstName, lastName, gender, image, ...tokens }, { 'Set-Cookie': tokenCookies(tokens, expiresInMins) });
};

const me = (ctx) => {
  const user = requireUser(ctx);
  return user ? ctx.json(200, data.publicUser(user)) : undefined;
};

const refresh = async (ctx) => {
  const body = await readJson(ctx, { required: false });
  const token = body.refreshToken || auth.parseCookies(ctx.req.headers.cookie).refreshToken;
  if (!token) return ctx.error(401, 'Refresh token required', { code: 'TOKEN_REQUIRED' });
  const { payload, error } = auth.verify(token, { type: 'refresh' });
  if (error) return ctx.error(403, 'Invalid refresh token', { code: 'TOKEN_INVALID' });
  const user = data.users.find((u) => u.id === payload.sub);
  if (!user) return ctx.error(403, 'Invalid refresh token', { code: 'TOKEN_INVALID' });
  const expiresInMins = Number.isInteger(body.expiresInMins) && body.expiresInMins >= 1 && body.expiresInMins <= 1440 ? body.expiresInMins : 60;
  const tokens = auth.issue(user, expiresInMins);
  return ctx.json(200, tokens, { 'Set-Cookie': tokenCookies(tokens, expiresInMins) });
};

const logout = (ctx) => ctx.json(200, { message: 'Logged out' }, {
  'Set-Cookie': ['accessToken=; Path=/; Max-Age=0', 'refreshToken=; Path=/; Max-Age=0'],
});

// 403 for an authenticated user without the admin role: the 401 vs 403 distinction.
const admin = (ctx) => {
  const user = requireUser(ctx);
  if (!user) return undefined;
  if (user.role !== 'admin') return ctx.error(403, `User '${user.username}' does not have the admin role`, { code: 'FORBIDDEN' });
  return ctx.json(200, { message: 'Welcome, admin', username: user.username });
};

// Any non-empty bearer token is accepted (httpbin's /bearer); the value is never echoed.
const bearer = (ctx) => {
  const header = ctx.req.headers.authorization;
  if (!header || !/^bearer\s+\S+/i.test(header)) {
    return ctx.error(401, 'Bearer token required', { code: 'TOKEN_REQUIRED', headers: { 'WWW-Authenticate': 'Bearer realm="sut"' } });
  }
  return ctx.json(200, { authenticated: true, token: describeAuth(header) });
};

const basicAuth = (hidden) => (ctx) => {
  const creds = auth.parseBasic(ctx.req.headers.authorization);
  const ok = creds && auth.safeEqual(creds.user, ctx.params.user) && auth.safeEqual(creds.password, ctx.params.password);
  if (ok) return ctx.json(200, { authenticated: true, user: ctx.params.user });
  if (hidden) return ctx.error(404, 'Not Found');
  return ctx.error(401, 'Basic credentials required', { code: 'UNAUTHORIZED', headers: { 'WWW-Authenticate': 'Basic realm="sut"' } });
};

// Missing key: 401. Wrong key: 403.
const apiKey = (ctx) => {
  const key = ctx.req.headers['x-api-key'] || ctx.query.get('apiKey');
  if (!key) return ctx.error(401, 'API key required (x-api-key header or apiKey param)', { code: 'API_KEY_REQUIRED' });
  if (!auth.safeEqual(key, config.apiKey)) return ctx.error(403, 'API key is not valid', { code: 'API_KEY_INVALID' });
  return ctx.json(200, { authenticated: true });
};

const cookies = (ctx) => ctx.json(200, { cookies: auth.parseCookies(ctx.req.headers.cookie) });

const cookieName = /^[A-Za-z0-9_-]{1,64}$/;
const cookieValue = /^[A-Za-z0-9_.~-]{0,256}$/;

const setCookies = (ctx) => {
  const set = [];
  for (const [k, v] of ctx.query) {
    if (['run', 'delayMs', 'status', 'retryAfter', 'format'].includes(k)) continue;
    if (!cookieName.test(k) || !cookieValue.test(v)) return ctx.error(400, `cookie ${k} has characters outside [A-Za-z0-9_.~-]`, { code: 'BAD_COOKIE' });
    set.push(`${k}=${v}; Path=/`);
  }
  return ctx.json(302, { set: set.length }, { Location: '/cookies', 'Set-Cookie': set });
};

const deleteCookies = (ctx) => {
  const names = [...ctx.query.keys()].filter((k) => cookieName.test(k));
  return ctx.json(302, { deleted: names.length }, { Location: '/cookies', 'Set-Cookie': names.map((k) => `${k}=; Path=/; Max-Age=0`) });
};

const routes = [
  { methods: ['POST'], path: '/auth/login', handler: login },
  { methods: ['GET'], path: '/auth/me', handler: me },
  { methods: ['POST'], path: '/auth/refresh', handler: refresh },
  { methods: ['POST'], path: '/auth/logout', handler: logout },
  { methods: ['GET'], path: '/admin', handler: admin },
  { methods: ['GET'], path: '/bearer', handler: bearer },
  { methods: ['GET'], path: '/basic-auth/:user/:password', handler: basicAuth(false) },
  { methods: ['GET'], path: '/hidden-basic-auth/:user/:password', handler: basicAuth(true) },
  { methods: ['GET'], path: '/api-key', handler: apiKey },
  { methods: ['GET'], path: '/cookies', handler: cookies },
  { methods: ['GET'], path: '/cookies/set', handler: setCookies },
  { methods: ['GET'], path: '/cookies/delete', handler: deleteCookies },
];

module.exports = { routes, requireUser };
