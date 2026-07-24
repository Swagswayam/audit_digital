# Page Pulse

A small web tool that audits any public URL. Give it an address and it fetches
the page and reports HTTP status, response time, title, meta description, H1
count, images missing alt text and an approximate word count — plus a weighted
health score and a per-check breakdown.

**Live demo:** <https://page-pulse-kaev.onrender.com>

```bash
curl 'https://page-pulse-kaev.onrender.com/api/audit?url=example.com'
```

> Hosted on Render's free tier, which sleeps after ~15 minutes idle. The first
> request after a nap takes 30-50 seconds to wake the instance; everything
> after that is immediate.

Built for Digital Heroes Training Task — <https://digitalheroesco.com>

---

## Quick start

Requires Node 18.17 or newer (the app uses the built-in `fetch` and test runner,
so there are no dev dependencies at all).

```bash
git clone <this-repo>
cd page-pulse
npm install
npm start          # http://localhost:3000
```

```bash
npm test           # 65 tests, no network required
npm run dev        # restart on file change
```

---

## API

Two dependencies, one resource. Every response is a JSON envelope: success is
`{ "ok": true, "data": ... }` and failure is `{ "ok": false, "error": ... }`,
so a client never has to guess which shape it received.

### `GET /api/audit?url=<url>`

### `POST /api/audit` — `{ "url": "<url>" }`

Identical behaviour. `GET` makes the API explorable from a browser or curl;
`POST` exists for callers who would rather not put the audited URL into query
strings and access logs.

The `url` value is forgiving — `example.com`, `https://example.com/path` and
`  EXAMPLE.com  ` are all accepted and normalised to a fully-qualified https
URL.

```bash
curl 'http://localhost:3000/api/audit?url=example.com'
curl -X POST http://localhost:3000/api/audit \
     -H 'content-type: application/json' \
     -d '{"url":"example.com"}'
```

<details>
<summary>Example success response (trimmed)</summary>

```json
{
  "ok": true,
  "data": {
    "requestedUrl": "https://example.com/",
    "finalUrl": "https://example.com/",
    "redirected": false,
    "redirectChain": [],
    "fetchedAt": "2026-07-25T09:14:02.113Z",
    "http": {
      "status": 200,
      "statusText": "OK",
      "ok": true,
      "contentType": "text/html; charset=UTF-8",
      "contentLengthBytes": 1256,
      "truncated": false,
      "server": "ECAcc"
    },
    "timing": { "responseTimeMs": 142, "downloadMs": 8, "totalMs": 151 },
    "page": {
      "title": "Example Domain",
      "titleLength": 14,
      "metaDescription": null,
      "metaDescriptionLength": 0,
      "lang": null,
      "charset": "utf-8",
      "canonical": null,
      "viewport": "width=device-width, initial-scale=1",
      "robots": null,
      "favicon": null,
      "openGraph": { "title": null, "description": null, "image": null }
    },
    "headings": { "h1Count": 1, "h1": ["Example Domain"], "h2Count": 0, "h3Count": 0, "totalCount": 1 },
    "images": { "total": 0, "missingAlt": 0, "decorative": 0, "withAlt": 0, "missingAltSamples": [] },
    "content": { "wordCount": 28, "approximate": true, "linkCount": 1, "internalLinks": 0, "externalLinks": 1 },
    "checks": [
      { "id": "status", "label": "HTTP status", "status": "pass", "message": "Server returned 200.", "weight": 20 }
    ],
    "score": 74
  }
}
```

</details>

### `GET /api/health`

Liveness probe used by Render and the Docker `HEALTHCHECK`. Never rate limited.

### Errors

```json
{
  "ok": false,
  "error": {
    "code": "TIMEOUT",
    "message": "example.com did not respond within 10s.",
    "details": { "host": "example.com", "timeoutMs": 10000 }
  }
}
```

`code` is stable and safe to switch on; `message` is written for humans and may
be reworded. `details` is optional structured context.

