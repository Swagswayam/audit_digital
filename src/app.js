'use strict';

const path = require('node:path');
const express = require('express');

const config = require('./config');
const { router: apiRouter } = require('./routes/audit');
const { errorHandler, notFoundHandler } = require('./middleware/errorHandler');

/**
 * Builds the Express application.
 *
 * Kept separate from server.js so tests can mount the app on an ephemeral
 * port without the process-level concerns (signals, graceful shutdown).
 */
function createApp() {
  const app = express();

  app.disable('x-powered-by');
  // Render and most PaaS front the app with a proxy; without this req.ip is
  // always the proxy address and the rate limiter would treat everyone as one.
  app.set('trust proxy', 1);

  app.use(securityHeaders);
  app.use(express.json({ limit: '16kb' }));

  app.use('/api', apiRouter);

  app.use(
    express.static(path.join(__dirname, '..', 'public'), {
      maxAge: config.env === 'production' ? '1h' : 0,
      extensions: ['html'],
    })
  );

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}

/**
 * A minimal set of hardening headers, inlined rather than pulling in helmet
 * for a project with two dependencies. The CSP matches what the frontend
 * actually uses: its own scripts and styles, nothing remote.
 */
function securityHeaders(req, res, next) {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'DENY');
  res.set('Referrer-Policy', 'no-referrer');
  res.set(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data:",
      "connect-src 'self'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join('; ')
  );
  next();
}

module.exports = { createApp };
