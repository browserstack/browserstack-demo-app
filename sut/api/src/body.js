// Request body reading with a hard size cap, plus the JSON / form / multipart parsers the
// endpoints need. No dependencies: the parsers cover what load-test scripts send.

const config = require('./config');

class BodyError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const readBody = (ctx) => {
  if (ctx.bodyPromise) return ctx.bodyPromise;
  ctx.bodyPromise = new Promise((resolve, reject) => {
    const declared = Number(ctx.req.headers['content-length']);
    if (declared > config.maxBodyBytes) {
      reject(new BodyError(413, `Request body is ${declared} bytes; the limit is ${config.maxBodyBytes}`, 'PAYLOAD_TOO_LARGE'));
      return;
    }
    const chunks = [];
    let size = 0;
    ctx.req.on('data', (chunk) => {
      size += chunk.length;
      if (size > config.maxBodyBytes) {
        reject(new BodyError(413, `Request body exceeds ${config.maxBodyBytes} bytes`, 'PAYLOAD_TOO_LARGE'));
        ctx.req.pause();
        return;
      }
      chunks.push(chunk);
    });
    ctx.req.on('end', () => {
      ctx.stats.bytesIn += size;
      resolve(Buffer.concat(chunks));
    });
    ctx.req.on('error', reject);
  });
  return ctx.bodyPromise;
};

const mediaType = (req) => String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();

// JSON object body. Wrong media type is a 415, unparsable JSON a 400, a non-object a 400.
const readJson = async (ctx, { required = true } = {}) => {
  const buf = await readBody(ctx);
  if (buf.length === 0) {
    if (required) throw new BodyError(400, 'Request body is required', 'BODY_REQUIRED');
    return {};
  }
  const type = mediaType(ctx.req);
  if (type && type !== 'application/json' && !type.endsWith('+json')) {
    throw new BodyError(415, `Content-Type must be application/json, got "${type}"`, 'UNSUPPORTED_MEDIA_TYPE');
  }
  let value;
  try {
    value = JSON.parse(buf.toString('utf8'));
  } catch (err) {
    throw new BodyError(400, `Malformed JSON: ${err.message}`, 'MALFORMED_JSON');
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new BodyError(400, 'Request body must be a JSON object', 'INVALID_BODY');
  }
  return value;
};

const readForm = async (ctx) => Object.fromEntries(new URLSearchParams((await readBody(ctx)).toString('utf8')));

// Minimal multipart/form-data parser: enough for file-upload load tests.
const parseMultipart = (buf, contentType) => {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || '');
  if (!match) throw new BodyError(400, 'multipart/form-data needs a boundary', 'INVALID_MULTIPART');
  const boundary = Buffer.from(`--${match[1] || match[2]}`);
  // Later delimiters always follow a CRLF, so file bytes that merely contain "--<boundary>" stay in the part.
  const delimiter = Buffer.from(`\r\n--${match[1] || match[2]}`);
  const parts = [];
  let start = buf.indexOf(boundary);
  if (start < 0) throw new BodyError(400, 'Multipart body does not contain the boundary', 'INVALID_MULTIPART');
  while (start >= 0) {
    const next = buf.indexOf(delimiter, start + boundary.length);
    if (next < 0) break;
    const part = buf.subarray(start + boundary.length + 2, next); // skip CRLF after boundary
    const split = part.indexOf('\r\n\r\n');
    if (split >= 0) {
      const head = part.subarray(0, split).toString('utf8');
      const content = part.subarray(split + 4);
      // `;\s*name=` so `name` is never read out of `filename="..."`.
      const name = /;\s*name="([^"]*)"/i.exec(head)?.[1];
      const filename = /;\s*filename="([^"]*)"/i.exec(head)?.[1];
      const type = /content-type:\s*([^\r\n]+)/i.exec(head)?.[1];
      parts.push({ name, filename, contentType: type, content });
    }
    start = next + 2; // skip the CRLF before the next delimiter
  }
  return parts;
};

module.exports = { BodyError, readBody, readJson, readForm, parseMultipart, mediaType };
