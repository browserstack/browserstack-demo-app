const crypto = require('crypto');

const int = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${name} must be a non-negative integer, got "${raw}"`);
  }
  return value;
};

module.exports = {
  // Plain HTTP; TLS is terminated by the load balancer.
  port: int('SUT_API_PORT', 8080),
  // Upper bounds for every time / size knob, so one bad request cannot pin the server.
  maxDelayMs: int('SUT_MAX_DELAY_MS', 30000),
  maxBytes: int('SUT_MAX_BYTES', 10 * 1024 * 1024),
  // Largest request body read into memory; a bigger one is a 413.
  maxBodyBytes: int('SUT_MAX_BODY_BYTES', 10 * 1024 * 1024),
  maxRedirects: int('SUT_MAX_REDIRECTS', 20),
  maxChunks: int('SUT_MAX_CHUNKS', 1000),
  // How many run ids /stats keeps before dropping the oldest.
  maxRuns: int('SUT_MAX_RUNS', 500),
  // Longer than the load balancer's idle timeout (60 s on AWS), so the LB never reuses a
  // connection the server has just closed: that race shows up as spurious resets under load.
  keepAliveTimeoutMs: int('SUT_KEEPALIVE_TIMEOUT_MS', 65000),
  // Signs access / refresh tokens. A per-process random secret is fine for one replica;
  // set it when running more than one so tokens verify on every pod.
  tokenSecret: process.env.SUT_TOKEN_SECRET || crypto.randomBytes(32).toString('hex'),
  // Shared demo API key for /api-key. Not a secret: it is published in the README.
  apiKey: process.env.SUT_API_KEY || 'sut-demo-key',
  logRequests: process.env.SUT_LOG !== '0',
  // One log line per request is opt-in: at load-test rates it costs more than the request.
  logEachRequest: process.env.SUT_LOG_REQUESTS === '1',
};
