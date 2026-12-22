// Status codes, redirects, conditional requests, faults below HTTP, and fixed-ratio mixes.
// Every outcome is chosen by the request, never by chance or by load: nothing here throttles.

const config = require('../config');
const { readInt, KnobError } = require('../knobs');
const { STATUS_TEXT } = require('../respond');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Relative, same-host paths only, so /redirect-to cannot be used as an open redirect.
// Only printable ASCII is allowed: browsers strip e.g. a tab, turning "/\t/x" into "//x", and Node
// throws on a non-ASCII header value such as "/€", which would leave the request with no response.
const safeLocation = (value) => {
  if (typeof value !== 'string' || !/^\/(?![/\\])/.test(value) || /[^\x21-\x7e]|\\/.test(value)) return false;
  try {
    return new URL(value, 'http://sut.local').origin === 'http://sut.local';
  } catch {
    return false;
  }
};

// Carries the query string (run id, knobs) onto the next hop, so every hop of a redirect
// chain is counted under the same run.
const withQuery = (ctx, path) => {
  const q = ctx.url.search;
  if (!q) return path;
  return path.includes('?') ? `${path}&${q.slice(1)}` : `${path}${q}`;
};

const REDIRECT_CODES = new Set([300, 301, 302, 303, 305, 307, 308]);

// Location plus Retry-After when the retryAfter knob asks for it (the knob covers every 3xx).
const redirectHeaders = (ctx, location) => {
  const headers = { Location: location };
  if (ctx.knobs.retryAfter !== undefined) headers['Retry-After'] = String(ctx.knobs.retryAfter);
  return headers;
};

// The response for an explicit status, shared by /http/<code> and the global `status` knob.
const respondWithStatus = (ctx, status, message) => {
  const text = message || STATUS_TEXT[status] || '';
  if (status === 204) return ctx.send(204, null);
  if (status === 304) return ctx.send(304, null);
  if (status >= 300 && status < 400) {
    const location = ctx.query.get('location') || '/http/200';
    if (!safeLocation(location)) return ctx.error(400, 'location must be a path on this host, e.g. /http/200', { code: 'BAD_KNOB' });
    const headers = REDIRECT_CODES.has(status) ? { Location: withQuery(ctx, location) } : {};
    if (ctx.knobs.retryAfter !== undefined) headers['Retry-After'] = String(ctx.knobs.retryAfter);
    return ctx.json(status, { status, message: text }, headers);
  }
  if (status < 400) {
    const headers = status === 206 ? { 'Content-Range': 'bytes 0-31/1024', 'Accept-Ranges': 'bytes' } : {};
    return ctx.json(status, { status, message: text }, headers);
  }
  const headers = {};
  if (status === 401) headers['WWW-Authenticate'] = 'Bearer realm="sut"';
  if (status === 405) headers.Allow = 'GET, POST';
  if (status === 407) headers['Proxy-Authenticate'] = 'Basic realm="sut"';
  if (status === 416) headers['Content-Range'] = 'bytes */0';
  return ctx.error(status, text, { headers });
};

const parseStatus = (ctx, raw) => {
  const status = Number(raw);
  if (!/^\d{3}$/.test(raw) || status < 200 || status > 599) {
    ctx.error(400, 'status must be 200-599 (1xx cannot be sent as a final response)', { code: 'BAD_STATUS' });
    return null;
  }
  return status;
};

const httpStatus = (ctx) => {
  const status = parseStatus(ctx, ctx.params.code);
  if (status === null) return undefined;
  let message;
  if (ctx.params.message !== undefined) {
    try {
      message = decodeURIComponent(ctx.params.message).slice(0, 200);
    } catch {
      return ctx.error(400, 'message is not valid percent-encoding', { code: 'BAD_MESSAGE' });
    }
  }
  return respondWithStatus(ctx, status, message);
};

const redirectChain = (ctx) => {
  const n = Number(ctx.params.n);
  if (!Number.isInteger(n) || n < 1 || n > config.maxRedirects) {
    return ctx.error(400, `n must be 1-${config.maxRedirects}`, { code: 'BAD_KNOB' });
  }
  const code = readInt(ctx.query, 'redirectStatus', { min: 300, max: 308 }) ?? 302;
  if (!REDIRECT_CODES.has(code) || code === 300 || code === 305) {
    return ctx.error(400, 'redirectStatus must be 301, 302, 303, 307 or 308', { code: 'BAD_KNOB' });
  }
  const next = n > 1 ? `/redirect/${n - 1}` : '/http/200';
  return ctx.json(code, { status: code, remaining: n - 1, location: next }, redirectHeaders(ctx, withQuery(ctx, next)));
};

