// Line-API contract + request construction (pure functions, no I/O, no DB).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  validateContract, validateToolSpec, legacyContract, contractFingerprint, describeTool, envRefs,
} from '../src/services/line-api/contract.mjs';
import {
  buildRequest, buildLegacyRequest, renderInstant, parseInstant, coerceValue, redactRequest,
} from '../src/services/line-api/request.mjs';
import { LINE_API_ERROR_CATALOG, lineApiFail, failureEnvelope } from '../src/services/line-api/errors.mjs';

const NOW = Date.parse('2026-12-20T02:00:00.000Z');

const trend = {
  request: {
    method: 'POST',
    url: 'http://10.20.30.40:8080/api/v1/trend/query',
    auth: { type: 'bearer', token_ref: 'env:LINE_API_TOKEN' },
    body: { encoding: 'json' },
  },
  params: [
    { name: 'beginTime', in: 'body', type: 'datetime', required: true, template: '{{start}}', format: 'YYYY-MM-DD HH:mm:ss' },
    { name: 'endTime', in: 'body', type: 'datetime', required: true, template: '{{end}}', format: 'YYYY-MM-DD HH:mm:ss' },
    { name: 'tagGroup', in: 'body', type: 'string', default: 'MDO' },
  ],
  time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 24 },
  response: { kind: 'csv_file', encoding: 'auto', time_column: 'time' },
  dataset: { default_intent: 'online-diagnosis', sample_interval_s: 30, min_rows: 120 },
};

test('a full contract normalizes: defaults filled, window params templated, timezone applied', () => {
  const contract = validateContract(trend, { managed: 'ui', defaultTimezone: 'Asia/Shanghai' });
  assert.equal(contract.version, 'line-api-contract/1.0');
  assert.equal(contract.managed, 'ui');
  assert.equal(contract.request.body.encoding, 'json');
  assert.equal(contract.dataset.timezone, 'Asia/Shanghai');
  assert.equal(contract.dataset.profile, 'window');
  assert.equal(contract.response.mode, 'dataset');
  assert.equal(contract.response.kind, 'csv_file');
  assert.equal(contract.timeRange.startParam, 'beginTime');
  assert.equal(contract.timeRange.defaultHours, 24);
  // A required window parameter becomes optional: range / default_hours supply it.
  assert.equal(contract.params.find((p) => p.name === 'beginTime').required, false);
  assert.equal(contract.params.find((p) => p.name === 'tagGroup').default, 'MDO');
});

test('contract validation refuses what would leak credentials or escape the contract', () => {
  const check = (patch, path) => {
    const input = structuredClone(trend);
    Object.assign(input, patch);
    assert.throws(() => validateContract(input), (err) => err.code === 'LINEAPI_CONTRACT_INVALID' && err.status === 400
      && (path === undefined || JSON.stringify(err.details).includes(path) || err.message.includes(path)));
  };
  check({ request: { ...trend.request, auth: { type: 'bearer', token_ref: 'env:AWS_SECRET_KEY' } } }, 'LINE_API');
  check({ request: { ...trend.request, headers: { 'X-Auth': '${HOME}' } } }, 'X-Auth');
  check({ request: { ...trend.request, headers: { Authorization: 'Bearer abc' } } }, 'Authorization');
  check({ request: { ...trend.request, headers: { Host: 'evil' } } }, 'Host');
  check({ request: { ...trend.request, url: 'ftp://10.0.0.1/x' } }, 'request.url');
  check({ request: { ...trend.request, url: 'http://user:pass@10.0.0.1/x' } }, 'request.url');
  check({ request: { ...trend.request, tls_insecure_skip_verify: true } }, 'tls_insecure_skip_verify');
  check({ params: [{ name: 'a', in: 'body' }], request: { ...trend.request, method: 'GET' } }, 'params.a');
  check({ params: [{ name: 'a', in: 'path' }], request: { ...trend.request, url: 'http://10.0.0.1/q' } }, 'params.a');
  check({ params: [{ name: 'a', type: 'enum' }], request: { ...trend.request, url: 'http://10.0.0.1/q' } }, 'params.a');
  check({ request: { ...trend.request, url: 'http://10.0.0.1/{batch}/x' } }, '{batch}');
  check({ response: { mode: 'file', kind: 'csv_file' } }, 'response.kind');
  check({ response: { mode: 'dataset', kind: 'raw' } }, 'response.kind');
  check({ response: { allowed_content_types: ['text/csv'] } }, 'allowed_content_types');
  check({ response: { kind: 'file_url' } }, 'response.url_path');
  check({ dataset: { timezone: 'Mars/Olympus' } }, 'dataset.timezone');
  check({ time_range: { start_param: 'beginTime', end_param: 'nope' } }, 'time_range.end_param');
  check({ time_range: { start_param: 'beginTime', end_param: 'tagGroup' } }, 'params.tagGroup');
  check({ params: [{ name: 'Host', in: 'header', type: 'string' }] }, 'params.Host');
  check({ whatever: 1 }, 'whatever');
  // An env: prefix that IS allowlisted passes.
  const ok = validateContract(trend, { secretEnvPrefixes: ['LINE_API_', 'PLANT_'] });
  assert.deepEqual(envRefs(ok), ['LINE_API_TOKEN']);
});

