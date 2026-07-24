'use strict';

const cheerio = require('cheerio');

/**
 * Turns a fetched page into the audit report.
 *
 * Pure and synchronous: it takes HTML plus the response metadata and returns
 * plain data. That keeps it trivial to unit test without touching the network.
 */

/** Elements whose text is markup or code, never page copy. */
const NON_CONTENT_SELECTOR = 'script, style, noscript, template, svg, iframe, object, embed';

/** A "word" needs at least one letter or digit, so "-" and "|" do not count. */
const WORDISH = /[\p{L}\p{N}]/u;

/** Weighted checks that make up the overall score. Weights total 100. */
const CHECK_WEIGHTS = {
  status: 20,
  title: 12,
  metaDescription: 12,
  h1: 12,
  imageAlt: 12,
  wordCount: 10,
  responseTime: 8,
  https: 6,
  lang: 4,
  viewport: 4,
};

/**
 * @param {import('./fetchPage').FetchResult} page
 * @returns {object} the audit report sent to the client
 */
function analyze(page) {
  const $ = cheerio.load(page.html);
  const finalUrl = safeUrl(page.finalUrl);

  const meta = extractMeta($);
  const headings = extractHeadings($);
  const images = extractImages($, finalUrl);
  const links = extractLinks($, finalUrl);
  const wordCount = countWords($);

  const report = {
    requestedUrl: page.requestedUrl,
    finalUrl: page.finalUrl,
    redirected: page.redirects.length > 0,
    redirectChain: page.redirects,
    fetchedAt: new Date().toISOString(),

    http: {
      status: page.status,
      statusText: page.statusText,
      ok: page.status >= 200 && page.status < 300,
      contentType: page.contentType,
      contentLengthBytes: page.bytes,
      truncated: page.truncated,
      server: page.headers.get('server') || null,
    },

    timing: {
      responseTimeMs: round(page.timing.ttfbMs),
      downloadMs: round(page.timing.downloadMs),
      totalMs: round(page.timing.totalMs),
    },

    page: {
      title: meta.title,
      titleLength: meta.title ? meta.title.length : 0,
      metaDescription: meta.description,
      metaDescriptionLength: meta.description ? meta.description.length : 0,
      lang: meta.lang,
      charset: meta.charset,
      canonical: meta.canonical,
      viewport: meta.viewport,
      robots: meta.robots,
      favicon: meta.favicon,
      openGraph: meta.openGraph,
    },

    headings: {
      h1Count: headings.h1.length,
      h1: headings.h1.slice(0, 10),
      h2Count: headings.h2,
      h3Count: headings.h3,
      totalCount: headings.total,
    },

    images: {
      total: images.total,
      missingAlt: images.missingAlt,
      decorative: images.decorative,
      withAlt: images.withAlt,
      missingAltSamples: images.samples,
    },

    content: {
      wordCount,
      approximate: true,
      linkCount: links.total,
      internalLinks: links.internal,
      externalLinks: links.external,
    },
  };

  const checks = buildChecks(report);
  report.checks = checks;
  report.score = scoreOf(checks);

  return report;
}

/* ------------------------------------------------------------------ */
/* Extraction                                                          */
/* ------------------------------------------------------------------ */

function extractMeta($) {
  const metaByName = (name) =>
    clean($(`meta[name="${name}" i]`).first().attr('content')) ||
    clean($(`meta[property="${name}" i]`).first().attr('content'));

  return {
    title: clean($('head title').first().text()) || clean($('title').first().text()),
    description: metaByName('description'),
    lang: clean($('html').attr('lang')),
    charset:
      clean($('meta[charset]').first().attr('charset')) ||
      /charset=([\w-]+)/i.exec($('meta[http-equiv="content-type" i]').attr('content') || '')?.[1] ||
      null,
    canonical: clean($('link[rel="canonical" i]').first().attr('href')),
    viewport: metaByName('viewport'),
    robots: metaByName('robots'),
    favicon: clean($('link[rel~="icon" i]').first().attr('href')),
    openGraph: {
      title: metaByName('og:title'),
      description: metaByName('og:description'),
      image: metaByName('og:image'),
    },
  };
}

