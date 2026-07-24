'use strict';

/**
 * The SSRF guard, tested through the public API with default settings
 * (ALLOW_PRIVATE_HOSTS unset). Deliberately a separate file so it runs in its
 * own process and cannot inherit the relaxed config used by api.test.js.
 */

process.env.NODE_ENV = 'test';
process.env.RATE_LIMIT_ENABLED = 'false';
delete process.env.ALLOW_PRIVATE_HOSTS;

const test = require('node:test');
const assert = require('node:assert/strict');

const { createApp } = require('../src/app');

let app;
let appUrl;

test.before(async () => {
  app = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => app.on('listening', resolve));
  appUrl = `http://127.0.0.1:${app.address().port}`;
});

test.after(() => new Promise((resolve) => app.close(resolve)));

async function audit(target) {
  const response = await fetch(`${appUrl}/api/audit?url=${encodeURIComponent(target)}`);
  return { status: response.status, body: await response.json() };
}

test('refuses loopback addresses', async () => {
  for (const target of ['http://127.0.0.1:8080/', 'http://localhost:3000/', 'http://[::1]/']) {
    const { status, body } = await audit(target);
    assert.equal(status, 403, target);
    assert.equal(body.error.code, 'BLOCKED_HOST', target);
  }
});

test('refuses private network ranges', async () => {
  for (const target of ['http://10.0.0.1/', 'http://192.168.1.1/', 'http://172.16.0.1/']) {
    const { status, body } = await audit(target);
    assert.equal(status, 403, target);
    assert.equal(body.error.code, 'BLOCKED_HOST', target);
  }
});

test('refuses the cloud metadata endpoint', async () => {
  const { status, body } = await audit('http://169.254.169.254/latest/meta-data/');

  assert.equal(status, 403);
  assert.equal(body.error.code, 'BLOCKED_HOST');
  assert.equal(body.error.details.reason, 'link-local / cloud metadata');
});

test('refuses a hostname that resolves to loopback', async () => {
  // *.localhost is reserved for loopback by RFC 6761.
  const { status, body } = await audit('http://anything.localhost/');

  assert.equal(status, 403);
  assert.equal(body.error.code, 'BLOCKED_HOST');
});
