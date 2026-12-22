// Response helpers. Every response goes through Ctx so the run's /stats counts each status
// and every body byte, and every error has the same documented body.

const http = require('http');
const crypto = require('crypto');
const stats = require('./stats');

const STATUS_TEXT = http.STATUS_CODES;

// "Not Found" -> "NOT_FOUND"
const codeFor = (status) => (STATUS_TEXT[status] || 'Error').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '');

const escapeXml = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

// The format an error body is written in: the format knob, else the Accept header, else JSON.
const negotiate = (format, accept = '') => {
  if (format) return format;
  const a = String(accept).toLowerCase();
  if (!a || a.includes('application/json') || a.includes('*/*')) return 'json';
  if (a.includes('text/html')) return 'html';
  if (a.includes('xml')) return 'xml';
  if (a.includes('text/plain')) return 'text';
  return 'json';
};

// One error body for every 4xx / 5xx. `message` and `status` keep it compatible with
// dummyjson's shape, so a migrated script's extractors keep working.
const errorBody = (status, message, { code, requestId, details = [] }) => ({
  status,
  title: STATUS_TEXT[status] || 'Error',
  type: 'about:blank',
  detail: message,
  message,
  code: code || codeFor(status),
  requestId,
  details,
});

const renderError = (body, format) => {
  if (format === 'html') {
    return {
      type: 'text/html; charset=utf-8',
      text: `<!doctype html><html><head><title>${body.status} ${escapeXml(body.title)}</title></head>` +
        `<body><h1>${body.status} ${escapeXml(body.title)}</h1><p id="message">${escapeXml(body.message)}</p>` +
        `<p id="code">${escapeXml(body.code)}</p><p id="requestId">${escapeXml(body.requestId)}</p></body></html>`,
    };
  }
  if (format === 'xml') {
    return {
      type: 'application/xml; charset=utf-8',
      text: `<?xml version="1.0" encoding="UTF-8"?><error><status>${body.status}</status>` +
        `<title>${escapeXml(body.title)}</title><message>${escapeXml(body.message)}</message>` +
        `<code>${escapeXml(body.code)}</code><requestId>${escapeXml(body.requestId)}</requestId></error>`,
    };
  }
  if (format === 'text') {
    return { type: 'text/plain; charset=utf-8', text: `${body.status} ${body.title}: ${body.message} (code=${body.code}, requestId=${body.requestId})` };
  }
  return { type: 'application/json', text: JSON.stringify(body) };
};

// The caller's X-Request-Id when it is a sane token, else a fresh one.
const requestIdFor = (req) => {
  const incoming = req.headers['x-request-id'];
  return typeof incoming === 'string' && /^[\w.-]{1,128}$/.test(incoming) ? incoming : crypto.randomUUID();
};

// Tracing headers every response carries, meta and preflight responses included.
const traceHeaders = (requestId, startedAt) => ({
  'X-Request-Id': requestId,
  'Server-Timing': `app;dur=${Date.now() - startedAt}`,
});

class Ctx {
  constructor(req, res, { url, path, knobs, startedAt }) {
    this.req = req;
    this.res = res;
    this.url = url;
    this.path = path;
    this.query = url.searchParams;
    this.knobs = knobs;
    this.run = knobs.run;
    this.startedAt = startedAt;
    this.route = '*';
    this.params = {};
    this.done = false;
    this.requestId = requestIdFor(req);
    this.stats = stats.get(this.run);
  }

  count(outcome) {
    stats.bump(this.stats.responses, `${this.req.method} ${this.route} ${outcome}`);
    stats.bump(this.stats.status, String(outcome));
  }

  baseHeaders(extra = {}) {
    return {
      ...traceHeaders(this.requestId, this.startedAt),
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Expose-Headers': 'X-Request-Id, Server-Timing, Retry-After, ETag, Location',
      ...extra,
    };
  }

  // Writes a complete response. `body` is a string or Buffer (or null for no body).
  send(status, body, contentType, extraHeaders = {}) {
    if (this.done) return;
    this.done = true;
    const headers = this.baseHeaders(extraHeaders);
    const buf = body === null || body === undefined ? null : Buffer.isBuffer(body) ? body : Buffer.from(String(body));
    if (buf && contentType) headers['Content-Type'] = contentType;
    if (buf) headers['Content-Length'] = buf.length;
    if (headers.Location && status >= 300 && status < 400) this.stats.redirects += 1;
    if (headers['Retry-After'] !== undefined) this.stats.retryAfterSent += 1;
    this.res.writeHead(status, headers);
    // HEAD, 204 and 304 never carry a body; Node drops it for HEAD but count only what is sent.
    const sendsBody = buf && this.req.method !== 'HEAD' && status !== 204 && status !== 304;
    if (sendsBody) this.stats.bytesOut += buf.length;
    this.res.end(sendsBody ? buf : undefined);
    this.count(status);
  }

  json(status, value, extraHeaders) {
    this.send(status, JSON.stringify(value), 'application/json', extraHeaders);
  }

  // The standard error response. Retry-After is added only when the retryAfter knob is set.
  error(status, message = STATUS_TEXT[status] || 'Error', { code, details, headers = {} } = {}) {
    const body = errorBody(status, message, { code, requestId: this.requestId, details });
    const { type, text } = renderError(body, negotiate(this.knobs.format, this.req.headers.accept));
    const extra = { ...headers };
    if (this.knobs.retryAfter !== undefined && (status === 429 || status === 503 || status >= 300 && status < 400)) {
      extra['Retry-After'] = String(this.knobs.retryAfter);
    }
    this.send(status, text, type, extra);
  }

  // A failure below HTTP (reset, empty reply, ...): counted under the fault name.
  fault(name) {
    this.done = true;
    stats.bump(this.stats.faults, name);
    this.count(name);
  }
}

module.exports = { Ctx, STATUS_TEXT, codeFor, errorBody, negotiate, renderError, requestIdFor, traceHeaders };