| Code | HTTP | When |
| --- | --- | --- |
| `MISSING_URL` | 400 | No `url` supplied |
| `INVALID_URL` | 400 | Unparseable, single-label host, or embedded control characters |
| `UNSUPPORTED_PROTOCOL` | 400 | Not `http:` or `https:` (`file:`, `ftp:`, `javascript:` …) |
| `URL_TOO_LONG` | 400 | Over 2048 characters |
| `PAYLOAD_INVALID` | 400 | POST body is not valid JSON |
| `BLOCKED_HOST` | 403 | Resolves to a private, loopback, link-local or reserved address |
| `NOT_FOUND` | 404 | No such route |
| `METHOD_NOT_ALLOWED` | 405 | Wrong verb on `/api/audit` |
| `RESPONSE_TOO_LARGE` | 413 | Declared body exceeds the download cap |
| `UNSUPPORTED_CONTENT_TYPE` | 415 | Target returned JSON, PDF, an image, … |
| `RATE_LIMITED` | 429 | Too many audits from one IP |
| `DNS_FAILURE` | 502 | Hostname does not resolve |
| `CONNECTION_FAILED` | 502 | Refused, reset or unreachable |
| `TLS_ERROR` | 502 | Certificate could not be verified |
| `TOO_MANY_REDIRECTS` | 502 | Redirect limit hit, or a loop |
| `INVALID_REDIRECT` | 502 | `Location` is unparseable or a non-http scheme |
| `EMPTY_RESPONSE` | 502 | Nothing in the body to audit |
| `TIMEOUT` | 504 | Target did not respond in time |
| `INTERNAL_ERROR` | 500 | A bug here — logged in full, never leaked to the client |

---

## How it handles failure

The brief asks for sensible errors and never a crash, so failure handling is
the part of this codebase with the most design in it.

**Validation before I/O.** `src/lib/url.js` normalises input and rejects
anything that is not a plain web address before a socket is opened. Credentials
and fragments are stripped rather than forwarded.

**SSRF guard on every hop.** The service fetches URLs on behalf of anonymous
callers, so `src/lib/net.js` resolves the hostname and refuses private,
loopback, link-local, CGNAT, multicast and reserved ranges — including
`169.254.169.254`, the cloud metadata endpoint. *All* resolved addresses are
checked, not just the first. Redirects are followed manually
(`redirect: 'manual'`) precisely so this check runs again on each hop; a public
URL cannot 302 the service into a private network.

**Bounded in time and size.** Each hop gets a socket timeout and the audit as a
whole gets a wall-clock budget, so a stalling server cannot pin a worker. The
body is streamed with a hard byte cap: an oversized response that *declares*
its size is rejected, and one that streams indefinitely is truncated at the cap
and still audited, because the `<head>` is the part that matters.

**Non-HTML is refused before download.** The `Content-Type` is checked from the
response headers, so a 4 GB video is never pulled down just to discover it is
not a web page. When a server sends no `Content-Type` at all, the charset is
sniffed from the bytes and parsing is attempted anyway.

**A 404 is data, not an error.** Auditing a broken page is a legitimate thing to
want, so any status that returns HTML is parsed and reported with its status
code. Only transport-level problems produce error responses.

**Nothing internal escapes.** Anything thrown that is not an `AppError` becomes
a bare `INTERNAL_ERROR`; stack traces are logged, never serialised. Upstream
failures log at `warn` without a stack, since a slow third-party site is not an
incident here.

Malformed HTML is a non-issue: the parser is tolerant, and the analyser is a
pure function over the parse tree, so unclosed tags produce a report rather than
an exception.

---

## Layout

