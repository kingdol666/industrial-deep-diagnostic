// Transport — one request with manual redirects, per-hop policy checks, DNS
// pinning, a streaming byte cap and a timeout. The caller supplies the
// `authorize(url)` predicate (policy.mjs); this module never decides on its own
// whether a target is allowed.
//
// `fetchImpl` is the test seam: when injected, every hop still goes through
// `authorize`, so redirect handling is exercised without touching the network.
import { lookup as dnsLookup } from 'node:dns/promises';
import { Agent, EnvHttpProxyAgent, fetch as undiciFetch } from 'undici';
import { lineApiFail } from './errors.mjs';
import { pinnedLookup } from './policy.mjs';
import { maskSecrets } from './redact.mjs';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 3;
const ERROR_SNIPPET_BYTES = 2048;

// Outbound proxy support: deployments behind an explicit proxy configure
// HTTP(S)_PROXY (the same env convention the backend's own fetch egress uses).
// undici's env proxy agent picks the route per URL; loopback stays direct so
// local test doubles remain reachable even when NO_PROXY is not set.
function proxiedEgress() {
  return Boolean(process.env.https_proxy || process.env.HTTPS_PROXY
    || process.env.http_proxy || process.env.HTTP_PROXY);
}

function transportError(err) {
  const cause = err?.cause || err;
  const code = cause?.code || err?.code;
  const name = err?.name;
  if (name === 'TimeoutError' || name === 'AbortError' || code === 'UND_ERR_HEADERS_TIMEOUT'
    || code === 'UND_ERR_BODY_TIMEOUT' || code === 'ETIMEDOUT') {
    return lineApiFail('LINEAPI_TIMEOUT', '连接或读取产线接口超时');
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'EAI_NONAME' || code === 'EAI_NODATA') {
    return lineApiFail('LINEAPI_DNS_FAILED', '域名解析失败');
  }
  return lineApiFail('LINEAPI_UPSTREAM_UNREACHABLE', `产线接口无法连接（${code || name || '网络错误'}）`);
}

function upstreamStatusError(status, snippet) {
  const detail = snippet ? `: ${snippet}` : '';
  const common = { upstream_status: status, ...(snippet ? { upstream_body: snippet } : {}) };
  if (status === 401 || status === 403) return lineApiFail('LINEAPI_UPSTREAM_AUTH', `产线接口返回 HTTP ${status}（鉴权被拒）`, common);
  if (status === 429) return lineApiFail('LINEAPI_RATE_LIMITED', '产线接口限流（HTTP 429）', common);
  if (status >= 400 && status < 500) return lineApiFail('LINEAPI_UPSTREAM_4XX', `产线接口返回 HTTP ${status}${detail}`, common);
  return lineApiFail('LINEAPI_UPSTREAM_5XX', `产线接口返回 HTTP ${status}${detail}`, common);
}

