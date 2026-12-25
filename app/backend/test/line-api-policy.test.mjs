// Outbound policy: allowlist semantics and DNS pinning (pure, injected lookup).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseAllowList, authorizeTarget, pinnedLookup, isPublicAddress } from '../src/services/line-api/policy.mjs';

const blocked = (promise) => assert.rejects(promise, (err) => err.code === 'LINEAPI_URL_BLOCKED' && err.status === 400 && err.retryable === false);

const lookupOf = (table) => async (host) => (table[host] || []).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));

test('public addresses pass; private, loopback, reserved and metadata addresses do not', () => {
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700::1111'), true);
  for (const address of ['10.0.0.1', '192.168.1.1', '172.16.0.1', '127.0.0.1', '::1', '0.0.0.0', '169.254.169.254', 'fe80::1', 'fd00::1', '100.64.0.1', '::ffff:10.0.0.1', '64:ff9b::a00:1']) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test('allowlist parsing accepts IPs, CIDRs, exact hosts and suffix wildcards; junk is dropped', () => {
  const list = parseAllowList(['10.20.30.40', '10.20.30.0/24', '*.plant.local', 'pi.plant.local', 'FD00::/8', 'not a host!', '/24', '1.2.3.4/40']);
  assert.deepEqual([...list.exactIps], ['10.20.30.40']);
  assert.deepEqual(list.cidrs.map((c) => `${c.base}/${c.bits}`), ['10.20.30.0/24', 'fd00::/8']);
  assert.deepEqual([...list.hostnames], ['pi.plant.local']);
  assert.deepEqual([...list.suffixes], ['plant.local']);
});

test('literal IPs: public by default, private only when listed, metadata never', async () => {
  const result = await authorizeTarget('http://8.8.8.8/x', { allowHosts: [] });
  assert.deepEqual(result.addresses, [{ address: '8.8.8.8', family: 4 }]);
  await blocked(authorizeTarget('http://10.20.30.41/x', { allowHosts: [] }));
  await blocked(authorizeTarget('http://127.0.0.1:8080/x', { allowHosts: [] }));
  await blocked(authorizeTarget('http://localhost/x', { allowHosts: [], lookup: lookupOf({ localhost: ['127.0.0.1'] }) }));
  const listed = await authorizeTarget('http://10.20.30.41:8080/x', { allowHosts: ['10.20.30.0/24'] });
  assert.deepEqual(listed.addresses, [{ address: '10.20.30.41', family: 4 }]);
  const exact = await authorizeTarget('http://127.0.0.1:8080/x', { allowHosts: ['127.0.0.1'] });
  assert.equal(exact.addresses[0].address, '127.0.0.1');
  await blocked(authorizeTarget('http://169.254.169.254/latest/meta-data', { allowHosts: ['169.254.0.0/16', '169.254.169.254'] }));
  await blocked(authorizeTarget('ftp://8.8.8.8/x', { allowHosts: [] }));
  await blocked(authorizeTarget('not a url', { allowHosts: [] }));
});

test('host names: every resolved address must be public or listed; a listed name authorizes its addresses', async () => {
  const publicOnly = lookupOf({ 'api.plant.example': ['203.0.113.9'] });
  // 203.0.113.0/24 is a documentation range (reserved) → must be listed to pass.
  await blocked(authorizeTarget('https://api.plant.example/x', { allowHosts: [], lookup: publicOnly }));
  const byCidr = await authorizeTarget('https://api.plant.example/x', { allowHosts: ['203.0.113.0/24'], lookup: publicOnly });
  assert.equal(byCidr.addresses.length, 1);
  const exact = await authorizeTarget('https://api.plant.example/x', { allowHosts: ['203.0.113.9'], lookup: publicOnly });
  assert.equal(exact.addresses[0].address, '203.0.113.9');
  const mixed = lookupOf({ 'api.plant.example': ['8.8.8.8', '10.0.0.5'] });
  await blocked(authorizeTarget('https://api.plant.example/x', { allowHosts: [], lookup: mixed }));
  const byName = await authorizeTarget('https://api.plant.local/x', { allowHosts: ['*.plant.local'], lookup: lookupOf({ 'api.plant.local': ['10.0.0.5'] }) });
  assert.equal(byName.addresses[0].address, '10.0.0.5');
  const unlistedSuffix = lookupOf({ 'api.other.local': ['10.0.0.5'] });
  await blocked(authorizeTarget('https://api.other.local/x', { allowHosts: ['*.plant.local'], lookup: unlistedSuffix }));
  await assert.rejects(authorizeTarget('https://down.example/x', {
    allowHosts: ['*.plant.local'], lookup: async () => { throw new Error('ENOTFOUND'); },
  }), (err) => err.code === 'LINEAPI_DNS_FAILED' && err.status === 502 && err.retryable === true);
  await assert.rejects(authorizeTarget('https://empty.example/x', { allowHosts: [], lookup: lookupOf({}) }),
    (err) => err.code === 'LINEAPI_DNS_FAILED');
});

test('pinned lookup answers only for the validated host with the validated addresses', async () => {
  const lookup = pinnedLookup([{ address: '10.0.0.5', family: 4 }, { address: 'fd00::5', family: 6 }], 'api.plant.local');
  const call = (hostname, options) => new Promise((resolve, reject) => lookup(hostname, options, (err, value, family) => (err ? reject(err) : resolve({ value, family }))));
  assert.deepEqual(await call('api.plant.local', { all: true }), {
    value: [{ address: '10.0.0.5', family: 4 }, { address: 'fd00::5', family: 6 }], family: undefined,
  });
  assert.deepEqual(await call('API.PLANT.LOCAL', { family: 4 }), { value: '10.0.0.5', family: 4 });
  assert.deepEqual(await call('api.plant.local', { family: 'IPv6' }), { value: 'fd00::5', family: 6 });
  await assert.rejects(call('rebind.evil.example', {}), (err) => err.code === 'ENOTFOUND');
  // The two-argument legacy form (hostname, callback).
  await new Promise((resolve, reject) => lookup('api.plant.local', (err, value) => (err ? reject(err) : (assert.equal(value, '10.0.0.5'), resolve()))));
});
