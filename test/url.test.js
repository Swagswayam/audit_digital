'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { normalizeUrl, isIpLiteral } = require('../src/lib/url');

test('normalizeUrl: accepts a fully qualified https URL unchanged', () => {
  assert.equal(normalizeUrl('https://example.com/path?a=1').href, 'https://example.com/path?a=1');
});

test('normalizeUrl: upgrades a bare hostname to https', () => {
  assert.equal(normalizeUrl('example.com').href, 'https://example.com/');
});

test('normalizeUrl: trims surrounding whitespace', () => {
  assert.equal(normalizeUrl('   example.com/a   ').href, 'https://example.com/a');
});

test('normalizeUrl: keeps an explicit http scheme', () => {
  assert.equal(normalizeUrl('http://example.com').protocol, 'http:');
});

test('normalizeUrl: strips embedded credentials and the fragment', () => {
  const url = normalizeUrl('https://user:secret@example.com/p#section');
  assert.equal(url.username, '');
  assert.equal(url.password, '');
  assert.equal(url.hash, '');
  assert.equal(url.href, 'https://example.com/p');
});

test('normalizeUrl: rejects a missing value', () => {
  assert.throws(() => normalizeUrl(undefined), { code: 'MISSING_URL', status: 400 });
  assert.throws(() => normalizeUrl(''), { code: 'MISSING_URL' });
  assert.throws(() => normalizeUrl('    '), { code: 'MISSING_URL' });
});

test('normalizeUrl: rejects a non-string value', () => {
  assert.throws(() => normalizeUrl(42), { code: 'MISSING_URL' });
  assert.throws(() => normalizeUrl({ url: 'example.com' }), { code: 'MISSING_URL' });
});

test('normalizeUrl: rejects non-http protocols', () => {
  for (const value of [
    'file:///etc/passwd',
    'ftp://example.com',
    'javascript:alert(1)',
    'data:text/html,hi',
  ]) {
    assert.throws(() => normalizeUrl(value), { code: 'UNSUPPORTED_PROTOCOL' }, value);
  }
});

test('normalizeUrl: rejects unparseable input', () => {
  assert.throws(() => normalizeUrl('http://'), { code: 'INVALID_URL' });
  assert.throws(() => normalizeUrl('not a url at all'), { code: 'INVALID_URL' });
  assert.throws(() => normalizeUrl('https://'), { code: 'INVALID_URL' });
});

test('normalizeUrl: rejects single-label hostnames', () => {
  assert.throws(() => normalizeUrl('https://intranet'), { code: 'INVALID_URL' });
});

test('normalizeUrl: rejects embedded control characters', () => {
  // CR/LF or NUL smuggled into a URL is a classic request-splitting probe.
  const crlf = 'https://example.com/a\r\nHost: evil.com';
  const nul = 'https://example.com/a\u0000b';
  assert.throws(() => normalizeUrl(crlf), { code: 'INVALID_URL' });
  assert.throws(() => normalizeUrl(nul), { code: 'INVALID_URL' });
});

test('normalizeUrl: rejects an over-long URL', () => {
  const long = `https://example.com/${'a'.repeat(3000)}`;
  assert.throws(() => normalizeUrl(long), { code: 'URL_TOO_LONG' });
});

test('normalizeUrl: allows IP literals through validation', () => {
  assert.equal(normalizeUrl('http://93.184.215.14/').hostname, '93.184.215.14');
});

test('isIpLiteral: distinguishes literals from names', () => {
  assert.equal(isIpLiteral('127.0.0.1'), true);
  assert.equal(isIpLiteral('[::1]'), true);
  assert.equal(isIpLiteral('example.com'), false);
});
