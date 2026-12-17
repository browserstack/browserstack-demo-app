const crypto = require('crypto');
const config = require('./config');

const KNOWN_SCHEMES = new Set(['basic', 'bearer', 'digest', 'negotiate', 'ntlm', 'token', 'apikey']);

// Proves a credential arrived without writing it anywhere: scheme, length and a short hash
// are enough to match it against what the script sent.
const describeAuth = (header) => {
  if (!header) return null;
  const parts = String(header).trim().split(/\s+/);
  const scheme = parts.length > 1 && KNOWN_SCHEMES.has(parts[0].toLowerCase()) ? parts[0] : 'unknown';
  const hash = crypto.createHash('sha256').update(String(header)).digest('hex').slice(0, 12);
  return { scheme, length: String(header).length, sha256: hash };
};

const log = (event, fields = {}) => {
  if (!config.logRequests) return;
  process.stdout.write(`${JSON.stringify({ ts: new Date().toISOString(), event, ...fields })}\n`);
};

module.exports = { log, describeAuth };
