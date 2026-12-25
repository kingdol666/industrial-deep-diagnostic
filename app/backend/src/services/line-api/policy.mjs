// Outbound policy — the single place that decides which target a registered
// tool may reach. Default: public addresses only. Intranet plants are reached
// by an explicit admin-owned allowlist (`integrations.line_api.allow_hosts`,
// config file only). Every hop of a redirect and every `file_url` download is
// re-validated here, and the validated addresses are what the transport
// actually connects to (DNS pinning — no rebinding window).
import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';
import { isPrivateAddress } from '../dataset-spec.service.mjs';
import { lineApiFail } from './errors.mjs';

/** Cloud metadata endpoints stay blocked even when an admin lists the range. */
const METADATA_ADDRESS = '169.254.169.254';
const BLOCKED_V6 = [/^64:ff9b::/i, /^2002::/i, /^2001:db8:/i];

export function isPublicAddress(address) {
  if (typeof address !== 'string') return false;
  if (address.toLowerCase() === METADATA_ADDRESS) return false;
  if (isPrivateAddress(address)) return false;
  const lower = address.toLowerCase();
  if (isIP(address) === 6 && BLOCKED_V6.some((re) => re.test(lower))) return false;
  return true;
}

function ipv4ToInt(ip) {
  return ip.split('.').reduce((n, part) => ((n << 8) | Number(part)) >>> 0, 0);
}

/** Expand an IPv6 literal (with `::` and an optional embedded IPv4 tail) to 16 bytes. */
function ipv6ToBytes(ip) {
  let text = ip.toLowerCase();
  const zone = text.indexOf('%');
  if (zone >= 0) text = text.slice(0, zone);
  let tail = null;
  const embedded = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (embedded) {
    tail = embedded[2].split('.').map(Number);
    const hex = ((tail[0] << 8) | tail[1]).toString(16) + ':' + ((tail[2] << 8) | tail[3]).toString(16);
    text = embedded[1] + hex;
  }
  const [head, rest] = text.split('::');
  const left = head ? head.split(':').filter(Boolean) : [];
  const right = rest !== undefined ? (rest ? rest.split(':').filter(Boolean) : []) : [];
  const missing = 8 - left.length - right.length;
  const groups = rest !== undefined ? [...left, ...Array(Math.max(0, missing)).fill('0'), ...right] : left;
  const bytes = new Uint8Array(16);
  groups.slice(0, 8).forEach((group, index) => {
    const value = Number.parseInt(group || '0', 16);
    bytes[index * 2] = (value >> 8) & 0xff;
    bytes[index * 2 + 1] = value & 0xff;
  });
  return bytes;
}

function inCidr(address, family, entry) {
  if (entry.family !== family) return false;
  if (family === 4) {
    const mask = entry.bits === 0 ? 0 : (0xffffffff << (32 - entry.bits)) >>> 0;
    return ((ipv4ToInt(address) & mask) >>> 0) === ((ipv4ToInt(entry.base) & mask) >>> 0);
  }
  const a = ipv6ToBytes(address);
  const b = ipv6ToBytes(entry.base);
  let remaining = entry.bits;
  for (let i = 0; i < 16 && remaining > 0; i += 1) {
    const width = Math.min(8, remaining);
    const shift = 8 - width;
    if (((a[i] >> shift) & 0xff) !== ((b[i] >> shift) & 0xff)) return false;
    remaining -= width;
  }
  return true;
}

/**
 * `["10.20.30.40", "10.20.30.0/24", "*.plant.local", "pi-history.plant.local"]`
 * → literal IPs, CIDRs, exact host names and host-name suffixes.
 */
export function parseAllowList(entries) {
  const list = { exactIps: new Set(), cidrs: [], hostnames: new Set(), suffixes: new Set() };
  for (const raw of Array.isArray(entries) ? entries : []) {
    const entry = String(raw).trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (!entry) continue;
    if (entry.includes('/')) {
      const [base, bitsText] = entry.split('/');
      const family = isIP(base);
      const bits = Number(bitsText);
      if (family && Number.isInteger(bits) && bits >= 0 && bits <= (family === 4 ? 32 : 128)) {
        list.cidrs.push({ base, bits, family });
      }
      continue;
    }
    if (isIP(entry)) { list.exactIps.add(entry); continue; }
    if (entry.startsWith('*.')) { list.suffixes.add(entry.slice(2)); continue; }
    if (/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/.test(entry)) list.hostnames.add(entry);
  }
  return list;
}