test('file mode forces raw and keeps a content-type allowlist; an allowlisted env prefix is configurable', () => {
  const file = validateContract({
    request: { method: 'GET', url: 'https://plant.example/export' },
    response: { mode: 'file', kind: 'auto', allowed_content_types: ['application/zip'] },
  });
  assert.equal(file.response.mode, 'file');
  assert.equal(file.response.kind, 'raw');
  assert.deepEqual(file.response.allowedContentTypes, ['application/zip']);
  const other = validateContract({
    request: { method: 'GET', url: 'https://plant.example/export', auth: { type: 'bearer', token_ref: 'env:PLANT_TOKEN' } },
  }, { secretEnvPrefixes: ['PLANT_'] });
  assert.deepEqual(envRefs(other), ['PLANT_TOKEN']);
});

test('tool spec validation returns identity + contract; tab delimiter is accepted in both spellings', () => {
  const { tool, contract } = validateToolSpec({
    tool_id: 'lekai_mdo', name: '乐凯 MDO', description: '趋势',
    request: { method: 'GET', url: 'https://plant.example/t' },
    response: { delimiter: '\t' },
  });
  assert.deepEqual(tool, { tool_id: 'lekai_mdo', name: '乐凯 MDO', description: '趋势', enabled: true });
  assert.equal(contract.response.delimiter, '\\t');
  assert.throws(() => validateToolSpec({ tool_id: 'Bad Id', name: 'x', description: 'y' }), (e) => e.code === 'LINEAPI_CONTRACT_INVALID');
  assert.throws(() => validateToolSpec({ tool_id: 'ok_id', name: 'x', description: 'y' }), (e) => e.code === 'LINEAPI_CONTRACT_INVALID' && e.details.issues.length > 0);
});

test('legacy sources synthesize a contract that mirrors the old YAML fields', () => {
  const contract = legacyContract({
    url: 'https://gist.example/win.csv', method: 'POST', max_bytes: 4096, timeout_ms: 5000,
    sample_interval_s: 60, min_rows: 2, default_intent: 'quick-screen', timezone: 'Asia/Shanghai',
    headers: { Authorization: 'Bearer expanded-by-loader' },
  }, 'acc_line_a');
  assert.equal(contract.legacy, true);
  assert.equal(contract.managed, 'legacy');
  assert.equal(contract.request.method, 'POST');
  assert.equal(contract.request.body.encoding, 'json');
  assert.equal(contract.request.headers.Authorization, 'Bearer expanded-by-loader');
  assert.equal(contract.response.maxBytes, 4096);
  assert.equal(contract.response.timeoutMs, 5000);
  assert.equal(contract.dataset.minRows, 2);
  assert.equal(contract.dataset.timezone, 'Asia/Shanghai');
  assert.equal(contract.timeRange, null);
  const defaults = legacyContract({ url: 'https://x.example/a.csv' }, 'x');
  assert.equal(defaults.request.method, 'GET');
  assert.equal(defaults.response.maxBytes, 20 * 1024 * 1024);
  assert.equal(defaults.dataset.timezone, 'UTC');
});

test('contract fingerprint ignores key order and changes on edit; describeTool is model-facing', () => {
  const a = validateContract(trend);
  const b = validateContract(Object.fromEntries(Object.entries(trend).reverse()));
  assert.equal(contractFingerprint(a), contractFingerprint(b));
  const changed = validateContract({ ...trend, dataset: { ...trend.dataset, min_rows: 200 } });
  assert.notEqual(contractFingerprint(a), contractFingerprint(changed));
  const described = describeTool({ tool_id: 'lekai_mdo', name: 'MDO 趋势', description: '纵拉段趋势', contract: a });
  assert.equal(described.source_id, 'lekai_mdo');
  assert.equal(described.returns, 'CSV 时间序列窗口');
  assert.deepEqual(described.params.map((p) => p.name), ['beginTime', 'endTime', 'tagGroup']);
  assert.equal(described.time_range.start_param, 'beginTime');
});

