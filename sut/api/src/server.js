// HTTP server and router. Every request is counted under its run id; meta endpoints
// (/, /healthz, /stats, /reset) are not, so polling them never changes a run's figures.

const http = require('http');
const config = require('./config');
const knobsLib = require('./knobs');
const stats = require('./stats');
const { Ctx, requestIdFor, traceHeaders, errorBody, renderError, negotiate } = require('./respond');
const { BodyError } = require('./body');
const { log, describeAuth } = require('./log');
const status = require('./routes/status');
const resources = require('./routes/resources');
const authRoutes = require('./routes/auth');
const content = require('./routes/content');
const jsonplaceholder = require('./routes/jsonplaceholder');

// :name matches one non-empty segment; :name* (last segment only) matches the non-empty rest of the path.
const compile = (route) => ({ ...route, segments: route.path.split('/') });

// Params when path matches the route's segments, else null. Plain string comparison, no RegExp.
const matchSegments = (segments, parts) => {
  const params = {};
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (seg.startsWith(':') && seg.endsWith('*')) {
      const rest = parts.slice(i).join('/');
      if (!rest) return null;
      params[seg.slice(1, -1)] = rest;
      return params;
    }
    if (i >= parts.length) return null;
    if (seg.startsWith(':')) {
      if (!parts[i]) return null;
      params[seg.slice(1)] = parts[i];
    } else if (seg !== parts[i]) {
      return null;
    }
  }
  return parts.length === segments.length ? params : null;
};

const ROUTES = [...status.routes, ...authRoutes.routes, ...resources.routes, ...jsonplaceholder.routes, ...content.routes].map(compile);

// The first route whose path matches, plus every method the path allows (for 405 / Allow).
const match = (path, method) => {
  const allowed = new Set();
  const parts = path.split('/');
  for (const route of ROUTES) {
    const params = matchSegments(route.segments, parts);
    if (!params) continue;
    route.methods.forEach((x) => allowed.add(x));
    const wants = method === 'HEAD' ? 'GET' : method;
    if (route.methods.includes(wants)) return { route, params, allowed };
  }
  return { route: null, allowed };
};