function normalizeFamily(family) {
  if (family === 'IPv4') return 4;
  if (family === 'IPv6') return 6;
  const n = Number(family);
  return n === 4 || n === 6 ? n : 0;
}

/**
 * Decide whether `input` may be reached and return the addresses the transport
 * must use. Throws a typed error when the target is not allowed.
 *
 * @param {string|URL} input
 * @param {{ allowHosts?: string[], allow?: object, lookup?: Function }} [options]
 * @returns {Promise<{ host: string, addresses: Array<{address: string, family: number}> }>}
 */
export async function authorizeTarget(input, { allowHosts = [], allow = null, lookup = dnsLookup } = {}) {
  const list = allow || parseAllowList(allowHosts);
  let url;
  try { url = input instanceof URL ? input : new URL(String(input)); } catch {
    throw lineApiFail('LINEAPI_URL_BLOCKED', 'URL 无效');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw lineApiFail('LINEAPI_URL_BLOCKED', '仅允许 http/https');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === METADATA_ADDRESS) throw lineApiFail('LINEAPI_URL_BLOCKED', '云元数据地址永久拒绝');
  const byName = list.hostnames.has(host) || [...list.suffixes].some((suffix) => host.endsWith(`.${suffix}`));
  const allowedIp = (address, family) => isPublicAddress(address)
    || list.exactIps.has(address) || list.cidrs.some((entry) => inCidr(address, family, entry));

  if (isIP(host)) {
    if (!(byName || allowedIp(host, isIP(host)))) throw lineApiFail('LINEAPI_URL_BLOCKED', '目标地址未被出站策略允许');
    return { host, addresses: [{ address: host, family: isIP(host) }] };
  }

  let resolved;
  try { resolved = await lookup(host, { all: true, verbatim: true }); } catch {
    throw lineApiFail('LINEAPI_DNS_FAILED', '域名解析失败');
  }
  const addresses = (Array.isArray(resolved) ? resolved : [resolved])
    .map((entry) => (typeof entry === 'string' ? { address: entry, family: isIP(entry) } : entry))
    .filter((entry) => entry && isIP(entry.address))
    .map((entry) => ({ address: entry.address, family: entry.family || isIP(entry.address) }));
  if (!addresses.length) throw lineApiFail('LINEAPI_DNS_FAILED', '域名无解析结果');
  for (const entry of addresses) {
    // A listed host name authorizes all of its addresses; otherwise every
    // address must be public or individually listed (mixed answers are refused).
    if (!(byName || allowedIp(entry.address, entry.family))) {
      throw lineApiFail('LINEAPI_URL_BLOCKED', '域名解析到未被允许的地址');
    }
  }
  return { host, addresses };
}

/**
 * `dns.lookup`-compatible resolver that answers only for the validated host
 * and only with the validated addresses. Anything else is ENOTFOUND, so the
 * connection can never be moved to an address the policy did not see.
 */
export function pinnedLookup(addresses, host) {
  const expected = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  return function lookup(hostname, options, callback) {
    let opts = options;
    let done = callback;
    if (typeof opts === 'function') { done = opts; opts = {}; }
    const finish = (err, value, family) => process.nextTick(() => done(err, value, family));
    if (String(hostname).toLowerCase().replace(/^\[|\]$/g, '') !== expected) {
      const err = new Error('hostname was not authorized for this request');
      err.code = 'ENOTFOUND';
      return finish(err);
    }
    const family = normalizeFamily(opts?.family);
    const usable = addresses.filter((entry) => family === 0 || entry.family === family);
    if (!usable.length) {
      const err = new Error('no authorized address for the requested family');
      err.code = 'ENOTFOUND';
      return finish(err);
    }
    if (opts?.all) return finish(null, usable.map((entry) => ({ address: entry.address, family: entry.family })));
    return finish(null, usable[0].address, usable[0].family);
  };
}

export { METADATA_ADDRESS };
