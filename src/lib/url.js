'use strict';

const config = require('../config');
const { AppError } = require('./errors');

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:']);

// Raw control characters are never legal in a URL and are a classic way to
// smuggle a second request past a naive parser. Written with escapes so the
// source file itself stays plain ASCII.
const CONTROL_CHARS = new RegExp('[\\u0000-\\u001F\\u007F]');

/**
 * Turn arbitrary user input into a validated, normalised URL object.
 *
 * Accepts forgiving input ("example.com", "  example.com/path  ") and upgrades
 * it to a fully-qualified https URL, but rejects anything that is not a plain
 * http(s) web address.
 *
 * @param {unknown} input
 * @returns {URL}
 * @throws {AppError} MISSING_URL | URL_TOO_LONG | INVALID_URL | UNSUPPORTED_PROTOCOL
 */
function normalizeUrl(input) {
  if (typeof input !== 'string') {
    throw new AppError('MISSING_URL', 'A "url" value is required and must be a string.');
  }

  const trimmed = input.trim();
  if (trimmed === '') {
    throw new AppError('MISSING_URL', 'A "url" value is required.');
  }
  if (trimmed.length > config.security.maxUrlLength) {
    throw new AppError(
      'URL_TOO_LONG',
      `URL exceeds the maximum length of ${config.security.maxUrlLength} characters.`,
      { length: trimmed.length, maxLength: config.security.maxUrlLength }
    );
  }
  if (CONTROL_CHARS.test(trimmed)) {
    throw new AppError('INVALID_URL', 'URL contains invalid control characters.');
  }

  // Bare hosts like "example.com" are a very common paste; assume https.
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed);
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;

  let url;
  try {
    url = new URL(candidate);
  } catch {
    throw new AppError('INVALID_URL', `"${truncate(trimmed)}" is not a valid URL.`);
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new AppError(
      'UNSUPPORTED_PROTOCOL',
      `Only http and https URLs can be audited (received "${url.protocol.replace(':', '')}").`,
      { protocol: url.protocol.replace(':', '') }
    );
  }

  if (!url.hostname) {
    throw new AppError('INVALID_URL', 'URL is missing a hostname.');
  }

  // A single-label hostname with no dot is almost always a typo. "localhost"
  // is the exception: let it through so the SSRF guard can reject it with an
  // accurate "not allowed" message rather than a misleading "invalid URL".
  const isLocalhost = url.hostname.toLowerCase() === 'localhost';
  if (!isIpLiteral(url.hostname) && !url.hostname.includes('.') && !isLocalhost) {
    throw new AppError(
      'INVALID_URL',
      `"${url.hostname}" is not a fully-qualified hostname (e.g. "example.com").`
    );
  }

  // Embedded credentials are stripped: we never forward them upstream.
  url.username = '';
  url.password = '';
  // The fragment is client-side only and is never sent to the server.
  url.hash = '';

  return url;
}

/** True when the hostname is a bare IPv4/IPv6 literal rather than a DNS name. */
function isIpLiteral(hostname) {
  if (hostname.startsWith('[') && hostname.endsWith(']')) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) return true;
  return hostname.includes(':');
}

/** Strip the brackets WHATWG URL puts around IPv6 hostnames. */
function unwrapIpv6(hostname) {
  return hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname;
}

/** Shorten a string for safe inclusion in an error message. */
function truncate(value, max = 120) {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

module.exports = { normalizeUrl, isIpLiteral, unwrapIpv6, truncate, ALLOWED_PROTOCOLS };