const ENDPOINTS = {
  status: {
    'ANY /http/<code>[/<message>]': 'Answers with that status (200-599). 3xx carry Location (?location=/path, default /http/200), 401 WWW-Authenticate, 405 Allow. /status/<code> is an alias.',
    'ANY /mix?weights=200:90,500:5,404:5': 'Fixed ratio per run, evenly interleaved (no randomness): every 100 requests give exactly 90/5/5.',
    'GET /redirect/<n>': 'Chain of n redirects ending at /http/200 (?redirectStatus=301|302|303|307|308). The query string is carried to every hop.',
    'ANY /redirect-to?url=/path': 'One redirect to a path on this host.',
    'GET /etag/<tag>': 'ETag; If-None-Match match -> 304, If-Match mismatch -> 412.',
    'ANY /delay/<ms>': '200 after ms.',
    'GET /drip?ttfbMs=&durationMs=&chunks=&bytes=': 'Headers after ttfbMs, then the body spread over durationMs.',
    'GET /chunked?chunks=&size=&intervalMs=': 'Chunked transfer encoding.',
    'ANY /fault/{hang,reset,empty,truncated}': 'Failures below HTTP: no response (?ms=), TCP reset, connection closed with no reply, body shorter than Content-Length.',
    'ANY /fault/malformed-json': '200 with a broken JSON body.',
  },
  resources: {
    '/products, /users, /posts, /comments, /todos, /carts': 'dummyjson shapes. GET list (?limit=&skip=&select=&sortBy=&order=), GET /<id>, GET /search?q=, POST /add, PUT|PATCH|DELETE /<id>. Writes are validated (400 / 409 / 415 / 422) but not persisted.',
    'GET /products/categories, /products/category-list, /products/category/<slug>': 'Categories.',
    'POST /orders': 'Bearer token required. 201, or 400 / 401 / 409 (stock) / 422.',
    '/auth/<resource>': 'Any resource path behind a bearer token, e.g. /auth/products/1.',
    '/jp/{posts,comments,users,albums,photos,todos}': 'jsonplaceholder shapes (bare arrays, ?field=value filters, POST 201 echo, PUT/PATCH/DELETE), plus /jp/users/<id>/{posts,todos,albums}, /jp/posts/<id>/comments, /jp/albums/<id>/photos.',
  },
  auth: {
    'POST /auth/login': '{ username, password, expiresInMins } -> accessToken / refreshToken (also set as cookies). Demo user: emilys / emilyspass; others <username>pass.',
    'GET /auth/me, POST /auth/refresh, POST /auth/logout': 'Session endpoints.',
    'GET /admin': '401 without a token, 403 unless the user is an admin (emilys is).',
    'GET /bearer, /basic-auth/<u>/<p>, /hidden-basic-auth/<u>/<p>, /api-key': 'Auth schemes (API key: x-api-key: sut-demo-key; missing -> 401, wrong -> 403).',
    'GET /cookies, /cookies/set?k=v, /cookies/delete?k': 'Cookies.',
  },
  content: {
    'ANY /echo, /anything[/*], /get, /post, /put, /patch, /delete': 'Echo of method, query, headers (credentials masked), body size and sha256.',
    'GET /headers': 'Request headers (credentials masked).',
    'GET /ip': 'Client address as the SUT sees it.',
    'POST /form, POST /upload': 'urlencoded form echo; multipart upload -> size and sha256 per file.',
    'GET /bytes/<n>?seed=&gzip=1': 'n deterministic bytes.',
    'GET /gzip, /html, /xml, /text, /json': 'Content types.',
  },
  knobs: {
    run: 'Run id the request is counted under in /stats.',
    delayMs: 'Wait before handling (any endpoint).',
    status: 'Answer with this status instead of running the endpoint (any endpoint).',
    retryAfter: 'Add Retry-After to a 3xx / 429 / 503. Never sent otherwise.',
    format: 'Error body format: json (default) | html | xml | text. Accept is honoured too.',
    headers: 'Each knob also works as an x-sut-* header (x-sut-run, x-sut-delay-ms, x-sut-status, x-sut-retry-after, x-sut-format), which wins over the query. Use headers to vary a knob while keeping one URL.',
  },
  errors: 'Every 4xx / 5xx body: { status, title, type, detail, message, code, requestId, details[] }. X-Request-Id and Server-Timing on every response.',
  meta: { 'GET /stats?run=<id>': 'Server-side counts for a run (no run: run ids).', 'POST /reset?run=<id>': 'Clears one run (no run: all).', 'GET /healthz': 'Liveness.' },
};

// Meta responses are never counted in /stats but still carry the tracing headers.
const sendMeta = (req, res, code, body, startedAt = Date.now()) => {
  res.writeHead(code, {
    ...traceHeaders(requestIdFor(req), startedAt),
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
  });
  res.end(JSON.stringify(body));
};

