'use strict';

const config = require('./config');
const { createApp } = require('./app');

/**
 * Process entry point: start the HTTP server and shut it down cleanly.
 */
const app = createApp();

/**
 * 0.0.0.0 and :: mean "bind every interface". Neither is a browsable address -
 * pasting http://0.0.0.0:3000 into a browser fails with ERR_ADDRESS_INVALID -
 * so print something the reader can actually click.
 */
function browsableHost(host) {
  return host === '0.0.0.0' || host === '::' || host === '' ? 'localhost' : host;
}

const server = app.listen(config.port, config.host, () => {
  const url = `http://${browsableHost(config.host)}:${config.port}`;
  console.log(`Page Pulse v${config.version} started in ${config.env} mode.`);
  console.log(`Open ${url} in your browser. Press Ctrl+C to stop.`);
});

// Slightly above typical proxy keep-alive so we do not race the load balancer.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 70_000;

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${config.port} is already in use.`);
  } else {
    console.error('Server failed to start:', error.message);
  }
  process.exit(1);
});

/** Stop accepting connections, then exit; force-exit if clients hang on. */
function shutdown(signal) {
  console.log(`${signal} received, shutting down.`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// A crash should be loud and fatal, never a silently degraded process.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});
process.on('uncaughtException', (error) => {
  console.error('Uncaught exception:', error);
  process.exit(1);
});

module.exports = server;
