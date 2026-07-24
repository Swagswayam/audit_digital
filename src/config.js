'use strict';

/**
 * Central runtime configuration.
 *
 * Every value is overridable by environment variable so the same build can be
 * tuned per deployment without a code change. See .env.example.
 */

/** Parse a positive integer env var, falling back when unset or invalid. */
function int(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Parse a boolean env var ("true" / "1" are truthy). */
function bool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return raw === 'true' || raw === '1';
}

const config = {
  env: process.env.NODE_ENV || 'development',
  port: int('PORT', 3000),
  host: process.env.HOST || '0.0.0.0',

  fetch: {
    /** Socket timeout applied to each individual hop. */
    timeoutMs: int('FETCH_TIMEOUT_MS', 10000),
    /** Wall-clock budget for one audit including all redirects. */
    totalBudgetMs: int('FETCH_TOTAL_BUDGET_MS', 20000),
    maxRedirects: int('MAX_REDIRECTS', 5),
    /** Hard cap on downloaded bytes so a huge response cannot exhaust memory. */
    maxBytes: int('MAX_RESPONSE_BYTES', 5 * 1024 * 1024),
    userAgent:
      process.env.USER_AGENT ||
      'PagePulseBot/1.0 (+https://github.com/; url auditing tool)',
  },

  security: {
    /**
     * When false (the default) requests that resolve to private, loopback,
     * link-local or otherwise reserved addresses are refused. This is the
     * SSRF guard; only enable it for local development against localhost.
     */
    allowPrivateHosts: bool('ALLOW_PRIVATE_HOSTS', false),
    maxUrlLength: int('MAX_URL_LENGTH', 2048),
  },

  rateLimit: {
    enabled: bool('RATE_LIMIT_ENABLED', true),
    windowMs: int('RATE_LIMIT_WINDOW_MS', 60000),
    max: int('RATE_LIMIT_MAX', 30),
  },

  version: '1.0.0',
};

module.exports = config;
