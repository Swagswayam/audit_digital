'use strict';

const express = require('express');

const config = require('../config');
const { AppError } = require('../lib/errors');
const { normalizeUrl } = require('../lib/url');
const { fetchPage } = require('../lib/fetchPage');
const { analyze } = require('../lib/analyze');
const { asyncHandler } = require('../middleware/errorHandler');
const { createRateLimiter } = require('../middleware/rateLimit');

const router = express.Router();
const limiter = createRateLimiter();

/**
 * GET /api/health
 * Liveness probe. Cheap, unauthenticated, never rate limited.
 */
router.get('/health', (req, res) => {
  res.json({
    ok: true,
    data: {
      status: 'ok',
      version: config.version,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    },
  });
});

/**
 * GET  /api/audit?url=example.com
 * POST /api/audit  { "url": "example.com" }
 *
 * Both forms are the same operation. GET makes the API trivially explorable
 * from a browser or curl; POST is there for callers that would rather not put
 * a URL in a query string (and in logs).
 *
 * 200 -> { ok: true, data: <report> }
 * 4xx/5xx -> { ok: false, error: { code, message, details? } }
 */
router.get(
  '/audit',
  limiter,
  asyncHandler(async (req, res) => {
    res.json({ ok: true, data: await runAudit(req.query.url) });
  })
);

router.post(
  '/audit',
  limiter,
  asyncHandler(async (req, res) => {
    if (req.body === undefined || req.body === null || Array.isArray(req.body) || typeof req.body !== 'object') {
      throw new AppError('PAYLOAD_INVALID', 'Request body must be a JSON object such as {"url": "example.com"}.');
    }
    res.json({ ok: true, data: await runAudit(req.body.url) });
  })
);

// Any other verb on /audit gets a clear 405 rather than a confusing 404.
router.all('/audit', (req, res, next) => {
  res.set('Allow', 'GET, POST');
  next(
    new AppError('METHOD_NOT_ALLOWED', `${req.method} is not supported on /api/audit. Use GET or POST.`, {
      allowed: ['GET', 'POST'],
    })
  );
});

/**
 * The whole pipeline: validate -> fetch (with SSRF, timeout and size guards)
 * -> parse -> report. Every failure inside is already an AppError.
 *
 * @param {unknown} rawUrl
 * @returns {Promise<object>} the report
 */
async function runAudit(rawUrl) {
  const url = normalizeUrl(rawUrl);
  const page = await fetchPage(url);
  return analyze(page);
}

module.exports = { router, runAudit, limiter };
