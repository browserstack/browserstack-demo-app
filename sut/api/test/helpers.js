const http = require('http');
const net = require('net');

process.env.SUT_LOG = '0';

const { createServer } = require('../src/server');
const stats = require('../src/stats');

const start = async () => {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    port,
    url: (p) => `http://127.0.0.1:${port}${p}`,
    close: () => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }),
  };
};

// Plain node:http request (fetch follows redirects and hides some failures).
const request = (port, path, { method = 'GET', headers = {}, body } = {}) =>
  new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        let json;
        try { json = JSON.parse(buf.toString()); } catch { json = undefined; }
        resolve({ status: res.statusCode, headers: res.headers, body: buf, text: buf.toString(), json });
      });
      res.on('error', (error) => resolve({ error, status: res.statusCode }));
    });
    req.on('error', (error) => resolve({ error }));
    req.setTimeout(3000, () => req.destroy(new Error('client timeout')));
    if (body !== undefined) req.write(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    req.end();
  });

const json = (body) => ({ body, headers: { 'content-type': 'application/json' } });

module.exports = { start, request, json, stats, net };
