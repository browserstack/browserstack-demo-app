const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { start, request, stats } = require('./helpers');

let sut;
before(async () => { sut = await start(); });
after(async () => { await sut.close(); });
beforeEach(() => stats.reset());

const get = (path, opts) => request(sut.port, path, opts);

test('/http/<code> answers every 2xx-5xx code with the standard error body for 4xx/5xx', async () => {
  for (const code of [200, 201, 202, 206, 400, 401, 403, 404, 405, 408, 409, 410, 413, 415, 422, 429, 500, 501, 502, 503, 504]) {
    const r = await get(`/http/${code}?run=codes`);
    assert.equal(r.status, code);
    assert.equal(r.json.status, code);
    if (code >= 400) {
      assert.equal(r.json.title, require('http').STATUS_CODES[code]);
      assert.equal(r.json.message, r.json.detail);
      assert.match(r.json.code, /^[A-Z0-9_]+$/);
      assert.equal(r.json.requestId, r.headers['x-request-id']);
      assert.deepEqual(r.json.details, []);
    }
  }
  const s = stats.snapshot('codes');
  assert.equal(s.requests, 21);
  assert.equal(s.status['404'], 1);
  assert.equal(s.responses['GET /http/:code 503'], 1);
});

test('204 and 304 have no body; 1xx and out-of-range codes are a 400', async () => {
  const r204 = await get('/http/204');
  assert.equal(r204.status, 204);
  assert.equal(r204.body.length, 0);
  assert.equal((await get('/http/304')).body.length, 0);
  assert.equal((await get('/http/101')).status, 400);
  assert.equal((await get('/http/600')).status, 400);
  assert.equal((await get('/http/abc')).status, 400);
});

test('dummyjson-style /http/<code>/<message> and the httpbin /status alias', async () => {
  const r = await get('/http/404/Not%20Found');
  assert.equal(r.status, 404);
  assert.equal(r.json.message, 'Not Found');
  const custom = await get('/http/500/Server%20Error');
  assert.equal(custom.json.message, 'Server Error');
  assert.equal((await get('/status/503')).status, 503);
});

test('status-specific headers: 401 WWW-Authenticate, 405 Allow, 3xx Location', async () => {
  assert.match((await get('/http/401')).headers['www-authenticate'], /^Bearer/);
  assert.equal((await get('/http/405')).headers.allow, 'GET, POST');
  const r = await get('/http/301?run=x');
  assert.equal(r.headers.location, '/http/200?run=x');
  assert.equal((await get('/http/302?location=//evil.example')).status, 400);
});

test('429 and 503 carry Retry-After only when asked for', async () => {
  assert.equal((await get('/http/429')).headers['retry-after'], undefined);
  assert.equal((await get('/http/503')).headers['retry-after'], undefined);
  assert.equal((await get('/http/429?retryAfter=7')).headers['retry-after'], '7');
  assert.equal((await get('/http/503', { headers: { 'x-sut-retry-after': '3' } })).headers['retry-after'], '3');
  assert.equal((await get('/http/404?retryAfter=7')).headers['retry-after'], undefined);
});

test('nothing throttles: 500 rapid requests are all 200', async () => {
  const results = await Promise.all(Array.from({ length: 500 }, () => get('/products/1?run=burst')));
  assert.equal(results.filter((r) => r.status === 200).length, 500);
  assert.equal(stats.snapshot('burst').status['200'], 500);
  assert.equal(stats.snapshot('burst').status['429'], undefined);
});

test('error body format follows the format knob, then Accept', async () => {
  const xml = await get('/http/503?format=xml');
  assert.match(xml.headers['content-type'], /application\/xml/);
  assert.match(xml.text, /<status>503<\/status>/);
  const html = await get('/http/404', { headers: { accept: 'text/html' } });
  assert.match(html.text, /<h1>404 Not Found<\/h1>/);
  const text = await get('/http/500', { headers: { 'x-sut-format': 'text' } });
  assert.match(text.text, /^500 Internal Server Error: /);
  assert.equal((await get('/http/500?format=yaml')).status, 400);
});

