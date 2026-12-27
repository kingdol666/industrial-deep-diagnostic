// Console test bench — the Postman-like "what will be sent / what came back"
// behind the API-tool editor. Pure helpers over the SAME request builder,
// outbound policy and response adapter the real pull runs: the bench never
// decides anything on its own, so a passing test is a passing pull.
//
//   draftTool()   an unsaved editor spec → the tool object the engine runs
//   preflight()   everything about a call except the call itself
//   curlOf()      a reproducible cURL with env placeholders (never a value)
//   testDebug()   what a test call observed, attached only when nothing lands
import { validateToolSpec, describeAuthState } from './contract.mjs';
import { buildRequest, redactRequest } from './request.mjs';
import { authorizeTarget } from './policy.mjs';
import { decodeBytes, looksBinary } from './response.mjs';
import { errorEntry } from './errors.mjs';
import { maskSecrets, snippetOf } from './redact.mjs';

/** Identity a draft gets until the person names it. */
export const DRAFT_TOOL_ID = 'draft';
const SNIPPET_CHARS = 4000;
/** Response headers worth showing; everything else (Set-Cookie above all) is dropped. */
const SHOWN_RESPONSE_HEADERS = ['content-type', 'content-length', 'content-disposition', 'content-language', 'date', 'last-modified',
  'etag', 'cache-control', 'expires', 'retry-after', 'server', 'x-request-id', 'x-ratelimit-remaining', 'x-ratelimit-limit'];

/**
 * A not-yet-saved editor spec → the tool object the engine runs. The identity
 * fields a draft may still lack get placeholders; everything that shapes the
 * request must already be valid, and the error is the catalog's.
 */
export function draftTool(spec, lineId, settings = {}) {
  const input = spec && typeof spec === 'object' && !Array.isArray(spec) ? { ...spec } : {};
  const named = typeof input.tool_id === 'string' && input.tool_id.trim();
  const toolId = named ? input.tool_id.trim().toLowerCase() : DRAFT_TOOL_ID;
  input.tool_id = toolId;
  input.name = typeof input.name === 'string' && input.name.trim() ? input.name.trim() : toolId;
  input.description = typeof input.description === 'string' && input.description.trim() ? input.description.trim() : toolId;
  input.enabled = true;
  const { tool, contract } = validateToolSpec(input, { ...settings, agentParamDescriptions: settings.agentParamDescriptions !== false });
  return {
    tool_id: tool.tool_id, line_id: lineId, name: tool.name, description: tool.description,
    enabled: true, managed: 'ui', contract, fingerprint: null, draft: true,
  };
}

/** A typed (or untyped) failure → the flat issue the bench renders. Never carries a value. */
export function issueOf(err) {
  const entry = errorEntry(err?.code);
  return {
    code: err?.code || 'LINEAPI_CONTRACT_INVALID',
    message: String(err?.message || err || '工具定义不合法'),
    path: err?.details?.path || null,
    param: err?.details?.param || null,
    // LINEAPI_PARAM_REQUIRED names every missing parameter (and where each goes).
    missing: Array.isArray(err?.details?.missing) ? err.details.missing : null,
    in: err?.details?.in && typeof err.details.in === 'object' ? err.details.in : null,
    expected: err?.details?.expected || null,
    hint: err?.hint || entry?.hint || null,
    retryable: Boolean(err?.retryable ?? entry?.retryable),
    upstream_status: err?.details?.upstream_status ?? null,
    // The transport already masked the credential values this exchange sent.
    upstream_body: err?.details?.upstream_body ? String(err.details.upstream_body) : null,
    issues: Array.isArray(err?.details?.issues) ? err.details.issues : null,
  };
}

const shellQuote = (text) => `'${String(text).split("'").join("'\\''")}'`;
const envPlaceholder = (ref) => `$\{${String(ref).slice(4)}\}`;

/**
 * Reproducible cURL for the exact request. Masked credentials come back as
 * shell environment placeholders (`${LINE_API_TOKEN}`), so the command can be
 * copied into a terminal that has the variable — never the value itself.
 */