function extractHeadings($) {
  const h1 = $('h1')
    .map((_, el) => clean($(el).text()))
    .get()
    .filter(Boolean);

  return {
    h1,
    h2: $('h2').length,
    h3: $('h3').length,
    total: $('h1, h2, h3, h4, h5, h6').length,
  };
}

function extractImages($, baseUrl) {
  let missingAlt = 0;
  let decorative = 0;
  let withAlt = 0;
  const samples = [];

  $('img').each((_, el) => {
    const alt = $(el).attr('alt');

    if (alt === undefined || alt === null) {
      missingAlt += 1;
    } else if (alt.trim() === '') {
      // alt="" is a deliberate "this image is decorative" signal, which is
      // valid HTML. Whitespace-only alt is not, so it counts as missing.
      if (alt === '') decorative += 1;
      else missingAlt += 1;
    } else {
      withAlt += 1;
      return;
    }

    if (samples.length < 10 && (alt === undefined || (alt !== '' && alt.trim() === ''))) {
      const src = $(el).attr('src') || $(el).attr('data-src') || '';
      samples.push({
        src: absolutize(src, baseUrl) || '(no src attribute)',
        reason: alt === undefined ? 'no alt attribute' : 'whitespace-only alt',
      });
    }
  });

  return { total: $('img').length, missingAlt, decorative, withAlt, samples };
}

function extractLinks($, baseUrl) {
  let internal = 0;
  let external = 0;
  let total = 0;

  $('a[href]').each((_, el) => {
    const href = ($(el).attr('href') || '').trim();
    if (!href || href.startsWith('#')) return;
    if (/^(mailto:|tel:|javascript:|sms:|data:)/i.test(href)) return;

    total += 1;
    const resolved = baseUrl ? absolutize(href, baseUrl) : null;
    if (!resolved) return;

    try {
      if (new URL(resolved).origin === baseUrl.origin) internal += 1;
      else external += 1;
    } catch {
      /* unresolvable href: counted in the total only */
    }
  });

  return { total, internal, external };
}

function countWords($) {
  const $body = $('body').length ? $('body').clone() : $.root().clone();
  $body.find(NON_CONTENT_SELECTOR).remove();

  const text = $body.text().replace(/\s+/g, ' ').trim();
  if (!text) return 0;

  return text.split(' ').filter((token) => WORDISH.test(token)).length;
}

/* ------------------------------------------------------------------ */
/* Scoring                                                             */
/* ------------------------------------------------------------------ */

