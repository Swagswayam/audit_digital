'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');

const config = require('../config');
const { AppError } = require('./errors');
const { unwrapIpv6 } = require('./url');

/**
 * SSRF guard.
 *
 * The service fetches URLs supplied by anonymous users, so without this a
 * caller could point it at `http://169.254.169.254/` (cloud metadata) or at
 * internal hosts behind the deploy's firewall and read the response back out
 * of the JSON report. We resolve the hostname ourselves and refuse anything
 * that lands on a reserved range, and we re-run the check on every redirect
 * hop so a public host cannot bounce us inward.
 */

/** IPv4 ranges that must never be reachable through this service. */
const BLOCKED_V4 = [
  ['0.0.0.0', 8, 'unspecified'],
  ['10.0.0.0', 8, 'private'],
  ['100.64.0.0', 10, 'carrier-grade NAT'],
  ['127.0.0.0', 8, 'loopback'],
  ['169.254.0.0', 16, 'link-local / cloud metadata'],
  ['172.16.0.0', 12, 'private'],
  ['192.0.0.0', 24, 'IETF protocol assignments'],
  ['192.0.2.0', 24, 'documentation'],
  ['192.168.0.0', 16, 'private'],
  ['198.18.0.0', 15, 'benchmarking'],
  ['198.51.100.0', 24, 'documentation'],
  ['203.0.113.0', 24, 'documentation'],
  ['224.0.0.0', 4, 'multicast'],
  ['240.0.0.0', 4, 'reserved'],
];

/** Convert dotted-quad IPv4 to a 32-bit unsigned integer. */
function ipv4ToInt(ip) {
  return ip.split('.').reduce((acc, octet) => ((acc << 8) + Number(octet)) >>> 0, 0);
}

/**
 * Classify an IPv4 address.
 * @returns {string|null} reason it is blocked, or null when it is public.
 */
function classifyIpv4(ip) {
  const value = ipv4ToInt(ip);
  for (const [base, bits, reason] of BLOCKED_V4) {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    if ((value & mask) === (ipv4ToInt(base) & mask)) return reason;
  }
  if (ip === '255.255.255.255') return 'broadcast';
  return null;
}

/**
 * Classify an IPv6 address.
 * @returns {string|null} reason it is blocked, or null when it is public.
 */
function classifyIpv6(ip) {
  const address = ip.toLowerCase().split('%')[0]; // drop any zone index

  // IPv4-mapped (::ffff:1.2.3.4) and IPv4-compatible forms tunnel v4 rules.
  const mapped = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return classifyIpv4(mapped[1]);

  if (address === '::') return 'unspecified';
  if (address === '::1') return 'loopback';

  const head = address.split(':')[0];
  const prefix = Number.parseInt(head.padStart(4, '0').slice(0, 4), 16);
  if (Number.isNaN(prefix)) return null;

  if ((prefix & 0xfe00) === 0xfc00) return 'unique local';
  if ((prefix & 0xffc0) === 0xfe80) return 'link-local';
  if ((prefix & 0xff00) === 0xff00) return 'multicast';
  return null;
}

/**
 * @param {string} ip
 * @returns {string|null} reason the address is blocked, or null when allowed.
 */
function classifyAddress(ip) {
  const version = net.isIP(ip);
  if (version === 4) return classifyIpv4(ip);
  if (version === 6) return classifyIpv6(ip);
  return 'unparseable address';
}

/**
 * Resolve a hostname and refuse it if any of its addresses is reserved.
 *
 * All resolved addresses are checked, not just the first: a hostname with both
 * a public and a loopback A record must not be treated as safe.
 *
 * @param {string} hostname as it appears on a URL (IPv6 may be bracketed)
 * @returns {Promise<string[]>} the resolved addresses
 * @throws {AppError} BLOCKED_HOST | DNS_FAILURE
 */
async function assertPublicHost(hostname) {
  if (config.security.allowPrivateHosts) return [];

  const host = unwrapIpv6(hostname);

  // A literal IP needs no DNS round trip.
  if (net.isIP(host)) {
    const reason = classifyAddress(host);
    if (reason) {
      throw new AppError(
        'BLOCKED_HOST',
        `Requests to ${host} are not allowed (${reason} address).`,
        { host, reason }
      );
    }
    return [host];
  }

  // ".localhost" is reserved for loopback by RFC 6761 regardless of DNS.
  const lower = host.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    throw new AppError('BLOCKED_HOST', 'Requests to localhost are not allowed.', {
      host,
      reason: 'loopback',
    });
  }

  let records;
  try {
    records = await dns.lookup(host, { all: true, verbatim: true });
  } catch (error) {
    throw new AppError(
      'DNS_FAILURE',
      `Could not resolve "${host}". Check the domain name is spelled correctly.`,
      { host, cause: error.code || 'ENOTFOUND' }
    );
  }

  if (!records || records.length === 0) {
    throw new AppError('DNS_FAILURE', `"${host}" did not resolve to any address.`, { host });
  }

  for (const record of records) {
    const reason = classifyAddress(record.address);
    if (reason) {
      throw new AppError(
        'BLOCKED_HOST',
        `"${host}" resolves to a ${reason} address, which cannot be audited.`,
        { host, address: record.address, reason }
      );
    }
  }

  return records.map((record) => record.address);
}

module.exports = { assertPublicHost, classifyAddress, classifyIpv4, classifyIpv6 };
