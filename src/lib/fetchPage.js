'use strict';

const config = require('../config');
const { AppError } = require('./errors');
const { assertPublicHost } = require('./net');

/**
 * Fetches a remote page defensively.
 *
 * Redirects are followed manually rather than by the runtime, because every
 * hop has to pass the SSRF check again: a public URL is otherwise free to
 * 302 us into a private network. The download is also bounded in time and in
 * bytes so a slow or enormous response cannot tie up the process.
 */

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/** Content types we can meaningfully parse as a web page. */
const HTML_CONTENT_TYPES = [
  'text/html',
  'application/xhtml+xml',
  'application/xhtml',
];

/**
 * @typedef {object} FetchResult
 * @property {number} status
 * @property {string} statusText
 * @property {Headers} headers
 * @property {string} requestedUrl
 * @property {string} finalUrl
 * @property {Array<{status: number, from: string, to: string}>} redirects
 * @property {string} html decoded response body
 * @property {number} bytes number of bytes downloaded
 * @property {boolean} truncated true when the size cap stopped the download
 * @property {string|null} contentType raw Content-Type header
 * @property {{ttfbMs: number, downloadMs: number, totalMs: number}} timing
 */

/**
 * @param {URL} startUrl an already validated URL (see lib/url.js)
 * @returns {Promise<FetchResult>}
 * @throws {AppError}
 */
async function fetchPage(startUrl) {
  const deadline = Date.now() + config.fetch.totalBudgetMs;
  const requestedUrl = startUrl.href;
  const redirects = [];
  const visited = new Set([requestedUrl]);

  let current = startUrl;
  const startedAt = process.hrtime.bigint();

  for (let hop = 0; hop <= config.fetch.maxRedirects; hop += 1) {
    // Re-checked on every hop: a redirect must not be able to reach inward.
    await assertPublicHost(current.hostname);

    const hopStartedAt = process.hrtime.bigint();
    const response = await request(current, deadline);
    const ttfbMs = msSince(hopStartedAt);

    if (REDIRECT_STATUSES.has(response.status)) {
      const location = response.headers.get('location');
      await discardBody(response);

      if (!location) {
        // A redirect status with no Location is a broken server, not a redirect.
        return finalize({
          response,
          html: '',
          bytes: 0,
          truncated: false,
          requestedUrl,
          redirects,
          finalUrl: current.href,
          ttfbMs,
          downloadMs: 0,
          totalMs: msSince(startedAt),
        });
      }

      let next;
      try {
        next = new URL(location, current);
      } catch {
        throw new AppError(
          'INVALID_REDIRECT',
          `The server redirected to an address that could not be parsed: "${location}".`,
          { from: current.href, location }
        );
      }

      if (next.protocol !== 'http:' && next.protocol !== 'https:') {
        throw new AppError(
          'INVALID_REDIRECT',
          `The server redirected to an unsupported protocol ("${next.protocol.replace(':', '')}").`,
          { from: current.href, location: next.href }
        );
      }

      next.username = '';
      next.password = '';
      next.hash = '';

      if (visited.has(next.href)) {
        throw new AppError(
          'TOO_MANY_REDIRECTS',
          'The page is stuck in a redirect loop.',
          { chain: redirects.map((r) => r.to), repeated: next.href }
        );
      }

      redirects.push({ status: response.status, from: current.href, to: next.href });
      visited.add(next.href);
      current = next;
      continue;
    }

    const contentType = response.headers.get('content-type');
    assertHtmlLike(contentType, response, current);

    const downloadStartedAt = process.hrtime.bigint();
    const { buffer, bytes, truncated } = await readBounded(response, current);
    const downloadMs = msSince(downloadStartedAt);

    if (bytes === 0) {
      throw new AppError(
        'EMPTY_RESPONSE',
        'The server returned an empty response body, so there is nothing to audit.',
        { status: response.status, url: current.href }
      );
    }

    return finalize({
      response,
      html: decode(buffer, contentType),
      bytes,
      truncated,
      requestedUrl,
      redirects,
      finalUrl: current.href,
      ttfbMs,
      downloadMs,
      totalMs: msSince(startedAt),
    });
  }

  throw new AppError(
    'TOO_MANY_REDIRECTS',
    `The page redirected more than ${config.fetch.maxRedirects} times.`,
    { maxRedirects: config.fetch.maxRedirects, chain: redirects.map((r) => r.to) }
  );
}

/** Perform one HTTP request with a timeout, translating low-level failures. */
async function request(url, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) {
    throw new AppError('TIMEOUT', 'The audit took too long and was stopped.', {
      budgetMs: config.fetch.totalBudgetMs,
    });
  }

  const timeoutMs = Math.min(config.fetch.timeoutMs, remaining);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await fetch(url.href, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: {
        'user-agent': config.fetch.userAgent,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'accept-language': 'en-US,en;q=0.9',
        // Compressed transfer is fine; undici decodes it for us.
        'accept-encoding': 'gzip, deflate, br',
      },
    });
  } catch (error) {
    throw translateFetchError(error, url, timeoutMs);
  } finally {
    clearTimeout(timer);
  }
}