async function readCapped(body, maxBytes) {
  if (!body) throw lineApiFail('LINEAPI_UPSTREAM_UNREACHABLE', '响应没有正文');
  const reader = body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      try { await reader.cancel(); } catch { /* already gone */ }
      throw lineApiFail('LINEAPI_TOO_LARGE', `响应超过上限 ${maxBytes} 字节`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

async function readSnippet(res) {
  try {
    const bytes = await readCapped(res.body, ERROR_SNIPPET_BYTES + 1);
    return bytes.subarray(0, ERROR_SNIPPET_BYTES).toString('utf8').replace(/\s+/g, ' ').trim().slice(0, 300);
  } catch {
    return '';
  }
}

// An upstream error page may repeat the request (URL with `?token=…`, an
// echoed Authorization header): the snippet that travels in `details` is
// masked with the very values this exchange sent.
async function errorSnippet(res, secrets) {
  return maskSecrets(await readSnippet(res), secrets);
}

function stripCredentials(headers, secretHeaders) {
  for (const name of Object.keys(headers)) {
    const lower = name.toLowerCase();
    if (lower === 'authorization' || lower === 'cookie' || secretHeaders.has(lower)) delete headers[name];
  }
}

/**
 * @param {{ url: string, method: string, headers: Record<string,string>, body?: string,
 *   secretHeaders?: Set<string> }} first
 * @param {{ authorize: (url: string) => Promise<any>, timeoutMs: number, maxBytes: number,
 *   fetchImpl?: Function, lookup?: Function, tlsInsecureSkipVerify?: boolean,
 *   sameHostOnly?: boolean }} opts
 * @returns {Promise<{ status: number, headers: Headers, url: string, bytes: Buffer, hops: number }>}
 */
export async function httpExchange(first, opts) {
  const {
    authorize, timeoutMs, maxBytes, fetchImpl, lookup = dnsLookup,
    tlsInsecureSkipVerify = false, sameHostOnly = false,
    secretValues = first.secrets || [],
  } = opts;
  const secretHeaders = first.secretHeaders || new Set();
  const originalHost = new URL(first.url).host;
  let current = { url: first.url, method: first.method, headers: { ...first.headers }, body: first.body };
  let hops = 0;

  for (;;) {
    // Policy first: nothing is sent before the target (and its addresses) pass.
    const granted = await authorize(current.url);
    if (sameHostOnly && new URL(current.url).host !== originalHost) {
      throw lineApiFail('LINEAPI_REDIRECT_BLOCKED', '产线接口重定向到其他主机，已拒绝');
    }
    let agent = null;
    let doFetch;
    if (fetchImpl) {
      doFetch = fetchImpl;
    } else if (proxiedEgress()) {
      const envNoProxy = process.env.no_proxy ?? process.env.NO_PROXY ?? '';
      agent = new EnvHttpProxyAgent({
        noProxy: [envNoProxy, 'localhost', '127.0.0.1', '::1', '[::1]'].filter(Boolean).join(','),
        ...(tlsInsecureSkipVerify ? { connect: { rejectUnauthorized: false } } : {}),
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
      });
      doFetch = (url, init) => undiciFetch(url, { ...init, dispatcher: agent });
    } else {
      const addresses = Array.isArray(granted?.addresses) && granted.addresses.length ? granted.addresses : null;
      agent = new Agent({
        connect: {
          lookup: addresses ? pinnedLookup(addresses, granted.host) : lookup,
          ...(tlsInsecureSkipVerify ? { rejectUnauthorized: false } : {}),
        },
        headersTimeout: timeoutMs,
        bodyTimeout: timeoutMs,
      });
      doFetch = (url, init) => undiciFetch(url, { ...init, dispatcher: agent });
    }

    let res;
    try {
      res = await doFetch(current.url, {
        method: current.method,
        headers: current.headers,
        ...(current.body !== undefined ? { body: current.body } : {}),
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw err?.code?.startsWith?.('LINEAPI_') ? err : transportError(err);
    }

    const location = res.headers.get('location');
    if (REDIRECT_STATUSES.has(res.status) && location) {
      try { await res.body?.cancel(); } catch { /* already gone */ }
      if (hops >= MAX_REDIRECTS) throw lineApiFail('LINEAPI_REDIRECT_BLOCKED', `重定向超过 ${MAX_REDIRECTS} 跳`);
      let next;
      try { next = new URL(location, current.url); } catch {
        throw lineApiFail('LINEAPI_REDIRECT_BLOCKED', '重定向地址无效');
      }
      if (next.origin !== new URL(current.url).origin) stripCredentials(current.headers, secretHeaders);
      // 307/308 keep the method and body; 301/302/303 turn a POST into a GET.
      if (res.status !== 307 && res.status !== 308 && current.method !== 'GET') {
        current.method = 'GET';
        current.body = undefined;
        delete current.headers['Content-Type'];
      }
      current.url = next.toString();
      hops += 1;
      if (agent) await agent.close().catch(() => {});
      continue;
    }

    if (res.status < 200 || res.status >= 300) {
      const snippet = await errorSnippet(res, secretValues);
      const error = upstreamStatusError(res.status, snippet);
      // Kept off `details` (which is model-facing): the console test bench
      // reads the status line and the headers of the refused response.
      error.exchange = { status: res.status, headers: res.headers, url: current.url, hops, failed: true };
      if (agent) await agent.close().catch(() => {});
      throw error;
    }
    const bytes = await readCapped(res.body, maxBytes);
    if (agent) await agent.close().catch(() => {});
    return { status: res.status, headers: res.headers, url: current.url, bytes, hops };
  }
}

export { MAX_REDIRECTS };