// ── request construction ───────────────────────────────────────────────────

const contract = () => validateContract(trend);

test('POST JSON: time templates render in the declared timezone and format; defaults fill in', () => {
  const out = buildRequest(contract(), { now: NOW, env: { LINE_API_TOKEN: 's3cret' } });
  assert.equal(out.method, 'POST');
  assert.equal(out.url, 'http://10.20.30.40:8080/api/v1/trend/query');
  assert.deepEqual(JSON.parse(out.body), { beginTime: '2026-12-19 10:00:00', endTime: '2026-12-20 10:00:00', tagGroup: 'MDO' });
  assert.equal(out.headers.Authorization, 'Bearer s3cret');
  assert.equal(out.headers['Content-Type'], 'application/json');
  assert.deepEqual(out.window, { start: NOW - 24 * 3_600_000, end: NOW, hours: 24 });
});

test('explicit start/end params win over range; range { hours } anchors on now; wall-clock strings use the contract timezone', () => {
  const out = buildRequest(contract(), {
    now: NOW, env: { LINE_API_TOKEN: 't' }, range: { hours: 2 },
  });
  assert.deepEqual(JSON.parse(out.body), { beginTime: '2026-12-20 08:00:00', endTime: '2026-12-20 10:00:00', tagGroup: 'MDO' });
  const explicit = buildRequest(contract(), {
    now: NOW, env: { LINE_API_TOKEN: 't' },
    params: { beginTime: '2026-12-18 08:00:00', endTime: '2026-12-18 09:30:00' },
  });
  assert.deepEqual(JSON.parse(explicit.body), { beginTime: '2026-12-18 08:00:00', endTime: '2026-12-18 09:30:00', tagGroup: 'MDO' });
  assert.equal(explicit.window.hours, 1.5);
  const ranged = buildRequest(contract(), {
    now: NOW, env: { LINE_API_TOKEN: 't' }, range: { start: '2026-12-19 08:00:00', end: '2026-12-19 12:00:00' },
  });
  assert.equal(JSON.parse(ranged.body).beginTime, '2026-12-19 08:00:00');
  assert.equal(JSON.parse(ranged.body).endTime, '2026-12-19 12:00:00');
});

test('parameter validation is typed, bounded and names the allowed set', () => {
  const base = contract();
  assert.throws(() => buildRequest(base, { params: { nope: 1 } }), (e) => e.code === 'LINEAPI_PARAM_UNKNOWN' && e.hint.includes('beginTime'));
  assert.throws(() => buildRequest(base, { params: { tagGroup: 'x'.repeat(600) } }), (e) => e.code === 'LINEAPI_PARAM_INVALID' && e.details.param === 'tagGroup');
  assert.throws(() => buildRequest(base, { params: { tagGroup: {} } }), (e) => e.code === 'LINEAPI_PARAM_INVALID');
  assert.throws(() => buildRequest(base, { params: { beginTime: 'not a date' } }), (e) => e.code === 'LINEAPI_PARAM_INVALID');
  assert.throws(() => buildRequest(base, { range: { hours: 0 } }), (e) => e.code === 'LINEAPI_RANGE_INVALID');
  assert.throws(() => buildRequest(base, { range: { hours: 1000 } }), (e) => e.code === 'LINEAPI_RANGE_INVALID');
  assert.throws(() => buildRequest(base, { range: { start: '2026-12-20 10:00:00', end: '2026-12-19 10:00:00' } }), (e) => e.code === 'LINEAPI_RANGE_INVALID');
  const required = validateContract({
    request: { method: 'POST', url: 'https://plant.example/q', body: { encoding: 'json' } },
    params: [{ name: 'batch', in: 'body', type: 'string', required: true }],
  });
  assert.throws(() => buildRequest(required, {}), (e) => e.code === 'LINEAPI_PARAM_REQUIRED' && e.details.param === 'batch' && e.hint.includes('batch'));
  assert.throws(() => buildRequest(required, { range: { hours: 1 } }), (e) => e.code === 'LINEAPI_RANGE_INVALID');
  const typed = validateContract({
    request: { method: 'POST', url: 'https://plant.example/q', body: { encoding: 'json' } },
    params: [
      { name: 'limit', in: 'body', type: 'number', default: 100 },
      { name: 'strict', in: 'body', type: 'boolean' },
      { name: 'line', in: 'body', type: 'enum', options: ['A', 'B'], default: 'A' },
    ],
  });
  const body = JSON.parse(buildRequest(typed, { params: { limit: '50', strict: 'true' } }).body);
  assert.deepEqual(body, { limit: 50, strict: true, line: 'A' });
  assert.throws(() => buildRequest(typed, { params: { line: 'C' } }), (e) => e.code === 'LINEAPI_PARAM_INVALID' && e.hint.includes('A / B'));
});