const redirectTo = (ctx) => {
  const url = ctx.query.get('url');
  if (!safeLocation(url)) return ctx.error(400, 'url must be a path on this host, e.g. /products/1', { code: 'BAD_KNOB' });
  const code = readInt(ctx.query, 'redirectStatus', { min: 300, max: 308 }) ?? 302;
  if (![301, 302, 303, 307, 308].includes(code)) return ctx.error(400, 'redirectStatus must be 301, 302, 303, 307 or 308', { code: 'BAD_KNOB' });
  return ctx.json(code, { status: code, location: url }, redirectHeaders(ctx, url));
};

const etag = (ctx) => {
  const tag = `"${ctx.params.tag}"`;
  const ifNoneMatch = ctx.req.headers['if-none-match'];
  const ifMatch = ctx.req.headers['if-match'];
  const listHas = (header) => header.split(',').map((s) => s.trim().replace(/^W\//, '')).some((t) => t === tag || t === '*');
  if (ifNoneMatch && listHas(ifNoneMatch)) return ctx.send(304, null, null, { ETag: tag });
  if (ifMatch && !listHas(ifMatch)) return ctx.error(412, `If-Match does not match ${tag}`, { headers: { ETag: tag } });
  return ctx.json(200, { etag: tag }, { ETag: tag });
};

const delay = async (ctx) => {
  const ms = Number(ctx.params.ms);
  if (!Number.isInteger(ms) || ms < 0 || ms > config.maxDelayMs) return ctx.error(400, `ms must be 0-${config.maxDelayMs}`, { code: 'BAD_KNOB' });
  await sleep(ms);
  return ctx.json(200, { delayMs: ms });
};

// ---- Faults below HTTP: LT reports these as code 0 / "Non-HTTP Error" (except malformed). ----

const hang = (ctx) => {
  const ms = readInt(ctx.query, 'ms', { max: config.maxDelayMs }) ?? config.maxDelayMs;
  ctx.fault('hang');
  const timer = setTimeout(() => ctx.req.socket.destroy(), ms);
  ctx.req.socket.once('close', () => clearTimeout(timer));
};

const reset = (ctx) => {
  ctx.fault('reset');
  ctx.req.socket.resetAndDestroy();
};

const empty = (ctx) => {
  ctx.fault('empty');
  ctx.req.socket.destroy();
};

const malformedJson = (ctx) => {
  ctx.send(200, '{"id": 1, "title": "Classic Mascara 1", "price": ', 'application/json');
  ctx.stats.faults.malformed = (ctx.stats.faults.malformed || 0) + 1;
};

const truncated = (ctx) => {
  ctx.fault('truncated');
  const body = Buffer.from('{"id":1,"title":"truncated body: the server promised more bytes than it sent"}');
  ctx.res.writeHead(200, { ...ctx.baseHeaders(), 'Content-Type': 'application/json', 'Content-Length': body.length * 2 });
  ctx.res.write(body, () => ctx.req.socket.destroy());
};

// Headers after ttfbMs, then `bytes` of body in `chunks` pieces spread over durationMs:
// separates time-to-first-byte (waiting) from receiving time.
const drip = async (ctx) => {
  const ttfbMs = readInt(ctx.query, 'ttfbMs', { max: config.maxDelayMs }) ?? 0;
  const durationMs = readInt(ctx.query, 'durationMs', { max: config.maxDelayMs }) ?? 1000;
  const chunks = readInt(ctx.query, 'chunks', { min: 1, max: config.maxChunks }) ?? 10;
  const bytes = readInt(ctx.query, 'bytes', { min: chunks, max: config.maxBytes }) ?? Math.max(chunks, 100);
  if (ttfbMs) await sleep(ttfbMs);
  // A client that gives up is counted as a client_aborted fault (faults are also in `responses`).
  if (ctx.req.socket.destroyed) return ctx.fault('client_aborted');
  ctx.done = true;
  ctx.res.writeHead(200, { ...ctx.baseHeaders(), 'Content-Type': 'application/octet-stream', 'Content-Length': bytes });
  const per = Math.floor(bytes / chunks);
  const gap = chunks > 1 ? durationMs / (chunks - 1) : 0;
  for (let i = 0; i < chunks; i += 1) {
    if (i > 0 && gap) await sleep(gap);
    if (ctx.res.destroyed) return ctx.fault('client_aborted');
    const size = i === chunks - 1 ? bytes - per * (chunks - 1) : per;
    ctx.res.write(Buffer.alloc(size, 0x2a));
    ctx.stats.bytesOut += size;
  }
  ctx.res.end();
  return ctx.count(200);
};

// Chunked transfer encoding (no Content-Length): n chunks of size bytes, intervalMs apart.
const chunked = async (ctx) => {
  const n = readInt(ctx.query, 'chunks', { min: 1, max: config.maxChunks }) ?? 5;
  const size = readInt(ctx.query, 'size', { min: 1, max: config.maxBytes }) ?? 64;
  const intervalMs = readInt(ctx.query, 'intervalMs', { max: config.maxDelayMs }) ?? 100;
  if (n * size > config.maxBytes) return ctx.error(400, `chunks x size must be at most ${config.maxBytes}`, { code: 'BAD_KNOB' });
  ctx.done = true;
  ctx.res.writeHead(200, { ...ctx.baseHeaders(), 'Content-Type': 'text/plain; charset=utf-8' });
  for (let i = 0; i < n; i += 1) {
    if (i > 0 && intervalMs) await sleep(intervalMs);
    if (ctx.res.destroyed) return ctx.fault('client_aborted');
    ctx.res.write(Buffer.alloc(size, 0x61 + (i % 26)));
    ctx.stats.bytesOut += size;
  }
  ctx.res.end();
  return ctx.count(200);
};

// ---- /mix: a fixed status ratio per run, interleaved evenly (smooth weighted round robin). ----

const mixes = new Map();
const MAX_MIXES = 1000;

const parseWeights = (raw) => {
  if (!raw) throw new KnobError('weights is required, e.g. weights=200:90,500:5,404:5');
  const entries = raw.split(',').map((pair) => {
    const m = /^(\d{3}):(\d{1,6})$/.exec(pair.trim());
    if (!m) throw new KnobError(`weights entry "${pair}" must look like 200:90`);
    const status = Number(m[1]);
    if (status < 200 || status > 599) throw new KnobError(`weights status ${status} must be 200-599`);
    return { status, weight: Number(m[2]) };
  }).filter((e) => e.weight > 0);
  if (entries.length === 0) throw new KnobError('weights must have at least one non-zero weight');
  if (entries.length > 20) throw new KnobError('weights may list at most 20 statuses');
  return entries;
};

const nextMixStatus = (key, entries) => {
  let state = mixes.get(key);
  if (!state) {
    state = entries.map((e) => ({ ...e, current: 0 }));
    mixes.set(key, state);
    while (mixes.size > MAX_MIXES) mixes.delete(mixes.keys().next().value);
  }
  const total = state.reduce((s, e) => s + e.weight, 0);
  let best = state[0];
  for (const e of state) {
    e.current += e.weight;
    if (e.current > best.current) best = e;
  }
  best.current -= total;
  return best.status;
};

const mix = (ctx) => {
  let entries;
  try {
    entries = parseWeights(ctx.query.get('weights'));
  } catch (err) {
    if (err instanceof KnobError) return ctx.error(400, err.message, { code: 'BAD_KNOB' });
    throw err;
  }
  const key = `${ctx.run || ''}|${entries.map((e) => `${e.status}:${e.weight}`).join(',')}`;
  return respondWithStatus(ctx, nextMixStatus(key, entries));
};

const resetMixes = (run) => {
  if (run === undefined) return mixes.clear();
  for (const key of mixes.keys()) if (key.startsWith(`${run}|`)) mixes.delete(key);
  return undefined;
};

const ANY = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

const routes = [
  { methods: ANY, path: '/http/:code', handler: httpStatus },
  { methods: ANY, path: '/http/:code/:message', handler: httpStatus },
  { methods: ANY, path: '/status/:code', handler: httpStatus },
  { methods: ANY, path: '/mix', handler: mix },
  { methods: ['GET'], path: '/redirect/:n', handler: redirectChain },
  { methods: ANY, path: '/redirect-to', handler: redirectTo },
  { methods: ['GET', 'PUT', 'PATCH', 'DELETE'], path: '/etag/:tag', handler: etag },
  { methods: ANY, path: '/delay/:ms', handler: delay },
  { methods: ['GET'], path: '/drip', handler: drip },
  { methods: ['GET'], path: '/chunked', handler: chunked },
  { methods: ANY, path: '/fault/hang', handler: hang },
  { methods: ANY, path: '/fault/reset', handler: reset },
  { methods: ANY, path: '/fault/empty', handler: empty },
  { methods: ANY, path: '/fault/malformed-json', handler: malformedJson },
  { methods: ANY, path: '/fault/truncated', handler: truncated },
];

module.exports = { routes, respondWithStatus, resetMixes, safeLocation, parseWeights };
