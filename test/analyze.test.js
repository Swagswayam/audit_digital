'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { analyze, countWords } = require('../src/lib/analyze');

/** Build the FetchResult shape analyze() expects, without touching the network. */
function pageFrom(html, overrides = {}) {
  const headers = new Headers({ 'content-type': 'text/html; charset=utf-8', server: 'nginx' });
  return {
    status: 200,
    statusText: 'OK',
    headers,
    contentType: 'text/html; charset=utf-8',
    requestedUrl: 'https://example.com/',
    finalUrl: 'https://example.com/',
    redirects: [],
    html,
    bytes: Buffer.byteLength(html),
    truncated: false,
    timing: { ttfbMs: 120, downloadMs: 30, totalMs: 150 },
    ...overrides,
  };
}

const RICH_PAGE = `<!doctype html>
<html lang="en-GB">
  <head>
    <meta charset="utf-8">
    <title>A perfectly reasonable page title here</title>
    <meta name="description" content="A meta description that is comfortably inside the fifty to one hundred and sixty character window search engines like.">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <link rel="canonical" href="https://example.com/canonical">
    <meta property="og:title" content="Social title">
  </head>
  <body>
    <h1>The only H1</h1>
    <h2>Sub one</h2>
    <h2>Sub two</h2>
    <h3>Deeper</h3>
    <p>Alpha bravo charlie delta echo foxtrot golf hotel india juliet.</p>
    <img src="/a.png" alt="Described image">
    <img src="/b.png">
    <img src="/c.png" alt="">
    <img src="/d.png" alt="   ">
    <a href="/internal">Internal link</a>
    <a href="https://other.example.org/x">External link</a>
    <a href="#anchor">Anchor</a>
    <a href="mailto:hi@example.com">Mail</a>
    <script>var ignored = "script words do not count";</script>
    <style>.ignored { content: "nor do these"; }</style>
  </body>
</html>`;

test('analyze: reports the core metrics the task asks for', () => {
  const report = analyze(pageFrom(RICH_PAGE));

  assert.equal(report.http.status, 200);
  assert.equal(report.http.ok, true);
  assert.equal(report.timing.responseTimeMs, 120);
  assert.equal(report.page.title, 'A perfectly reasonable page title here');
  assert.ok(report.page.metaDescription.startsWith('A meta description'));
  assert.equal(report.headings.h1Count, 1);
  assert.equal(report.images.total, 4);
  assert.ok(report.content.wordCount > 0);
});

test('analyze: counts only images that genuinely lack alt text', () => {
  const report = analyze(pageFrom(RICH_PAGE));

  assert.equal(report.images.withAlt, 1); // alt="Described image"
  assert.equal(report.images.decorative, 1); // alt=""
  assert.equal(report.images.missingAlt, 2); // no alt, and whitespace-only alt
  assert.equal(report.images.missingAltSamples.length, 2);
});

test('analyze: classifies internal and external links, ignoring anchors and mailto', () => {
  const report = analyze(pageFrom(RICH_PAGE));

  assert.equal(report.content.linkCount, 2);
  assert.equal(report.content.internalLinks, 1);
  assert.equal(report.content.externalLinks, 1);
});

test('analyze: reads document metadata', () => {
  const report = analyze(pageFrom(RICH_PAGE));

  assert.equal(report.page.lang, 'en-GB');
  assert.equal(report.page.charset, 'utf-8');
  assert.equal(report.page.canonical, 'https://example.com/canonical');
  assert.equal(report.page.viewport, 'width=device-width, initial-scale=1');
  assert.equal(report.page.openGraph.title, 'Social title');
  assert.equal(report.headings.h2Count, 2);
  assert.equal(report.headings.h3Count, 1);
});

test('analyze: survives a page with nothing in it', () => {
  const report = analyze(pageFrom('<html><body></body></html>'));

  assert.equal(report.page.title, null);
  assert.equal(report.page.metaDescription, null);
  assert.equal(report.headings.h1Count, 0);
  assert.equal(report.images.total, 0);
  assert.equal(report.content.wordCount, 0);
  assert.equal(typeof report.score, 'number');
});

test('analyze: survives malformed and unclosed markup', () => {
  const broken = '<html><head><title>Broken</title><body><h1>Open<p>text<img src=x><div>';
  const report = analyze(pageFrom(broken));

  assert.equal(report.headings.h1Count, 1);
  assert.equal(report.images.missingAlt, 1);
});

test('analyze: records the redirect chain', () => {
  const report = analyze(
    pageFrom(RICH_PAGE, {
      requestedUrl: 'http://example.com/',
      finalUrl: 'https://example.com/final',
      redirects: [{ status: 301, from: 'http://example.com/', to: 'https://example.com/final' }],
    })
  );

  assert.equal(report.redirected, true);
  assert.equal(report.redirectChain.length, 1);
  assert.equal(report.redirectChain[0].status, 301);
});

test('analyze: a non-200 status is reported, not treated as a failure', () => {
  const report = analyze(pageFrom('<h1>Not found</h1>', { status: 404, statusText: 'Not Found' }));

  assert.equal(report.http.status, 404);
  assert.equal(report.http.ok, false);
  const statusCheck = report.checks.find((check) => check.id === 'status');
  assert.equal(statusCheck.status, 'fail');
});

test('analyze: score is between 0 and 100 and rewards a good page', () => {
  const good = analyze(pageFrom(RICH_PAGE)).score;
  const bad = analyze(pageFrom('<html><body></body></html>')).score;

  assert.ok(good >= 0 && good <= 100);
  assert.ok(bad >= 0 && bad <= 100);
  assert.ok(good > bad, `expected the richer page to score higher (${good} vs ${bad})`);
});

test('countWords: ignores script, style and svg content', () => {
  const html = `<body><p>one two three</p><script>alpha bravo charlie delta</script>
    <style>echo foxtrot</style><svg><text>golf</text></svg></body>`;
  const cheerio = require('cheerio');
  assert.equal(countWords(cheerio.load(html)), 3);
});

test('countWords: does not count punctuation-only tokens', () => {
  const cheerio = require('cheerio');
  assert.equal(countWords(cheerio.load('<body><p>one - two | three</p></body>')), 3);
});
