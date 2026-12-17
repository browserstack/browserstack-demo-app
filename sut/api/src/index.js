const config = require('./config');
const { createServer } = require('./server');
const { log } = require('./log');

const main = async () => {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, '0.0.0.0', () => { server.off('error', reject); resolve(); });
  });
  log('listening', { port: config.port, maxDelayMs: config.maxDelayMs, maxBodyBytes: config.maxBodyBytes });

  const shutdown = (signal) => {
    log('shutdown', { signal });
    server.close(() => process.exit(0));
    server.closeIdleConnections();
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

main().catch((err) => {
  log('fatal', { error: err.message });
  process.exit(1);
});