test('GET merges static query, path placeholders are encoded, header params and fixed env headers are set', () => {
  const get = validateContract({
    request: {
      method: 'GET',
      url: 'https://plant.example/v1/{plant}/export?format=csv',
      headers: { 'X-Tenant': 'lekai', 'X-Trace': 'env:LINE_API_TRACE' },
    },
    params: [
      { name: 'plant', in: 'path', type: 'string', required: true },
      { name: 'line', in: 'query', type: 'string' },
      { name: 'X-Request-Id', in: 'header', type: 'string' },
    ],
  });
  const out = buildRequest(get, { params: { plant: '乐凯 一线', line: 'BOPET', 'X-Request-Id': 'r-1' }, env: { LINE_API_TRACE: 't0k' } });
  const url = new URL(out.url);
  assert.equal(url.pathname, '/v1/%E4%B9%90%E5%87%AF%20%E4%B8%80%E7%BA%BF/export');
  assert.equal(url.searchParams.get('format'), 'csv');
  assert.equal(url.searchParams.get('line'), 'BOPET');
  assert.equal(out.headers['X-Tenant'], 'lekai');
  assert.equal(out.headers['X-Trace'], 't0k');
  assert.equal(out.headers['X-Request-Id'], 'r-1');
  assert.equal(out.body, undefined);
  // Redaction: the env-resolved header is masked, the constant one is not.
  assert.equal(out.redacted.headers['X-Trace'], '***');
  assert.equal(out.redacted.headers['X-Tenant'], 'lekai');
});

test('form encoding URL-encodes Chinese; api_key in query is masked in the redacted URL', () => {
  const form = validateContract({
    request: {
      method: 'POST', url: 'https://plant.example/q', body: { encoding: 'form' },
      auth: { type: 'api_key', token_ref: 'env:LINE_API_KEY', name: 'appkey', in: 'query' },
    },
    params: [{ name: 'name', in: 'body', type: 'string', default: '膜面' }],
  });
  const out = buildRequest(form, { env: { LINE_API_KEY: 'k3y' } });
  assert.equal(out.headers['Content-Type'], 'application/x-www-form-urlencoded');
  assert.equal(out.body, 'name=%E8%86%9C%E9%9D%A2');
  assert.equal(new URL(out.url).searchParams.get('appkey'), 'k3y');
  assert.equal(out.redacted.url.includes('k3y'), false);
  assert.ok(out.redacted.url.includes('appkey=***'));
});

test('auth variants and unresolved references', () => {
  const make = (auth) => validateContract({
    request: { method: 'GET', url: 'https://plant.example/x', auth },
  });
  const basic = buildRequest(make({ type: 'basic', username_ref: 'env:LINE_API_U', password_ref: 'env:LINE_API_P' }),
    { env: { LINE_API_U: 'u', LINE_API_P: 'p' } });
  assert.equal(basic.headers.Authorization, `Basic ${Buffer.from('u:p').toString('base64')}`);
  const header = buildRequest(make({ type: 'header', name: 'X-Api-Token', token_ref: 'env:LINE_API_T' }), { env: { LINE_API_T: 'tok' } });
  assert.equal(header.headers['X-Api-Token'], 'tok');
  assert.throws(() => buildRequest(make({ type: 'bearer', token_ref: 'env:LINE_API_T' }), { env: {} }),
    (e) => e.code === 'LINEAPI_AUTH_UNRESOLVED' && e.status === 500 && e.message.includes('LINE_API_T'));
  assert.throws(() => buildRequest(make({ type: 'bearer', token_ref: 'env:LINE_API_T' }), { env: { LINE_API_T: '' } }),
    (e) => e.code === 'LINEAPI_AUTH_UNRESOLVED');
});

