// Echo, uploads, sized and compressed bodies, and the non-JSON content types.

const crypto = require('crypto');
const zlib = require('zlib');
const config = require('../config');
const { readBody, readForm, parseMultipart, mediaType, BodyError } = require('../body');
const { describeAuth } = require('../log');

const SENSITIVE = new Set(['authorization', 'proxy-authorization', 'cookie', 'x-api-key']);

// Request headers as received, with credentials replaced by scheme / length / hash.
const safeHeaders = (headers) =>
  Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, SENSITIVE.has(k) ? describeAuth(String(v)) : v]));

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// Echoes what the server received: method, path, query, headers (credentials masked), and
// the body as text / JSON plus its size and hash, so a script can check what it sent.
const echo = async (ctx) => {
  const buf = await readBody(ctx);
  const type = mediaType(ctx.req);
  let json;
  if (type === 'application/json' && buf.length) {
    try {
      json = JSON.parse(buf.toString('utf8'));
    } catch {
      json = null;
    }
  }
  return ctx.json(200, {
    method: ctx.req.method,
    path: ctx.path,
    args: Object.fromEntries(ctx.query),
    headers: safeHeaders(ctx.req.headers),
    contentType: type || null,
    bodyBytes: buf.length,
    bodySha256: sha256(buf),
    data: buf.length <= 65536 ? buf.toString('utf8') : null,
    json,
    requestId: ctx.requestId,
  });
};

// The client address as the SUT sees it (the load balancer's X-Forwarded-For when present).
const ip = (ctx) => ctx.json(200, { origin: String(ctx.req.headers['x-forwarded-for'] || ctx.req.socket.remoteAddress || '').split(',')[0].trim() });

const headers = (ctx) => ctx.json(200, { headers: safeHeaders(ctx.req.headers) });

const form = async (ctx) => {
  const type = mediaType(ctx.req);
  if (type !== 'application/x-www-form-urlencoded') {
    throw new BodyError(415, `Content-Type must be application/x-www-form-urlencoded, got "${type}"`, 'UNSUPPORTED_MEDIA_TYPE');
  }
  return ctx.json(200, { form: await readForm(ctx) });
};

const upload = async (ctx) => {
  const type = mediaType(ctx.req);
  if (type !== 'multipart/form-data') {
    throw new BodyError(415, `Content-Type must be multipart/form-data, got "${type || 'none'}"`, 'UNSUPPORTED_MEDIA_TYPE');
  }
  const parts = parseMultipart(await readBody(ctx), ctx.req.headers['content-type']);
  const files = parts.filter((p) => p.filename !== undefined);
  if (files.length === 0) return ctx.error(400, 'No file part in the upload', { code: 'NO_FILE' });
  return ctx.json(201, {
    files: files.map((p) => ({ field: p.name, filename: p.filename, contentType: p.contentType || null, size: p.content.length, sha256: sha256(p.content) })),
    fields: Object.fromEntries(parts.filter((p) => p.filename === undefined).map((p) => [p.name, p.content.toString('utf8')])),
  });
};

// True when Accept-Encoding gives gzip a non-zero q (RFC 9110). An explicit gzip entry wins over
// `*`, so `gzip;q=0, *;q=1` means "never gzip".
const acceptsGzip = (header) => {
  const q = {};
  for (const entry of String(header || '').split(',')) {
    const [token, ...params] = entry.trim().toLowerCase().split(';');
    const weight = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    q[token] = weight === undefined ? 1 : Number(weight.slice(2));
  }
  const gzip = 'gzip' in q ? q.gzip : q['*'];
  return gzip !== undefined && gzip > 0;
};

// n deterministic bytes (seeded), optionally gzipped when the client accepts it and ?gzip=1.
const bytes = (ctx) => {
  const n = Number(ctx.params.n);
  if (!/^\d+$/.test(ctx.params.n) || n > config.maxBytes) return ctx.error(400, `n must be 0-${config.maxBytes}`, { code: 'BAD_KNOB' });
  const seed = ctx.query.get('seed') || 'sut';
  const out = Buffer.alloc(n);
  let block = Buffer.alloc(0);
  for (let i = 0, counter = 0; i < n; i += 1) {
    if (i % 32 === 0) block = crypto.createHash('sha256').update(`${seed}:${counter++}`).digest();
    out[i] = block[i % 32];
  }
  const wantsGzip = ctx.query.get('gzip') === '1' && acceptsGzip(ctx.req.headers['accept-encoding']);
  if (wantsGzip) return ctx.send(200, zlib.gzipSync(out), 'application/octet-stream', { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
  return ctx.send(200, out, 'application/octet-stream');
};

const SAMPLE = { id: 1, title: 'Classic Mascara 1', price: 9.99, tags: ['beauty', 'mascara'] };

const gzip = (ctx) => {
  const body = zlib.gzipSync(JSON.stringify({ gzipped: true, ...SAMPLE }));
  return ctx.send(200, body, 'application/json', { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
};

const html = (ctx) => ctx.send(200, `<!doctype html><html><head><title>SUT ${SAMPLE.title}</title></head><body><h1 id="title">${SAMPLE.title}</h1><p id="price">${SAMPLE.price}</p></body></html>`, 'text/html; charset=utf-8');
const xml = (ctx) => ctx.send(200, `<?xml version="1.0" encoding="UTF-8"?><product><id>1</id><title>${SAMPLE.title}</title><price>${SAMPLE.price}</price></product>`, 'application/xml; charset=utf-8');
const text = (ctx) => ctx.send(200, `${SAMPLE.title} costs ${SAMPLE.price}`, 'text/plain; charset=utf-8');
const json = (ctx) => ctx.json(200, SAMPLE);

const ANY = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

const routes = [
  { methods: ANY, path: '/echo', handler: echo },
  { methods: ANY, path: '/anything', handler: echo },
  { methods: ANY, path: '/anything/:rest*', handler: echo },
  { methods: ['GET'], path: '/ip', handler: ip },
  { methods: ['GET'], path: '/get', handler: echo },
  { methods: ['POST'], path: '/post', handler: echo },
  { methods: ['PUT'], path: '/put', handler: echo },
  { methods: ['PATCH'], path: '/patch', handler: echo },
  { methods: ['DELETE'], path: '/delete', handler: echo },
  { methods: ['GET'], path: '/headers', handler: headers },
  { methods: ['POST'], path: '/form', handler: form },
  { methods: ['POST'], path: '/upload', handler: upload },
  { methods: ['GET'], path: '/bytes/:n', handler: bytes },
  { methods: ['GET'], path: '/gzip', handler: gzip },
  { methods: ['GET'], path: '/html', handler: html },
  { methods: ['GET'], path: '/xml', handler: xml },
  { methods: ['GET'], path: '/text', handler: text },
  { methods: ['GET'], path: '/json', handler: json },
];

module.exports = { routes, safeHeaders };
