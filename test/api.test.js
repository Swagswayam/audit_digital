'use strict';

/**
 * End-to-end tests: a real Express app auditing a real (local) HTTP server.
 *
 * The origin under test is a throwaway server on 127.0.0.1 that can be made to
 * misbehave on demand - stall, loop, return PDFs, return nothing - so every
 * failure branch is exercised against genuine socket behaviour rather than a
 * mock. Private-address auditing is enabled only for this process.
 */

process.env.NODE_ENV = 'test';
process.env.ALLOW_PRIVATE_HOSTS = 'true';
process.env.RATE_LIMIT_ENABLED = 'false';
process.env.FETCH_TIMEOUT_MS = '1200';
process.env.FETCH_TOTAL_BUDGET_MS = '4000';
process.env.MAX_RESPONSE_BYTES = '65536';
process.env.MAX_REDIRECTS = '3';

const http = require('node:http');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createApp } = require('../src/app');

const SAMPLE_PAGE = `<!doctype html>
<html lang="en">
  <head>
    <title>Sample page for Page Pulse</title>
    <meta name="description" content="A description used by the integration tests to confirm meta extraction works end to end.">
    <meta name="viewport" content="width=device-width, initial-scale=1">
  </head>
  <body>
    <h1>Heading</h1>
    <p>one two three four five six seven eight nine ten</p>
    <img src="/logo.png" alt="Logo">
    <img src="/hero.png">
  </body>
</html>`;

let origin;
let originUrl;
let app;
let appUrl;

/** A deliberately badly behaved origin server. */
function createOrigin() {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;

    if (path === '/ok') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(SAMPLE_PAGE);
    }

    if (path === '/notfound') {
      res.writeHead(404, { 'content-type': 'text/html' });
      return res.end('<html><head><title>Missing</title></head><body><h1>Not here</h1></body></html>');
    }

    if (path === '/json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end('{"hello":"world"}');
    }

    if (path === '/pdf') {
      res.writeHead(200, { 'content-type': 'application/pdf' });
      return res.end('%PDF-1.4 not really a pdf');
    }

    if (path === '/slow') {
      // Never responds: the client-side timeout must fire.
      return setTimeout(() => res.end('too late'), 30000).unref();
    }

    if (path.startsWith('/redirect/')) {
      const remaining = Number.parseInt(path.split('/')[2], 10) || 0;
      const location = remaining > 1 ? `/redirect/${remaining - 1}` : '/ok';
      res.writeHead(302, { location });
      return res.end();
    }

    if (path === '/loop') {
      res.writeHead(302, { location: '/loop' });
      return res.end();
    }

    if (path === '/redirect-to-scheme') {
      res.writeHead(302, { location: 'ftp://example.com/file' });
      return res.end();
    }

    if (path === '/redirect-no-location') {
      res.writeHead(302);
      return res.end();
    }

    if (path === '/huge-declared') {
      const body = 'x'.repeat(200000);
      res.writeHead(200, {
        'content-type': 'text/html',
        'content-length': String(Buffer.byteLength(body)),
      });
      return res.end(body);
    }

    if (path === '/huge-chunked') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write('<html><head><title>Big</title></head><body><h1>Big</h1>');
      res.write('<p>word </p>'.repeat(20000));
      return res.end('</body></html>');
    }

    if (path === '/empty') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end();
    }

    if (path === '/no-content-type') {
      res.writeHead(200);
      return res.end('<html><head><title>Sniffed</title></head><body><h1>Hi</h1></body></html>');
    }

    if (path === '/reset') {
      return res.socket.destroy();
    }

    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('nope');
  });
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

/** Call the audit endpoint and return { status, body }. */
async function audit(target, options = {}) {
  const url = options.post
    ? `${appUrl}/api/audit`
    : `${appUrl}/api/audit?url=${encodeURIComponent(target ?? '')}`;

  const response = await fetch(url, {
    method: options.post ? 'POST' : 'GET',
    headers: options.post ? { 'content-type': 'application/json' } : {},
    body: options.post ? (options.raw ?? JSON.stringify({ url: target })) : undefined,
  });

  return { status: response.status, body: await response.json() };
}

test.before(async () => {
  origin = createOrigin();
  originUrl = await listen(origin);

  app = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => app.on('listening', resolve));
  appUrl = `http://127.0.0.1:${app.address().port}`;
});

test.after(async () => {
  await close(app);
  await close(origin);
});

/* Happy path -------------------------------------------------------- */

