'use strict';

const config = require('../config');
const { AppError } = require('../lib/errors');

/**
 * A small in-memory fixed-window rate limiter.
 *
 * The service makes outbound requests on behalf of anonymous callers, so it
 * needs *some* abuse ceiling. This is deliberately dependency-free and
 * per-process: good enough for a single free-tier instance, and the obvious
 * upgrade path (Redis) is noted in the README.
 */
function createRateLimiter(options = {}) {
  const windowMs = options.windowMs ?? config.rateLimit.windowMs;
  const max = options.max ?? config.rateLimit.max;
  const enabled = options.enabled ?? config.rateLimit.enabled;

  /** @type {Map<string, {count: number, resetAt: number}>} */
  const hits = new Map();

  // Drop expired buckets periodically so the map cannot grow unbounded.
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [key, bucket] of hits) {
      if (bucket.resetAt <= now) hits.delete(key);
    }
  }, windowMs).unref();

  function middleware(req, res, next) {
    if (!enabled) return next();

    const key = clientKey(req);
    const now = Date.now();
    let bucket = hits.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      hits.set(key, bucket);
    }

    bucket.count += 1;

    const remaining = Math.max(0, max - bucket.count);
    const resetSeconds = Math.ceil((bucket.resetAt - now) / 1000);

    res.set('RateLimit-Limit', String(max));
    res.set('RateLimit-Remaining', String(remaining));
    res.set('RateLimit-Reset', String(resetSeconds));

    if (bucket.count > max) {
      res.set('Retry-After', String(resetSeconds));
      return next(
        new AppError(
          'RATE_LIMITED',
          `Too many audits. Try again in ${resetSeconds} second${resetSeconds === 1 ? '' : 's'}.`,
          { limit: max, windowMs, retryAfterSeconds: resetSeconds }
        )
      );
    }

    return next();
  }

  middleware.reset = () => hits.clear();
  middleware.stop = () => clearInterval(sweeper);

  return middleware;
}

/**
 * Identify the caller. `app.set('trust proxy', ...)` makes Express populate
 * req.ip from X-Forwarded-For, which is what platforms like Render provide.
 */
function clientKey(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

module.exports = { createRateLimiter };