```
src/
  server.js              process entry: listen, graceful shutdown
  app.js                 express wiring, security headers, static hosting
  config.js              all tunables, every one env-overridable
  routes/audit.js        GET/POST /api/audit, GET /api/health
  lib/url.js             input validation and normalisation
  lib/net.js             SSRF guard: address classification + DNS check
  lib/fetchPage.js       bounded fetch, manual redirects, error translation
  lib/analyze.js         pure HTML -> report (no I/O, trivially testable)
  middleware/            rate limiter, error handler, async wrapper
public/                  frontend: one HTML file, one stylesheet, one script
test/                    65 tests across four files
```

The split that matters is `fetchPage` (all the I/O and all the ways it can go
wrong) from `analyze` (a pure function). Everything interesting about the report
can be tested without a network, and everything interesting about failure is
tested against a real socket.

---

## Tests

```bash
npm test
```

65 tests, no network access needed, no test dependencies:

- **`url.test.js`** — normalisation and every rejection path.
- **`net.test.js`** — address classification across IPv4, IPv6, IPv4-mapped
  IPv6 and the metadata endpoint.
- **`analyze.test.js`** — report fields, alt-text classification, link
  classification, empty pages, malformed markup, scoring.
- **`api.test.js`** — the real Express app auditing a deliberately badly
  behaved local origin server: stalls, redirect loops, non-HTML responses,
  mid-response socket resets, oversized bodies, missing `Location` headers.
- **`ssrf.test.js`** — the guard exercised through the public API with default
  configuration, in its own process so it cannot inherit relaxed settings.

---

## Scoring

The score is a weighted roll-up of the checks — `pass` scores full weight,
`warn` half, `fail` zero:

| Check | Weight |
| --- | --- |
| HTTP status | 20 |
| Page title | 12 |
| Meta description | 12 |
| H1 heading | 12 |
| Image alt text | 12 |
| Content depth | 10 |
| Response time | 8 |
| HTTPS | 6 |
| Language attribute | 4 |
| Mobile viewport | 4 |

Two definitional notes, since "images missing alt text" is ambiguous:
`alt=""` is a deliberate "this image is decorative" signal and is counted as
`decorative`, not as missing. A whitespace-only `alt` is not valid and *is*
counted as missing. Word count excludes `<script>`, `<style>`, `<noscript>`,
`<svg>` and embedded objects, and only counts tokens containing a letter or
digit — so it is close to what a reader would count, but it is an
approximation and the report says so (`content.approximate: true`).

---

## Configuration

Every value in `.env.example` is optional; the defaults are production-sane.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Listen port |
| `FETCH_TIMEOUT_MS` | `10000` | Per-hop socket timeout |
| `FETCH_TOTAL_BUDGET_MS` | `20000` | Wall-clock budget for one audit |
| `MAX_REDIRECTS` | `5` | Redirect limit |
| `MAX_RESPONSE_BYTES` | `5242880` | Download cap |
| `ALLOW_PRIVATE_HOSTS` | `false` | **Leave false.** Disables the SSRF guard |
| `RATE_LIMIT_MAX` | `30` | Audits per IP per window |
| `RATE_LIMIT_WINDOW_MS` | `60000` | Rate limit window |

---

## Deploying

**Render (free tier).** `render.yaml` is included. Create a new Blueprint from
this repository, or a Web Service with build `npm install`, start `npm start`
and health check path `/api/health`. Render supplies `PORT`.

**Docker.** `docker build -t page-pulse . && docker run -p 3000:3000 page-pulse`
— Alpine base, non-root user, built-in healthcheck.

Anywhere else: it is a plain Node process with two dependencies and no state.

---

## Known limits

- The rate limiter is per-process and in-memory, which is correct for a single
  free-tier instance and wrong the moment there are two. Swapping it for a
  Redis-backed store is the one change needed to scale horizontally.
- Pages are fetched, not rendered. A client-side-only site will report the
  contents of its shell, which is what a crawler sees too.
- The score is a heuristic, not an SEO verdict.

---

## Licence

MIT — see [LICENSE](LICENSE).

---

<sub><a href="https://digitalheroesco.com">Built for Digital Heroes Training Task</a></sub>