export function curlOf(contract, request) {
  const auth = contract.request.auth || { type: 'none' };
  const headers = { ...(request.redacted?.headers || {}) };
  let url = request.redacted?.url || '';
  let userPart = null;
  if (auth.type === 'bearer') {
    headers.Authorization = `Bearer ${envPlaceholder(auth.token_ref)}`;
  } else if (auth.type === 'api_key') {
    if (auth.in === 'query') url = url.replace(`${auth.name}=***`, `${auth.name}=${envPlaceholder(auth.token_ref)}`);
    else headers[auth.name] = envPlaceholder(auth.token_ref);
  } else if (auth.type === 'basic') {
    delete headers.Authorization;
    userPart = `${envPlaceholder(auth.username_ref)}:${envPlaceholder(auth.password_ref)}`;
  } else if (auth.type === 'header') {
    headers[auth.name] = envPlaceholder(auth.token_ref);
  }
  for (const [name, value] of Object.entries(contract.request.headers || {})) {
    if (typeof value === 'string' && value.startsWith('env:')) headers[name] = envPlaceholder(value);
  }
  const parts = [`curl -X ${request.method || contract.request.method}`];
  if (userPart) parts.push(`-u ${shellQuote(userPart)}`);
  for (const [name, value] of Object.entries(headers)) parts.push(`-H ${shellQuote(`${name}: ${value}`)}`);
  if (request.redacted?.body !== undefined) parts.push(`--data-raw ${shellQuote(request.redacted.body)}`);
  parts.push('--max-time', String(Math.max(1, Math.ceil((contract.response.timeoutMs || 30000) / 1000))));
  parts.push(shellQuote(url));
  return parts.join(' \\\n  ');
}

const hostOf = (url) => {
  try { return new URL(url).hostname; } catch { return null; }
};

/**
 * Everything about a call except the call itself. No HTTP is sent; the only
 * I/O is the policy's DNS resolution of the target host.
 *
 * @param {{ tool: object, params?: object, range?: object, now?: number, env?: object,
 *   allowHosts?: string[], lookup?: Function }} input
 * @returns {Promise<{ ok: boolean, issues: object[], request: object|null, request_placeholder: boolean,
 *   params: object[], window: object|null, auth_env: object[], policy: object|null, curl: string|null }>}
 */
export async function preflight({ tool, params, range, now = Date.now(), env = process.env, allowHosts = [], lookup = null }) {
  const contract = tool.contract;
  const out = {
    ok: false, issues: [], request: null, request_placeholder: false, params: [], window: null,
    auth_env: [], policy: null, curl: null,
  };
  out.auth_env = describeAuthState(contract, env);
  let request = null;
  try {
    request = buildRequest(contract, { params, range, now, env });
  } catch (err) {
    out.issues.push(issueOf(err));
    // An unresolved credential still deserves a URL and a policy verdict, so
    // the person sees everything that is wrong at once. The placeholder value
    // is masked like a real one; the issue above stays in the list.
    if (err?.code === 'LINEAPI_AUTH_UNRESOLVED') {
      const filled = Object.fromEntries(out.auth_env.filter((entry) => !entry.set).map((entry) => [entry.ref.slice(4), '__unset__']));
      try {
        request = buildRequest(contract, { params, range, now, env: { ...env, ...filled } });
        out.request_placeholder = true;
      } catch (second) {
        out.issues.push(issueOf(second));
        request = null;
      }
    }
  }
  if (request) {
    out.request = presentRequest(request.redacted, contract.request.auth);
    out.params = request.resolutions;
    out.window = request.window
      ? { start: new Date(request.window.start).toISOString(), end: new Date(request.window.end).toISOString(), hours: Number(request.window.hours.toFixed(4)) }
      : null;
    try {
      const granted = await authorizeTarget(request.url, { allowHosts, ...(lookup ? { lookup } : {}) });
      out.policy = { allowed: true, host: granted.host, addresses: granted.addresses.map((entry) => entry.address) };
    } catch (err) {
      out.issues.push(issueOf(err));
      out.policy = { allowed: false, host: hostOf(request.url), addresses: [] };
    }
    out.curl = curlOf(contract, request);
  }
  out.ok = out.issues.length === 0;
  return out;
}