test('GET /api/health returns ok', async () => {
  const response = await fetch(`${appUrl}/api/health`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.data.status, 'ok');
});

test('serves the frontend at /', async () => {
  const response = await fetch(`${appUrl}/`);
  const html = await response.text();

  assert.equal(response.status, 200);
  assert.match(html, /Page&nbsp;Pulse|Page Pulse/);
  assert.match(html, /Built for Digital Heroes Training Task/);
  assert.match(html, /digitalheroesco\.com/);
});

test('serves the stylesheet and script the frontend asks for', async () => {
  // The page references its assets relatively, so it also styles correctly if
  // someone opens index.html off disk. Both must still resolve when served.
  const html = await (await fetch(`${appUrl}/`)).text();
  const assets = [...html.matchAll(/(?:href|src)="([^"]+\.(?:css|js))"/g)].map((m) => m[1]);

  assert.ok(assets.length >= 2, 'expected the page to reference a stylesheet and a script');

  for (const asset of assets) {
    const response = await fetch(new URL(asset, `${appUrl}/`));
    assert.equal(response.status, 200, asset);
    assert.match(response.headers.get('content-type'), /text\/css|javascript/, asset);
  }
});

test('GET /api/audit returns a full report for a healthy page', async () => {
  const { status, body } = await audit(`${originUrl}/ok`);

  assert.equal(status, 200);
  assert.equal(body.ok, true);

  const report = body.data;
  assert.equal(report.http.status, 200);
  assert.equal(report.http.ok, true);
  assert.equal(report.page.title, 'Sample page for Page Pulse');
  assert.match(report.page.metaDescription, /integration tests/);
  assert.equal(report.headings.h1Count, 1);
  assert.equal(report.images.total, 2);
  assert.equal(report.images.missingAlt, 1);
  assert.ok(report.content.wordCount >= 10);
  assert.equal(typeof report.timing.responseTimeMs, 'number');
  assert.ok(Array.isArray(report.checks) && report.checks.length > 0);
  assert.ok(report.score >= 0 && report.score <= 100);
});

test('POST /api/audit accepts a JSON body', async () => {
  const { status, body } = await audit(`${originUrl}/ok`, { post: true });

  assert.equal(status, 200);
  assert.equal(body.data.page.title, 'Sample page for Page Pulse');
});

test('a 404 page is audited and reported, not rejected', async () => {
  const { status, body } = await audit(`${originUrl}/notfound`);

  assert.equal(status, 200);
  assert.equal(body.data.http.status, 404);
  assert.equal(body.data.page.title, 'Missing');
});

test('follows redirects and records the chain', async () => {
  const { status, body } = await audit(`${originUrl}/redirect/2`);

  assert.equal(status, 200);
  assert.equal(body.data.redirected, true);
  assert.equal(body.data.redirectChain.length, 2);
  assert.match(body.data.finalUrl, /\/ok$/);
});

test('sniffs a page served without a content-type header', async () => {
  const { status, body } = await audit(`${originUrl}/no-content-type`);

  assert.equal(status, 200);
  assert.equal(body.data.page.title, 'Sniffed');
});

/* Failure paths ----------------------------------------------------- */

test('missing url parameter -> 400 MISSING_URL', async () => {
  const response = await fetch(`${appUrl}/api/audit`);
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'MISSING_URL');
});

test('invalid url -> 400 INVALID_URL', async () => {
  const { status, body } = await audit('http://');

  assert.equal(status, 400);
  assert.equal(body.error.code, 'INVALID_URL');
});

test('non-http protocol -> 400 UNSUPPORTED_PROTOCOL', async () => {
  const { status, body } = await audit('file:///etc/passwd');

  assert.equal(status, 400);
  assert.equal(body.error.code, 'UNSUPPORTED_PROTOCOL');
});

test('unresolvable host -> 502 DNS_FAILURE', async () => {
  const { status, body } = await audit('https://page-pulse-does-not-exist-9f3a.invalid');

  assert.equal(status, 502);
  assert.equal(body.error.code, 'DNS_FAILURE');
});

test('connection refused -> 502 CONNECTION_FAILED', async () => {
  // Port 1 on loopback: nothing is listening there.
  const { status, body } = await audit('http://127.0.0.1:1/');

  assert.equal(status, 502);
  assert.equal(body.error.code, 'CONNECTION_FAILED');
});

test('a socket reset mid-response -> 502 CONNECTION_FAILED', async () => {
  const { status, body } = await audit(`${originUrl}/reset`);

  assert.equal(status, 502);
  assert.equal(body.error.code, 'CONNECTION_FAILED');
});