/** Map a thrown fetch/undici error onto a meaningful AppError. */
function translateFetchError(error, url, timeoutMs) {
  if (error instanceof AppError) return error;

  const name = error?.name;
  const code = error?.cause?.code || error?.code;

  if (name === 'AbortError' || name === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return new AppError(
      'TIMEOUT',
      `${url.hostname} did not respond within ${Math.round(timeoutMs / 1000)}s.`,
      { host: url.hostname, timeoutMs }
    );
  }

  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return new AppError(
        'DNS_FAILURE',
        `Could not resolve "${url.hostname}". Check the domain name is spelled correctly.`,
        { host: url.hostname, cause: code }
      );
    case 'ECONNREFUSED':
      return new AppError(
        'CONNECTION_FAILED',
        `${url.hostname} refused the connection.`,
        { host: url.hostname, cause: code }
      );
    case 'ECONNRESET':
    case 'EPIPE':
      return new AppError(
        'CONNECTION_FAILED',
        `The connection to ${url.hostname} was reset before the page finished loading.`,
        { host: url.hostname, cause: code }
      );
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return new AppError('CONNECTION_FAILED', `${url.hostname} is unreachable.`, {
        host: url.hostname,
        cause: code,
      });
    case 'CERT_HAS_EXPIRED':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return new AppError(
        'TLS_ERROR',
        `The HTTPS certificate for ${url.hostname} could not be verified (${code}).`,
        { host: url.hostname, cause: code }
      );
    default:
      return new AppError(
        'CONNECTION_FAILED',
        `Could not load ${url.hostname}${code ? ` (${code})` : ''}.`,
        { host: url.hostname, ...(code ? { cause: code } : {}) }
      );
  }
}

/** Reject responses we cannot parse as a page, before downloading the body. */
function assertHtmlLike(contentType, response, url) {
  if (!contentType) return; // No header at all: give the parser a chance.

  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (HTML_CONTENT_TYPES.includes(mime) || mime.endsWith('+xml') || mime === 'text/plain') {
    return;
  }

  void response;
  throw new AppError(
    'UNSUPPORTED_CONTENT_TYPE',
    `That URL returned ${mime}, not an HTML page. Page Pulse can only audit web pages.`,
    { url: url.href, contentType: mime, status: response.status }
  );
}

/** Read the body, stopping cleanly once the byte cap is reached. */
async function readBounded(response, url) {
  const limit = config.fetch.maxBytes;

  if (!response.body) {
    return { buffer: Buffer.alloc(0), bytes: 0, truncated: false };
  }

  const declared = Number.parseInt(response.headers.get('content-length') || '', 10);
  if (Number.isFinite(declared) && declared > limit) {
    await discardBody(response);
    throw new AppError(
      'RESPONSE_TOO_LARGE',
      `That page is ${formatBytes(declared)}, which is over the ${formatBytes(limit)} limit.`,
      { url: url.href, bytes: declared, maxBytes: limit }
    );
  }

  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  let truncated = false;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      bytes += value.byteLength;
      if (bytes > limit) {
        // Keep the portion up to the cap: the <head> is all we really need.
        const keep = value.byteLength - (bytes - limit);
        if (keep > 0) chunks.push(Buffer.from(value.buffer, value.byteOffset, keep));
        bytes = limit;
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    throw translateFetchError(error, url, config.fetch.timeoutMs);
  }

  return { buffer: Buffer.concat(chunks), bytes, truncated };
}

/** Decode bytes to a string, honouring the charset the server declared. */
function decode(buffer, contentType) {
  const fromHeader = /charset=["']?([^;"'\s]+)/i.exec(contentType || '')?.[1];
  // Servers often omit charset; sniff the meta tag from the first bytes.
  const head = buffer.subarray(0, 2048).toString('latin1');
  const fromMeta =
    /<meta[^>]+charset=["']?([a-z0-9_:.-]+)/i.exec(head)?.[1] ||
    /<meta[^>]+content=["'][^"']*charset=([a-z0-9_:.-]+)/i.exec(head)?.[1];

  const charset = (fromHeader || fromMeta || 'utf-8').toLowerCase();

  try {
    return new TextDecoder(charset, { fatal: false }).decode(buffer);
  } catch {
    // Unknown/unsupported label: UTF-8 is the safest fallback.
    return buffer.toString('utf8');
  }
}

/** Drain and release a body we are not going to use. */
async function discardBody(response) {
  try {
    if (response.body && !response.bodyUsed) await response.body.cancel();
  } catch {
    /* the socket is already gone; nothing to clean up */
  }
}

function finalize({
  response,
  html,
  bytes,
  truncated,
  requestedUrl,
  redirects,
  finalUrl,
  ttfbMs,
  downloadMs,
  totalMs,
}) {
  return {
    status: response.status,
    statusText: response.statusText || '',
    headers: response.headers,
    contentType: response.headers.get('content-type'),
    requestedUrl,
    finalUrl,
    redirects,
    html,
    bytes,
    truncated,
    timing: { ttfbMs, downloadMs, totalMs },
  };
}

function msSince(hrStart) {
  return Number(process.hrtime.bigint() - hrStart) / 1e6;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

module.exports = { fetchPage, formatBytes, REDIRECT_STATUSES };
