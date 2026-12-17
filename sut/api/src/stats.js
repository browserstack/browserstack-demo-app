// Server-side ground truth, counted per run id (the `run` query param or x-sut-run header).
// A Load Testing run's figures can be compared against GET /stats?run=<id>.

const config = require('./config');

const DEFAULT_RUN = '_';

const emptyRun = () => ({
  createdAt: new Date().toISOString(),
  requests: 0,
  responses: {},        // "<METHOD> <route> <status|fault>" -> count
  status: {},           // status (or fault name) -> count, across routes
  bytesIn: 0,           // request body bytes read
  bytesOut: 0,          // response body bytes written
  redirects: 0,         // 3xx responses carrying a Location
  retryAfterSent: 0,
  faults: {},           // hang / reset / empty / malformed / truncated -> count
  inFlight: 0,
  peakConcurrent: 0,
  authHeaders: 0,       // requests that carried an Authorization header
});

const runs = new Map();

const runKey = (run) => (typeof run === 'string' && run.length > 0 ? run.slice(0, 128) : DEFAULT_RUN);

const get = (run) => {
  const key = runKey(run);
  let entry = runs.get(key);
  if (!entry) {
    entry = emptyRun();
    runs.set(key, entry);
    // Map keeps insertion order, so the first key is the oldest run.
    while (runs.size > config.maxRuns) runs.delete(runs.keys().next().value);
  }
  return entry;
};

const bump = (bucket, key, by = 1) => {
  bucket[key] = (bucket[key] || 0) + by;
};

module.exports = {
  DEFAULT_RUN,
  runKey,
  get,
  bump,
  snapshot: (run) => (runs.has(runKey(run)) ? runs.get(runKey(run)) : null),
  list: () => [...runs.keys()],
  reset: (run) => (run === undefined ? runs.clear() : runs.delete(runKey(run))),
};
