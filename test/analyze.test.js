'use strict';

/**
 * Tests for the parsing logic - `analyze()` turning HTML into a report.
 *
 * Organised as one happy path plus the failure cases that matter, because the
 * interesting question about a parser is never "does it work on good input",
 * it is "what does it do when the input is broken". `analyze()` is pure and
 * synchronous, so all of this runs without a socket.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const cheerio = require('cheerio');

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

/* ------------------------------------------------------------------ */

describe('happy path: a well-formed page', () => {
  test('reports every metric the brief asks for', () => {
    const report = analyze(pageFrom(RICH_PAGE));

    assert.equal(report.http.status, 200);
    assert.equal(report.http.ok, true);
    assert.equal(report.timing.responseTimeMs, 120);
    assert.equal(report.page.title, 'A perfectly reasonable page title here');
    assert.match(report.page.metaDescription, /^A meta description/);
    assert.equal(report.headings.h1Count, 1);
    assert.equal(report.images.total, 4);
    assert.ok(report.content.wordCount > 0);
  });

  test('counts only images that genuinely lack alt text', () => {
    const report = analyze(pageFrom(RICH_PAGE));

    // alt="" is a valid "this image is decorative" signal, so it is not
    // a defect. Whitespace-only alt is not valid, so it is.
    assert.equal(report.images.withAlt, 1);
    assert.equal(report.images.decorative, 1);
    assert.equal(report.images.missingAlt, 2);
    assert.equal(report.images.missingAltSamples.length, 2);
    assert.equal(report.images.missingAltSamples[0].reason, 'no alt attribute');
  });

  test('classifies internal and external links, ignoring anchors and mailto', () => {
    const report = analyze(pageFrom(RICH_PAGE));

    assert.equal(report.content.linkCount, 2);
    assert.equal(report.content.internalLinks, 1);
    assert.equal(report.content.externalLinks, 1);
  });

  test('reads document metadata', () => {
    const report = analyze(pageFrom(RICH_PAGE));

    assert.equal(report.page.lang, 'en-GB');
    assert.equal(report.page.charset, 'utf-8');
    assert.equal(report.page.canonical, 'https://example.com/canonical');
    assert.equal(report.page.viewport, 'width=device-width, initial-scale=1');
    assert.equal(report.page.openGraph.title, 'Social title');
    assert.equal(report.headings.h2Count, 2);
    assert.equal(report.headings.h3Count, 1);
  });

  test('records the redirect chain', () => {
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
});

/* ------------------------------------------------------------------ */

describe('failure case: malformed markup', () => {
  test('unclosed tags produce a report rather than an exception', () => {
    const broken = '<html><head><title>Broken</title><body><h1>Open<p>text<img src=x><div>';
    const report = analyze(pageFrom(broken));

    assert.equal(report.page.title, 'Broken');
    assert.equal(report.headings.h1Count, 1);
    assert.equal(report.images.missingAlt, 1);
  });

  test('tags closed in the wrong order do not derail the parse', () => {
    const tangled = '<body><h1><p>text</h1></p><img alt="ok" src="/a"><h1>second</h1></body>';
    const report = analyze(pageFrom(tangled));

    assert.equal(report.headings.h1Count, 2);
    assert.equal(report.images.missingAlt, 0);
  });

  test('a stray unclosed <title> swallowing the document is still handled', () => {
    // title is RCDATA, so an unclosed one eats the rest of the page. The
    // right answer is a truthful "no headings found", not a crash.
    const swallowed = '<html><head><title>Never closed<body><h1>Invisible</h1>';
    const report = analyze(pageFrom(swallowed));

    assert.equal(report.headings.h1Count, 0);
    assert.ok(report.page.title.startsWith('Never closed'));
  });

  test('attributes in unexpected shapes are read anyway', () => {
    const odd = `<HTML LANG="fr"><HEAD><TITLE>Upper case</TITLE>
      <META NAME="Description" CONTENT="Mixed case attributes">
      </HEAD><BODY><H1>Shouting</H1><IMG SRC='/a.png' ALT='quoted oddly'></BODY></HTML>`;
    const report = analyze(pageFrom(odd));

    assert.equal(report.page.title, 'Upper case');
    assert.equal(report.page.metaDescription, 'Mixed case attributes');
    assert.equal(report.page.lang, 'fr');
    assert.equal(report.headings.h1Count, 1);
    assert.equal(report.images.missingAlt, 0);
  });
});

describe('failure case: empty or content-free input', () => {
  test('an empty document yields nulls and zeroes, not undefined', () => {
    const report = analyze(pageFrom('<html><body></body></html>'));

    assert.equal(report.page.title, null);
    assert.equal(report.page.metaDescription, null);
    assert.equal(report.page.canonical, null);
    assert.equal(report.headings.h1Count, 0);
    assert.equal(report.images.total, 0);
    assert.equal(report.content.wordCount, 0);
    assert.equal(typeof report.score, 'number');
  });

  test('a body of pure whitespace counts as zero words', () => {
    const report = analyze(pageFrom('<body>   \n\t   </body>'));
    assert.equal(report.content.wordCount, 0);
  });

  test('plain text served as HTML is parsed rather than rejected', () => {
    // Some servers label a text file text/html. The parser wraps it in a
    // body, so the word count is still meaningful.
    const report = analyze(pageFrom('just four plain words'));

    assert.equal(report.page.title, null);
    assert.equal(report.content.wordCount, 4);
  });

  test('a document that is only a comment does not crash', () => {
    const report = analyze(pageFrom('<!-- nothing to see here -->'));
    assert.equal(report.content.wordCount, 0);
  });
});

describe('failure case: a page that failed to load properly', () => {
  test('a 404 is reported as data, and the status check fails', () => {
    const report = analyze(
      pageFrom('<title>Missing</title><h1>Not found</h1>', { status: 404, statusText: 'Not Found' })
    );

    assert.equal(report.http.status, 404);
    assert.equal(report.http.ok, false);
    assert.equal(report.page.title, 'Missing');
    assert.equal(report.checks.find((c) => c.id === 'status').status, 'fail');
  });

  test('a 500 is still parsed, so error pages can be audited too', () => {
    const report = analyze(pageFrom('<h1>Server error</h1>', { status: 500, statusText: 'Internal Server Error' }));

    assert.equal(report.http.ok, false);
    assert.equal(report.headings.h1Count, 1);
  });

  test('a truncated body is flagged and the head is still read', () => {
    const report = analyze(
      pageFrom('<head><title>Cut short</title></head><body><h1>Partial', { truncated: true })
    );

    assert.equal(report.http.truncated, true);
    assert.equal(report.page.title, 'Cut short');
  });
});

/* ------------------------------------------------------------------ */

describe('word counting', () => {
  test('ignores script, style and svg content', () => {
    const html = `<body><p>one two three</p><script>alpha bravo charlie delta</script>
      <style>echo foxtrot</style><svg><text>golf</text></svg></body>`;
    assert.equal(countWords(cheerio.load(html)), 3);
  });

  test('does not count punctuation-only tokens', () => {
    assert.equal(countWords(cheerio.load('<body><p>one - two | three</p></body>')), 3);
  });

  test('counts non-Latin scripts as words', () => {
    // The token filter is Unicode-aware, so this is three words, not zero.
    assert.equal(countWords(cheerio.load('<body><p>बहुत अच्छा दिन</p></body>')), 3);
  });

  test('treats numbers as words but bare symbols as noise', () => {
    assert.equal(countWords(cheerio.load('<body><p>2026 &amp; ~ 42</p></body>')), 2);
  });
});

describe('scoring', () => {
  test('stays within 0-100 and rewards the better page', () => {
    const good = analyze(pageFrom(RICH_PAGE)).score;
    const bad = analyze(pageFrom('<html><body></body></html>')).score;

    assert.ok(good >= 0 && good <= 100);
    assert.ok(bad >= 0 && bad <= 100);
    assert.ok(good > bad, `expected the richer page to score higher (${good} vs ${bad})`);
  });

  test('every check carries a weight and a recognised status', () => {
    const report = analyze(pageFrom(RICH_PAGE));

    for (const check of report.checks) {
      assert.ok(['pass', 'warn', 'fail'].includes(check.status), check.id);
      assert.equal(typeof check.weight, 'number', check.id);
      assert.ok(check.message.length > 0, check.id);
    }
    assert.equal(
      report.checks.reduce((sum, c) => sum + c.weight, 0),
      100,
      'check weights should total 100'
    );
  });
});
