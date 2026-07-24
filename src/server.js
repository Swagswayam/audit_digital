'use strict';

const config = require('./config');
const { createApp } = require('./app');

/**
 * Process entry point: start the HTTP server and shut it down cleanly.
 */
const app = createApp();

const server = app.listen(config.port, config.host, () => {
  console.log(
    `Page Pulse v${config.version} listening on http://${config.host}:${config.port} (${config.env})`
  );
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