/**
 * The request as the person at the bench reads it. The audit-safe copy masks a
 * credential header whole (`***`); the scheme is worth seeing, so it is put
 * back around the mask — still never the value. Pre-flight and the test call
 * show the same shape.
 */
function presentRequest(redacted, auth) {
  const out = { ...redacted };
  out.headers = { ...(redacted.headers || {}) };
  const type = auth?.type || 'none';
  if (type === 'bearer' && 'Authorization' in out.headers) out.headers.Authorization = 'Bearer ***';
  if (type === 'basic' && 'Authorization' in out.headers) out.headers.Authorization = 'Basic ***';
  return out;
}

/**
 * What a test call observed. Attached to the envelope ONLY when nothing is
 * landed (`land: false`): secrets are masked, the body is a bounded snippet.
 * `status` stands in for the exchange when the call died before one existed;
 * `exchange.failed` marks an exchange the transport refused on an error status
 * (then `errorBody` is the masked snippet the transport already read).
 *
 * @param {{ tool: object, callId: string, request: object|null, exchange?: object|null,
 *   material?: object|null, startedAt: number, status?: number|null, errorBody?: string|null }} input
 */
export function testDebug({ tool, callId, request, exchange = null, material = null, startedAt = Date.now(), status = null, errorBody = null }) {
  const secrets = request?.secrets || [];
  const safeUrl = (url) => redactRequest({ url, method: request?.method || 'GET', headers: {} }, { secretParams: request?.secretParams }).url;
  const httpStatus = exchange ? exchange.status : status;
  let http = null;
  let response = null;
  if (httpStatus !== null && httpStatus !== undefined) {
    const headers = {};
    for (const name of SHOWN_RESPONSE_HEADERS) {
      const value = exchange?.headers?.get?.(name);
      if (value) headers[name] = maskSecrets(value, secrets);
    }
    http = {
      status: httpStatus,
      latency_ms: Math.max(0, Date.now() - startedAt),
      content_type: exchange?.headers?.get?.('content-type') || null,
      final_url: exchange ? safeUrl(exchange.url) : (request ? request.redacted.url : null),
      hops: exchange?.hops ?? 0,
      headers,
    };
  }
  if (exchange?.failed) {
    // The plant answered with an error status: only the short body the transport read exists.
    response = { bytes: null, binary: false, kind: null, encoding: null, delimiter: null, error: true, snippet: snippetOf(errorBody || '', secrets, 2000) };
  } else if (exchange) {
    const bytes = exchange.bytes || Buffer.alloc(0);
    const binary = bytes.length > 0 && looksBinary(bytes);
    // Only the head of a large body is decoded: the snippet is for reading, not for re-analysis.
    const head = binary ? '' : decodeBytes(bytes, material?.encoding && material.encoding !== 'auto' ? material.encoding : 'auto').text.slice(0, 64 * 1024);
    response = {
      bytes: bytes.length,
      binary,
      kind: material?.kind ?? null,
      encoding: material?.encoding ?? null,
      delimiter: material?.delimiter ?? null,
      snippet: snippetOf(head, secrets, SNIPPET_CHARS),
    };
  }
  return {
    tool_id: tool.tool_id,
    call_id: callId,
    request: request ? presentRequest(request.redacted, tool.contract.request.auth) : null,
    params: request?.resolutions || [],
    window: request?.window
      ? { start: new Date(request.window.start).toISOString(), end: new Date(request.window.end).toISOString(), hours: Number(request.window.hours.toFixed(4)) }
      : null,
    auth_env: describeAuthState(tool.contract),
    http,
    response,
    curl: request ? curlOf(tool.contract, request) : null,
  };
}
