// Knobs every endpoint accepts. Unknown query params are ignored on purpose (scripts tag
// requests with e.g. ?leg=x, and resource endpoints have their own params), but a known knob
// with a bad value is a 400, so a typo in a test script fails loudly instead of skewing a metric.

const config = require('./config');
const { MAX_RUN_LENGTH } = require('./stats');

class KnobError extends Error {}

// Every knob can also come from an x-sut-* header, which wins over the query string. Load
// tools tag samples with the full URL (query included), so a script that varies a knob per
// iteration should use headers to keep one URL, i.e. one row in the report.
const HEADER_KNOBS = {
  'x-sut-run': 'run',
  'x-sut-delay-ms': 'delayMs',
  'x-sut-status': 'status',
  'x-sut-retry-after': 'retryAfter',
  'x-sut-format': 'format',
};

const FORMATS = new Set(['json', 'html', 'xml', 'text']);

const withHeaderKnobs = (query, headers) => {
  const params = new URLSearchParams(query);
  for (const [header, knob] of Object.entries(HEADER_KNOBS)) {
    if (headers[header] !== undefined) params.set(knob, String(headers[header]));
  }
  return params;
};

const readInt = (params, name, { min = 0, max }) => {
  if (!params.has(name)) return undefined;
  const raw = params.get(name);
  if (!/^\d+$/.test(raw)) throw new KnobError(`${name} must be a whole number, got "${raw}"`);
  const value = Number(raw);
  if (value < min || value > max) throw new KnobError(`${name} must be between ${min} and ${max}, got ${value}`);
  return value;
};

const parse = (params) => {
  const format = params.get('format') || undefined;
  if (format !== undefined && !FORMATS.has(format)) {
    throw new KnobError(`format must be one of ${[...FORMATS].join(', ')}, got "${format}"`);
  }
  const run = params.get('run') || undefined;
  if (run !== undefined && run.length > MAX_RUN_LENGTH) throw new KnobError(`run must be at most ${MAX_RUN_LENGTH} characters, got ${run.length}`);
  return {
    run,
    delayMs: readInt(params, 'delayMs', { max: config.maxDelayMs }) ?? 0,
    // Forces any endpoint to answer with this status (and the standard error body) instead
    // of running, e.g. GET /products with x-sut-status: 503.
    status: readInt(params, 'status', { min: 200, max: 599 }),
    // Retry-After is only ever sent when asked for, so a 429 / 503 carries it by choice.
    retryAfter: readInt(params, 'retryAfter', { max: 86400 }),
    format,
  };
};

module.exports = { parse, readInt, withHeaderKnobs, HEADER_KNOBS, KnobError, FORMATS };