test('global knobs: status overrides any endpoint, delayMs delays it, bad knobs are a 400', async () => {
  const forced = await get('/products/1', { headers: { 'x-sut-status': '503' } });
  assert.equal(forced.status, 503);
  assert.equal(forced.json.code, 'SERVICE_UNAVAILABLE');
  const t0 = Date.now();
  assert.equal((await get('/products/1?delayMs=200')).status, 200);
  assert.ok(Date.now() - t0 >= 195);
  const bad = await get('/products/1?delayMs=abc');
  assert.equal(bad.status, 400);
  assert.equal(bad.json.code, 'BAD_KNOB');
});

test('/mix gives the exact ratio every cycle, interleaved, per run', async () => {
  const seen = [];
  for (let i = 0; i < 20; i += 1) seen.push((await get('/mix?weights=200:90,500:5,404:5&run=mixA')).status);
  for (let i = 0; i < 80; i += 1) await get('/mix?weights=200:90,500:5,404:5&run=mixA');
  const s = stats.snapshot('mixA').status;
  assert.deepEqual({ 200: s['200'], 500: s['500'], 404: s['404'] }, { 200: 90, 500: 5, 404: 5 });
  assert.ok(seen.slice(0, 20).includes(500), 'errors are spread through the cycle, not bunched at the end');
  assert.equal((await get('/mix?weights=200')).status, 400);
});

test('/redirect/<n> chains n hops to /http/200 and keeps the run id', async () => {
  let path = '/redirect/3?run=rd';
  const statuses = [];
  for (let hop = 0; hop < 5; hop += 1) {
    const r = await get(path);
    statuses.push(r.status);
    if (!r.headers.location) break;
    path = r.headers.location;
  }
  assert.deepEqual(statuses, [302, 302, 302, 200]);
  const s = stats.snapshot('rd');
  assert.equal(s.redirects, 3);
  assert.equal(s.status['200'], 1);
  assert.equal((await get('/redirect/1?redirectStatus=307')).status, 307);
  assert.equal((await get('/redirect/0')).status, 400);
  for (const url of ['https://evil.example', '//evil.example', '/%09/evil.example', '/%20/evil.example', '/%5Cevil.example']) {
    assert.equal((await get(`/redirect-to?url=${url}`)).status, 400, url);
  }
  assert.equal((await get('/redirect-to?url=/products/1')).headers.location, '/products/1');
});

test('/etag answers 304 on If-None-Match and 412 on a failed If-Match', async () => {
  const r = await get('/etag/v1');
  assert.equal(r.headers.etag, '"v1"');
  assert.equal((await get('/etag/v1', { headers: { 'if-none-match': '"v1"' } })).status, 304);
  assert.equal((await get('/etag/v1', { headers: { 'if-none-match': '"v0"' } })).status, 200);
  assert.equal((await get('/etag/v1', { method: 'PUT', headers: { 'if-match': '"v0"' } })).status, 412);
});

test('faults below HTTP: reset, empty reply, hang and truncated body all fail the client', async () => {
  const reset = await get('/fault/reset?run=f');
  assert.equal(reset.error?.code, 'ECONNRESET');
  const empty = await get('/fault/empty?run=f');
  assert.ok(empty.error, 'empty reply is a client error');
  const hang = await get('/fault/hang?ms=5000&run=f');
  assert.equal(hang.error?.message, 'client timeout');
  const trunc = await get('/fault/truncated?run=f');
  assert.ok(trunc.error, 'truncated body: the client sees an aborted response');
  assert.equal(trunc.status, 200);
  const malformed = await get('/fault/malformed-json?run=f');
  assert.equal(malformed.status, 200);
  assert.equal(malformed.json, undefined);
  const s = stats.snapshot('f');
  assert.deepEqual(s.faults, { reset: 1, empty: 1, hang: 1, truncated: 1, malformed: 1 });
});

test('/drip separates time to first byte from body time; /chunked streams without Content-Length', async () => {
  const t0 = Date.now();
  const r = await get('/drip?ttfbMs=100&durationMs=200&chunks=3&bytes=30');
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 30);
  assert.ok(Date.now() - t0 >= 290);
  const c = await get('/chunked?chunks=3&size=4&intervalMs=10');
  assert.equal(c.headers['transfer-encoding'], 'chunked');
  assert.equal(c.text, 'aaaabbbbcccc');
});