function buildChecks(report) {
  const checks = [];
  const add = (id, label, status, message) =>
    checks.push({ id, label, status, message, weight: CHECK_WEIGHTS[id] });

  // HTTP status
  const { status } = report.http;
  if (status >= 200 && status < 300) {
    add('status', 'HTTP status', 'pass', `Server returned ${status}.`);
  } else if (status >= 300 && status < 400) {
    add('status', 'HTTP status', 'warn', `Server returned ${status} without following through.`);
  } else {
    add('status', 'HTTP status', 'fail', `Server returned ${status} ${report.http.statusText}`.trim());
  }

  // Title
  const titleLength = report.page.titleLength;
  if (!report.page.title) {
    add('title', 'Page title', 'fail', 'No <title> tag was found.');
  } else if (titleLength < 15) {
    add('title', 'Page title', 'warn', `Title is only ${titleLength} characters; aim for 15-60.`);
  } else if (titleLength > 60) {
    add('title', 'Page title', 'warn', `Title is ${titleLength} characters and will be truncated in search results.`);
  } else {
    add('title', 'Page title', 'pass', `Title is ${titleLength} characters.`);
  }

  // Meta description
  const descLength = report.page.metaDescriptionLength;
  if (!report.page.metaDescription) {
    add('metaDescription', 'Meta description', 'fail', 'No meta description was found.');
  } else if (descLength < 50) {
    add('metaDescription', 'Meta description', 'warn', `Description is only ${descLength} characters; aim for 50-160.`);
  } else if (descLength > 160) {
    add('metaDescription', 'Meta description', 'warn', `Description is ${descLength} characters and will be truncated.`);
  } else {
    add('metaDescription', 'Meta description', 'pass', `Description is ${descLength} characters.`);
  }

  // H1
  const h1Count = report.headings.h1Count;
  if (h1Count === 1) {
    add('h1', 'H1 heading', 'pass', 'Exactly one H1, as expected.');
  } else if (h1Count === 0) {
    add('h1', 'H1 heading', 'fail', 'The page has no H1 heading.');
  } else {
    add('h1', 'H1 heading', 'warn', `The page has ${h1Count} H1 headings; one is usually preferable.`);
  }

  // Image alt text
  const { total: imgTotal, missingAlt } = report.images;
  if (imgTotal === 0) {
    add('imageAlt', 'Image alt text', 'pass', 'The page has no images.');
  } else if (missingAlt === 0) {
    add('imageAlt', 'Image alt text', 'pass', `All ${imgTotal} images have alt text or are marked decorative.`);
  } else if (missingAlt / imgTotal > 0.5) {
    add('imageAlt', 'Image alt text', 'fail', `${missingAlt} of ${imgTotal} images are missing alt text.`);
  } else {
    add('imageAlt', 'Image alt text', 'warn', `${missingAlt} of ${imgTotal} images are missing alt text.`);
  }

  // Word count
  const words = report.content.wordCount;
  if (words >= 300) {
    add('wordCount', 'Content depth', 'pass', `Roughly ${words} words of copy.`);
  } else if (words >= 100) {
    add('wordCount', 'Content depth', 'warn', `Only about ${words} words of copy.`);
  } else {
    add('wordCount', 'Content depth', 'fail', `Only about ${words} words of copy; the page is nearly empty.`);
  }

  // Response time
  const ms = report.timing.responseTimeMs;
  if (ms < 800) {
    add('responseTime', 'Response time', 'pass', `Responded in ${ms} ms.`);
  } else if (ms < 2500) {
    add('responseTime', 'Response time', 'warn', `Responded in ${ms} ms.`);
  } else {
    add('responseTime', 'Response time', 'fail', `Took ${ms} ms to respond.`);
  }

  // HTTPS
  const isHttps = report.finalUrl.startsWith('https://');
  add('https', 'HTTPS', isHttps ? 'pass' : 'fail', isHttps ? 'Served over HTTPS.' : 'Served over plain HTTP.');

  // Language
  add(
    'lang',
    'Language attribute',
    report.page.lang ? 'pass' : 'warn',
    report.page.lang ? `Declared as "${report.page.lang}".` : 'The <html> tag has no lang attribute.'
  );

  // Viewport
  add(
    'viewport',
    'Mobile viewport',
    report.page.viewport ? 'pass' : 'warn',
    report.page.viewport ? 'A viewport meta tag is present.' : 'No viewport meta tag; the page may not be mobile friendly.'
  );

  return checks;
}

/** Weighted 0-100 score: pass scores full weight, warn half, fail zero. */
function scoreOf(checks) {
  const totalWeight = checks.reduce((sum, check) => sum + check.weight, 0);
  if (totalWeight === 0) return 0;

  const earned = checks.reduce((sum, check) => {
    if (check.status === 'pass') return sum + check.weight;
    if (check.status === 'warn') return sum + check.weight / 2;
    return sum;
  }, 0);

  return Math.round((earned / totalWeight) * 100);
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function clean(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed === '' ? null : trimmed;
}

function absolutize(href, baseUrl) {
  if (!href || !baseUrl) return href || null;
  try {
    return new URL(href, baseUrl).href;
  } catch {
    return href;
  }
}

function safeUrl(href) {
  try {
    return new URL(href);
  } catch {
    return null;
  }
}

function round(value) {
  return Math.round(value);
}

module.exports = { analyze, countWords, scoreOf, CHECK_WEIGHTS };