const stripBase = (pathname, basePath) =>
  basePath && pathname.startsWith(basePath) ? pathname.slice(basePath.length) || '/' : pathname;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const createServer = ({ basePath = process.env.SUT_BASE_PATH || '' } = {}) => {
  const handle = async (req, res) => {
    const startedAt = Date.now();
    const meta = (code, body) => sendMeta(req, res, code, body, startedAt);
    let url;
    try {
      url = new URL(req.url, 'http://sut.local');
    } catch {
      return meta(400, { error: 'bad request URL' });
    }
    const path = stripBase(url.pathname, basePath);

    if (path === '/' && req.method === 'GET') return meta(200, { service: 'bstackdemo API SUT', ...ENDPOINTS });
    if (path === '/healthz') return meta(200, { status: 'ok' });
    if (path === '/stats' && req.method === 'GET') {
      const run = url.searchParams.get('run') || undefined;
      if (run !== undefined && !stats.isValidRun(run)) return meta(400, { error: `run must be at most ${stats.MAX_RUN_LENGTH} characters` });
      if (!run) return meta(200, { runs: stats.list() });
      const snapshot = stats.snapshot(run);
      return snapshot ? meta(200, { run, ...snapshot }) : meta(404, { error: `no stats for run "${run}"` });
    }
    if (path === '/reset' && req.method === 'POST') {
      const run = url.searchParams.get('run') || undefined;
      if (run !== undefined && !stats.isValidRun(run)) return meta(400, { error: `run must be at most ${stats.MAX_RUN_LENGTH} characters` });
      stats.reset(run);
      status.resetMixes(run);
      return meta(200, { reset: run || 'all' });
    }
    // CORS preflight from the browser console page.
    if (req.method === 'OPTIONS' && req.headers['access-control-request-method']) {
      res.writeHead(204, {
        ...traceHeaders(requestIdFor(req), startedAt),
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': '*',
        'Access-Control-Max-Age': '600',
      });
      return res.end();
    }

    const params = knobsLib.withHeaderKnobs(url.searchParams, req.headers);
    // An invalid run id has no run to be counted under, so it is answered before a stats context
    // exists; counting it under the default run would mix it into untagged traffic.
    if (params.get('run') && !stats.isValidRun(params.get('run'))) {
      const body = errorBody(400, `run must be at most ${stats.MAX_RUN_LENGTH} characters`, { code: 'BAD_KNOB', requestId: requestIdFor(req) });
      const format = knobsLib.FORMATS.has(params.get('format')) ? params.get('format') : undefined;
      const { type, text } = renderError(body, negotiate(format, req.headers.accept));
      res.writeHead(400, { ...traceHeaders(body.requestId, startedAt), 'Content-Type': type, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
      return res.end(text);
    }
    let knobs;
    let knobError;
    try {
      knobs = knobsLib.parse(params);
    } catch (err) {
      if (!(err instanceof knobsLib.KnobError)) throw err;
      knobs = { run: params.get('run') || undefined, delayMs: 0 };
      knobError = err;
    }
    const ctx = new Ctx(req, res, { url, path, knobs, startedAt });
    const s = ctx.stats;
    s.requests += 1;
    s.inFlight += 1;
    s.peakConcurrent = Math.max(s.peakConcurrent, s.inFlight);
    if (req.headers.authorization) s.authHeaders += 1;
    res.once('close', () => { s.inFlight -= 1; });

    try {
      let { route, params: routeParams, allowed } = match(path, req.method);
      let protectedRoute = false;
      // dummyjson's /auth/<resource>: any resource path behind a bearer token.
      if (!route && !allowed.size && path.startsWith('/auth/')) {
        ({ route, params: routeParams, allowed } = match(path.slice(5), req.method));
        protectedRoute = Boolean(route || allowed.size);
      }
      ctx.route = route ? (protectedRoute ? `/auth${route.path}` : route.path) : allowed.size ? path : '*';
      ctx.params = routeParams || {};

      if (knobError) return ctx.error(400, knobError.message, { code: 'BAD_KNOB' });
      if (knobs.delayMs) {
        await sleep(knobs.delayMs);
        if (req.socket.destroyed) return ctx.fault('client_aborted');
      }
      if (knobs.status !== undefined) return status.respondWithStatus(ctx, knobs.status);
      if (!route) {
        if (allowed.size) {
          const allow = [...allowed, ...(allowed.has('GET') ? ['HEAD'] : [])].join(', ');
          return ctx.error(405, `${req.method} is not allowed on ${path}`, { code: 'METHOD_NOT_ALLOWED', headers: { Allow: allow } });
        }
        return ctx.error(404, `Route ${req.method} ${path} not found`, { code: 'ROUTE_NOT_FOUND' });
      }
      if (protectedRoute && !authRoutes.requireUser(ctx)) return undefined;
      return await route.handler(ctx);
    } catch (err) {
      if (err instanceof BodyError) return ctx.error(err.status, err.message, { code: err.code });
      if (err instanceof knobsLib.KnobError) return ctx.error(400, err.message, { code: 'BAD_KNOB' });
      log('handler_error', { path, error: err.message });
      return ctx.error(500, 'Internal error in the SUT itself (not a requested status)', { code: 'SUT_INTERNAL_ERROR' });
    } finally {
      if (config.logEachRequest) {
        log('request', { method: req.method, path, run: knobs.run, status: res.statusCode, ms: Date.now() - startedAt, auth: describeAuth(req.headers.authorization) });
      }
    }
  };

  // Plaintext by design: TLS is terminated by the load balancer in front of the SUT.
  // nosemgrep: problem-based-packs.insecure-transport.js-node.using-http-server.using-http-server
  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      log('fatal_request', { error: err.message });
      if (!res.headersSent) sendMeta(req, res, 500, { error: 'internal error' });
    });
  });
  server.keepAliveTimeout = config.keepAliveTimeoutMs;
  server.headersTimeout = config.keepAliveTimeoutMs + 1000;
  // Requests may legitimately wait up to maxDelayMs; leave headroom over that.
  server.requestTimeout = config.maxDelayMs * 2 + 60000;
  return server;
};

module.exports = { createServer, ROUTES, ENDPOINTS };
