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
npm test           # 77 tests, no network required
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

## Three design decisions

### 1. Redirects are followed by hand, not by `fetch`

`fetch` will follow redirects for you with `redirect: 'follow'` — one word, no
loop to write. This code sets `redirect: 'manual'` and walks the chain itself,
which is perhaps forty lines more.

The reason is that the SSRF check has to run on **every hop**. With automatic
following, the runtime resolves and connects to each intermediate URL without
ever consulting my guard, so only the very first hostname is validated.
`http://totally-innocent.com` returning `302 Location: http://10.0.0.5/admin`
would sail straight through, and the report would hand the caller the contents
of an internal service. The guard would still be there, still passing its
tests, and still worthless.

Doing it manually also produces the redirect chain the report exposes, and
gives somewhere natural to catch loops and non-http `Location` headers. The
cost is real — more code, and a `for` loop that has to get its own timeout
budget arithmetic right — but "the security control only covers the first
request" is not a trade I'd make.

### 2. Fetching and parsing are separate modules, one of them pure

`lib/fetchPage.js` does all the I/O and owns every way the network can fail.
`lib/analyze.js` takes HTML plus response metadata and returns a report; it
opens no sockets, reads no clock it isn't given, and has no branches that
depend on the environment.

The alternative — a single `audit(url)` that fetches and parses in one pass —
is fewer files and reads more directly. I rejected it because it makes the
parsing logic untestable without an HTTP layer. Every assertion about word
counts and alt text would have needed a mock server or an intercepted
`fetch`, and mocks of HTTP are exactly the kind of test fixture that drifts
away from what servers actually do.

With the split, the parsing tests are plain function calls over string
literals — fast, deterministic, and readable — while the transport tests point
the real app at a real socket that misbehaves on purpose. Each layer is tested
by the technique that suits it. The seam has been useful beyond testing too:
the truncation path exists because `analyze` neither knows nor cares whether
it was handed a whole document or the first 5 MB of one.

### 3. A 404 is data, not an error

Auditing a page that returns 404, 500 or 403 is a legitimate thing to want —
arguably more useful than auditing a page you already know is healthy. So any
response that returns HTML is parsed and reported with its status code, and
the status check simply fails inside the report. Only transport-level
problems — DNS, TLS, timeouts, refused connections — produce a non-200 from
this API.

The tidy-looking alternative is to mirror the target's status: audit a 404 and
get a 404 back. It reads well in a table and it is wrong, because it conflates
two different questions. `404` from `/api/audit` would then mean either "the
audited page is missing" or "you called an endpoint that doesn't exist", and a
client could not tell which without inspecting the body — at which point the
status code has stopped carrying information. The envelope answers "did the
audit run?" and `data.http.status` answers "what did the page say?". Keeping
those two facts in separate fields is what lets the frontend render a red
`404 Not Found` tile without any special-casing.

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
test/                    77 tests across five files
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

77 tests, no network access needed, no test dependencies:

- **`analyze.test.js`** — the parsing logic, grouped as one happy path plus
  the failure cases that matter: malformed markup (unclosed tags, tags closed
  out of order, an unclosed `<title>` that swallows the document, upper-case
  attributes), empty and content-free input, and pages that failed to load
  (404, 500, truncated bodies). Plus word counting across non-Latin scripts
  and scoring invariants.
- **`url.test.js`** — normalisation and every rejection path.
- **`net.test.js`** — address classification across IPv4, IPv6, IPv4-mapped
  IPv6 and the metadata endpoint.
- **`api.test.js`** — the real Express app auditing a deliberately badly
  behaved local origin server: stalls, redirect loops, non-HTML responses,
  mid-response socket resets, oversized bodies, missing `Location` headers.
- **`ssrf.test.js`** — the guard exercised through the public API with default
  configuration, in its own process so it cannot inherit relaxed settings.

The split matters: parsing is tested as pure function calls over string
literals, transport is tested against a real socket that misbehaves on
purpose. Neither is mocked, because a mock of HTTP is a fixture that drifts.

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

## What I would change with another day

### The SSRF guard has a time-of-check/time-of-use hole

This is the one that actually bothers me. `assertPublicHost()` resolves the
hostname and inspects every address it gets back — and then hands the
**hostname**, not the vetted address, to `fetch`. So the name is resolved a
second time, by a different resolver, microseconds later.

A hostile DNS server with a zero-second TTL can answer the first lookup with a
public address and the second with `169.254.169.254`. That is classic DNS
rebinding, and my guard would sign off on the request before the socket ever
opened. Every test in `ssrf.test.js` passes, because they all point at hosts
whose answers are stable.

The fix is to stop resolving twice: keep the address from the check and connect
to *that*, via an undici `Agent` with a custom `lookup` that returns the
already-validated IP, with the original `Host` header preserved so virtual
hosting and TLS SNI still work. It is maybe thirty lines and one more test —
a hostname whose resolver flips between calls. I left it because the current
guard closes the common case and I would rather ship an honest description of
the gap than a silent one.

### `analyze.js` is doing two jobs

It extracts facts from the DOM *and* it decides what those facts are worth.
`buildChecks()` and the `CHECK_WEIGHTS` table sit in the same module as the
alt-text counting, so the scoring rubric cannot be changed, versioned or
swapped without editing the parser.

I would split it into `extract(html, meta)` returning pure observations and
`score(report, rubric)` taking the rubric as data. That would let the weights
live in a JSON file, let a caller ask for the raw facts without a verdict, and
make the "is 60 characters really the title limit?" argument a config change
instead of a code change. Right now those two concerns are welded together
because the report shape fell out of the API design rather than the other way
round.

### Smaller things

- The rate limiter is per-process and in-memory: correct for one free-tier
  instance, wrong the moment there are two. It needs a shared store.
- Pages are fetched, not rendered, so a client-side-only site reports the
  contents of its shell. That is what a crawler sees too, which makes it
  defensible — but it should be stated in the UI, not just here.
- The score is a heuristic. The weights are my judgement, not anything
  empirical, and the README is currently the only place that admits it.
- `analyze()` re-runs `$('img')` twice in `extractImages`, once for the loop
  and once for the total. Harmless at this size, sloppy at any other.

---

## Licence

MIT — see [LICENSE](LICENSE).

---

<sub><a href="https://digitalheroesco.com">Built for Digital Heroes Training Task</a></sub>