test('a stalled server -> 504 TIMEOUT', async () => {
  const { status, body } = await audit(`${originUrl}/slow`);

  assert.equal(status, 504);
  assert.equal(body.error.code, 'TIMEOUT');
});

test('a JSON endpoint -> 415 UNSUPPORTED_CONTENT_TYPE', async () => {
  const { status, body } = await audit(`${originUrl}/json`);

  assert.equal(status, 415);
  assert.equal(body.error.code, 'UNSUPPORTED_CONTENT_TYPE');
  assert.equal(body.error.details.contentType, 'application/json');
});

test('a PDF -> 415 UNSUPPORTED_CONTENT_TYPE', async () => {
  const { status, body } = await audit(`${originUrl}/pdf`);

  assert.equal(status, 415);
  assert.equal(body.error.code, 'UNSUPPORTED_CONTENT_TYPE');
});

test('an empty body -> 502 EMPTY_RESPONSE', async () => {
  const { status, body } = await audit(`${originUrl}/empty`);

  assert.equal(status, 502);
  assert.equal(body.error.code, 'EMPTY_RESPONSE');
});

test('a redirect loop -> 502 TOO_MANY_REDIRECTS', async () => {
  const { status, body } = await audit(`${originUrl}/loop`);

  assert.equal(status, 502);
  assert.equal(body.error.code, 'TOO_MANY_REDIRECTS');
});

test('too many redirects -> 502 TOO_MANY_REDIRECTS', async () => {
  const { status, body } = await audit(`${originUrl}/redirect/9`);

  assert.equal(status, 502);
  assert.equal(body.error.code, 'TOO_MANY_REDIRECTS');
});

test('a redirect to a non-http scheme -> 502 INVALID_REDIRECT', async () => {
  const { status, body } = await audit(`${originUrl}/redirect-to-scheme`);

  assert.equal(status, 502);
  assert.equal(body.error.code, 'INVALID_REDIRECT');
});

test('a redirect status with no Location is reported, not followed', async () => {
  const { status, body } = await audit(`${originUrl}/redirect-no-location`);

  assert.equal(status, 200);
  assert.equal(body.data.http.status, 302);
});

test('an over-large declared body -> 413 RESPONSE_TOO_LARGE', async () => {
  const { status, body } = await audit(`${originUrl}/huge-declared`);

  assert.equal(status, 413);
  assert.equal(body.error.code, 'RESPONSE_TOO_LARGE');
});

test('an over-large chunked body is truncated rather than failing', async () => {
  const { status, body } = await audit(`${originUrl}/huge-chunked`);

  assert.equal(status, 200);
  assert.equal(body.data.http.truncated, true);
  assert.ok(body.data.http.contentLengthBytes <= 65536);
  assert.equal(body.data.page.title, 'Big');
});

/* Protocol-level behaviour ------------------------------------------ */

test('an unknown route -> 404 NOT_FOUND with a JSON envelope', async () => {
  const response = await fetch(`${appUrl}/api/nope`);
  const body = await response.json();

  assert.equal(response.status, 404);
  assert.equal(body.ok, false);
  assert.equal(body.error.code, 'NOT_FOUND');
});

test('an unsupported method on /api/audit -> 405', async () => {
  const response = await fetch(`${appUrl}/api/audit`, { method: 'DELETE' });
  const body = await response.json();

  assert.equal(response.status, 405);
  assert.equal(body.error.code, 'METHOD_NOT_ALLOWED');
  assert.equal(response.headers.get('allow'), 'GET, POST');
});

test('a malformed JSON body -> 400 PAYLOAD_INVALID', async () => {
  const response = await fetch(`${appUrl}/api/audit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{ not json',
  });
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.equal(body.error.code, 'PAYLOAD_INVALID');
});

test('security headers are present on every response', async () => {
  const response = await fetch(`${appUrl}/api/health`);

  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.equal(response.headers.get('x-powered-by'), null);
  assert.ok(response.headers.get('content-security-policy'));
});

test('every error response uses the same envelope shape', async () => {
  const cases = ['http://', 'file:///etc/passwd', 'https://page-pulse-does-not-exist-9f3a.invalid'];

  for (const target of cases) {
    const { body } = await audit(target);
    assert.equal(body.ok, false, target);
    assert.equal(typeof body.error.code, 'string', target);
    assert.equal(typeof body.error.message, 'string', target);
    assert.ok(body.error.message.length > 0, target);
    assert.equal(body.error.stack, undefined, target);
  }
});