test('unknown routes are a 404, a wrong method a 405 with Allow, and meta endpoints are not counted', async () => {
  const r = await get('/nope?run=m');
  assert.equal(r.status, 404);
  assert.equal(r.json.code, 'ROUTE_NOT_FOUND');
  const m = await get('/products/1?run=m', { method: 'POST' });
  assert.equal(m.status, 405);
  assert.match(m.headers.allow, /GET/);
  await get('/stats?run=m');
  await get('/healthz?run=m');
  assert.equal(stats.snapshot('m').requests, 2);
  assert.deepEqual(stats.snapshot('m').responses, { 'GET * 404': 1, 'POST /products/1 405': 1 });
});

test('every response carries X-Request-Id (echoed when sent) and Server-Timing', async () => {
  const r = await get('/products/1', { headers: { 'x-request-id': 'abc-123' } });
  assert.equal(r.headers['x-request-id'], 'abc-123');
  assert.match(r.headers['server-timing'], /^app;dur=\d+$/);
});

test('redirect targets must be printable ASCII; redirects honour the retryAfter knob', async () => {
  const euro = await get('/redirect-to?url=/%E2%82%AC');
  assert.equal(euro.status, 400);
  assert.equal(euro.json.code, 'BAD_KNOB');
  assert.equal((await get('/http/302?location=/%E2%82%AC')).json.code, 'BAD_KNOB');
  const chain = await get('/redirect/2?retryAfter=5&run=ra');
  assert.equal(chain.status, 302);
  assert.equal(chain.headers['retry-after'], '5');
  const to = await get('/redirect-to?url=/http/200&retryAfter=7&run=ra');
  assert.equal(to.headers.location, '/http/200');
  assert.equal(to.headers['retry-after'], '7');
  assert.equal(stats.snapshot('ra').retryAfterSent, 2);
});

// Opens the request and destroys it after `ms`, then waits for the server to notice.
const abortAfter = (path, ms, settleMs) => new Promise((resolve) => {
  const req = require('http').get({ host: '127.0.0.1', port: sut.port, path, agent: false }, (res) => res.resume());
  req.on('error', () => {});
  setTimeout(() => { req.destroy(); setTimeout(resolve, settleMs); }, ms);
});

test('client aborts on /drip and /chunked are counted as client_aborted faults', async () => {
  await abortAfter('/drip?ttfbMs=400&durationMs=0&chunks=1&bytes=10&run=ab', 100, 500);
  await abortAfter('/drip?ttfbMs=0&durationMs=600&chunks=4&bytes=40&run=ab', 100, 700);
  await abortAfter('/chunked?chunks=5&size=4&intervalMs=200&run=ab', 250, 800);
  const s = stats.snapshot('ab');
  assert.equal(s.requests, 3);
  assert.equal(s.faults.client_aborted, 3);
  assert.equal(Object.values(s.responses).reduce((a, b) => a + b, 0), 3);
});

test('meta and preflight responses carry X-Request-Id and Server-Timing too', async () => {
  for (const path of ['/healthz', '/stats', '/']) {
    const r = await get(path, { headers: { 'x-request-id': 'meta-1' } });
    assert.equal(r.headers['x-request-id'], 'meta-1', path);
    assert.match(r.headers['server-timing'], /^app;dur=\d+$/, path);
  }
  const pre = await get('/products', { method: 'OPTIONS', headers: { 'access-control-request-method': 'GET' } });
  assert.equal(pre.status, 204);
  assert.ok(pre.headers['x-request-id']);
  assert.match(pre.headers['server-timing'], /^app;dur=\d+$/);
});

test('run ids longer than 128 characters are a 400, not truncated into another run', async () => {
  const long = 'a'.repeat(128);
  assert.equal((await get(`/http/200?run=${long}`)).status, 200);
  const tooLong = await get(`/http/200?run=${long}x`);
  assert.equal(tooLong.status, 400);
  assert.equal(tooLong.json.code, 'BAD_KNOB');
  assert.equal((await get(`/http/200`, { headers: { 'x-sut-run': `${long}y` } })).status, 400);
  assert.equal(stats.snapshot(long).requests, 1);
  assert.match(tooLong.headers['x-request-id'], /\S/);
  assert.equal(tooLong.json.requestId, tooLong.headers['x-request-id']);
  // Rejected ids are counted under no run, the default one included.
  assert.equal(stats.snapshot(stats.DEFAULT_RUN), null);
  assert.equal((await get(`/stats?run=${long}x`)).status, 400);
  assert.equal((await get(`/reset?run=${long}x`, { method: 'POST' })).status, 400);
});
