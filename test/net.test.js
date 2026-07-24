'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { classifyAddress, assertPublicHost } = require('../src/lib/net');

test('classifyAddress: flags reserved IPv4 ranges', () => {
  const blocked = [
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254', // cloud metadata endpoint
    '0.0.0.0',
    '100.64.0.1',
    '224.0.0.1',
    '255.255.255.255',
  ];
  for (const ip of blocked) {
    assert.ok(classifyAddress(ip), `${ip} should be blocked`);
  }
});

test('classifyAddress: allows public IPv4', () => {
  for (const ip of ['8.8.8.8', '93.184.215.14', '1.1.1.1', '172.32.0.1', '11.0.0.1']) {
    assert.equal(classifyAddress(ip), null, `${ip} should be allowed`);
  }
});

test('classifyAddress: flags reserved IPv6 ranges', () => {
  for (const ip of ['::1', '::', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1']) {
    assert.ok(classifyAddress(ip), `${ip} should be blocked`);
  }
});

test('classifyAddress: allows public IPv6', () => {
  assert.equal(classifyAddress('2606:4700:4700::1111'), null);
  assert.equal(classifyAddress('2001:4860:4860::8888'), null);
});

test('assertPublicHost: refuses loopback literals', async () => {
  await assert.rejects(() => assertPublicHost('127.0.0.1'), { code: 'BLOCKED_HOST', status: 403 });
  await assert.rejects(() => assertPublicHost('[::1]'), { code: 'BLOCKED_HOST' });
});

test('assertPublicHost: refuses the localhost name without a DNS lookup', async () => {
  await assert.rejects(() => assertPublicHost('localhost'), { code: 'BLOCKED_HOST' });
  await assert.rejects(() => assertPublicHost('api.localhost'), { code: 'BLOCKED_HOST' });
});

test('assertPublicHost: refuses the cloud metadata address', async () => {
  await assert.rejects(() => assertPublicHost('169.254.169.254'), {
    code: 'BLOCKED_HOST',
  });
});

test('assertPublicHost: reports an unresolvable hostname as DNS_FAILURE', async () => {
  await assert.rejects(
    () => assertPublicHost('this-host-does-not-exist-page-pulse-test.invalid'),
    { code: 'DNS_FAILURE', status: 502 }
  );
});