test('time rendering: instant parsing, formats and templates', () => {
  assert.equal(parseInstant('2026-12-20T02:00:00Z', 'UTC'), NOW);
  assert.equal(parseInstant('2026-12-20 10:00:00', 'Asia/Shanghai'), NOW);
  assert.equal(parseInstant('2026/12/20 10:00:00', 'Asia/Shanghai'), NOW);
  assert.equal(parseInstant(NOW / 1000, 'UTC'), NOW);
  assert.equal(parseInstant(NOW, 'UTC'), NOW);
  assert.equal(parseInstant('not-a-date', 'UTC'), null);
  assert.equal(renderInstant(NOW, 'unix_s', 'Asia/Shanghai'), String(NOW / 1000));
  assert.equal(renderInstant(NOW, 'iso', 'Asia/Shanghai'), '2026-12-20T02:00:00.000Z');
  assert.equal(renderInstant(NOW, 'iso_local', 'Asia/Shanghai'), '2026-12-20T10:00:00');
  assert.equal(renderInstant(NOW, 'YYYYMMDDHHmmss', 'Asia/Shanghai'), '20261220100000');
  assert.equal(renderInstant(NOW, 'YYYY/MM/dd HH:mm', 'UTC'), '2026/12/20 02:00');
  const relative = validateContract({
    request: { method: 'GET', url: 'https://plant.example/x' },
    params: [
      { name: 'from', in: 'query', type: 'datetime', template: '{{now-24h}}', format: 'YYYY-MM-DD HH:mm:ss' },
      { name: 'to', in: 'query', type: 'datetime', template: '{{now}}' },
    ],
  });
  const out = buildRequest(relative, { now: NOW, env: {} });
  const url = new URL(out.url);
  assert.equal(url.searchParams.get('from'), '2026-12-19 10:00:00');
  assert.equal(url.searchParams.get('to'), '2026-12-20T02:00:00.000Z');
  // A caller value overrides the template.
  const overridden = buildRequest(relative, { now: NOW, env: {}, params: { to: '2026-12-19 12:00:00' } });
  assert.equal(new URL(overridden.url).searchParams.get('to'), '2026-12-19T04:00:00.000Z');
});

test('coerceValue and redaction helpers', () => {
  const p = { name: 'x', type: 'number' };
  assert.equal(coerceValue(p, '12.5'), 12.5);
  assert.throws(() => coerceValue(p, 'abc'), (e) => e.code === 'LINEAPI_PARAM_INVALID');
  const red = redactRequest({ url: 'https://h/x?token=abc&b=1', method: 'GET', headers: { Authorization: 'Bearer x', 'X-Api-Key': 'k', Accept: '*/*' } });
  assert.equal(red.headers.Authorization, '***');
  assert.equal(red.headers['X-Api-Key'], '***');
  assert.equal(red.headers.Accept, '*/*');
  assert.equal(red.url.includes('abc'), false);
});

test('legacy request keeps the historical shape (query / flat JSON / legacy Accept)', () => {
  const legacy = legacyContract({ url: 'https://h.example/export', method: 'GET', headers: { Authorization: 'Bearer t' } }, 's');
  const get = buildLegacyRequest(legacy, { from: '2026-12-01', lines: 2 });
  assert.equal(get.url, 'https://h.example/export?from=2026-12-01&lines=2');
  assert.equal(get.headers.Accept, 'text/csv, text/plain;q=0.9, application/octet-stream;q=0.5');
  assert.equal(get.headers.Authorization, 'Bearer t');
  assert.equal(get.redacted.headers.Authorization, '***');
  const post = buildLegacyRequest(legacyContract({ url: 'https://h.example/q', method: 'POST' }, 's'), { batch: 7 });
  assert.equal(post.body, JSON.stringify({ batch: 7 }));
  assert.equal(post.headers['Content-Type'], 'application/json');
});

test('error catalog is complete and envelopes are flat', () => {
  for (const [code, entry] of Object.entries(LINE_API_ERROR_CATALOG)) {
    assert.ok(code.startsWith('LINEAPI_'));
    assert.ok(Number.isInteger(entry.status) && entry.status >= 400 && entry.status < 600, code);
    assert.equal(typeof entry.retryable, 'boolean', code);
    assert.ok(entry.hint.length > 0, code);
  }
  const err = lineApiFail('LINEAPI_PARAM_REQUIRED', '缺少必填参数: x', { param: 'x' });
  assert.equal(err.hint, '补充 x，或提供 range');
  const envelope = failureEnvelope(err);
  assert.deepEqual(Object.keys(envelope).sort(), ['code', 'details', 'hint', 'message', 'ok', 'retryable']);
  assert.equal(envelope.ok, false);
  assert.equal(failureEnvelope(new Error('boom')).code, 'LINEAPI_CONTENT_INVALID');
});
