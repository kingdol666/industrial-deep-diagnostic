// Console test bench — the editor's Postman-like panel: pre-flight of a DRAFT
// (unsaved) tool definition, a real request for it, and what each reports.
// Same harness shape as line-api-tool-service: isolated temp database, a
// loopback fake plant API admitted through the configured allowlist, so the
// real request builder / policy / transport / response adapter all run.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TEST_DATA_DIR = `.tmp-line-api-bench-${process.pid}`;
const dbDir = mkdtempSync(join(tmpdir(), 'idd-line-api-bench-'));
process.env.DATABASE_PATH = join(dbDir, 'test.sqlite');
process.env.DATA_DIR = TEST_DATA_DIR;

const { config, PROJECT_ROOT } = await import('../../../config/loader.mjs');
config.data.dir = TEST_DATA_DIR;
mkdirSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true });
const { db } = await import('../src/db/database.mjs');
const service = await import('../src/services/line-api-tool.service.mjs');
const registry = await import('../src/services/line-api-registry.mjs');
const { draftTool, preflight, curlOf } = await import('../src/services/line-api/console.mjs');
const { maskSecrets } = await import('../src/services/line-api/redact.mjs');
const lineApiToolRoutes = (await import('../src/routes/line-api-tool.routes.mjs')).default;

const LINE = '7d5b0005-0000-4000-8000-000000000005';
const OTHER_LINE = '7d5b0006-0000-4000-8000-000000000006';
const NOW = Date.UTC(2026, 4, 12, 16, 0, 0); // 2026-05-13 00:00 Beijing
const SECRET = 'bench-s3cret-value';
const users = {
  manager: { id: 930001, username: 'bench-manager', role: 'user' },
  runner: { id: 930002, username: 'bench-runner', role: 'user' },
  viewer: { id: 930003, username: 'bench-viewer', role: 'user' },
  outsider: { id: 930004, username: 'bench-outsider', role: 'user' },
};
for (const user of Object.values(users)) {
  db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?, ?, 'x', 'user')").run(user.id, user.username);
}
for (const lineId of [LINE, OTHER_LINE]) {
  db.prepare('INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?, ?, ?)').run(lineId, `line-${lineId.slice(0, 8)}`, users.manager.id);
}
const membership = db.prepare('INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?, ?, ?)');
membership.run(LINE, users.manager.id, 'manage');
membership.run(LINE, users.runner.id, 'run');
membership.run(LINE, users.viewer.id, 'read');
const session = (user) => ({ ...user, auth_type: 'session' });

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

let hits = 0;
let mode = 'ok';
const api = await listen((req, res) => {
  hits += 1;
  if (mode === 'fail') {
    res.writeHead(500, { 'Content-Type': 'application/json', 'X-Request-Id': 'req-500' });
    res.end('{"message":"boom"}');
    return;
  }
  if (mode === 'auth') {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end('{"message":"denied"}');
    return;
  }
  if (mode === 'echo-fail') {
    // An error page that repeats the credential it was sent.
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: `bad request for ${req.headers.authorization || req.url}` }));
    return;
  }
  if (mode === 'header-only') {
    // A plant that answers 200 with the CSV header and no row (an empty window).
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
    res.end('time,temp_C,pressure_bar\n');
    return;
  }
  if (mode === 'echo') {
    // A data body that repeats the credential it was sent (a plant echoing the
    // request into a text column of a table dataset).
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 0, data: [
      { batch: 'H2652701', note: req.headers.authorization || '' },
      { batch: 'H2652702', note: `seen ${req.headers.authorization || ''}` },
    ] }));
    return;
  }
  const lines = ['time,temp_C,pressure_bar'];
  for (let i = 0; i < 12; i += 1) lines.push(`${new Date(NOW + i * 60_000).toISOString()},${(180 + i / 10).toFixed(1)},${(4.2 - i / 100).toFixed(2)}`);
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'X-Request-Id': 'req-ok', 'Set-Cookie': 'sid=secret-cookie' });
  res.end(`${lines.join('\n')}\n`);
});
const closedPort = await listen(() => { /* never answers: closed below */ });
const unreachableUrl = closedPort.url;
await closedPort.close();

process.env.LINE_API_TOKEN = SECRET;
process.env.LINE_API_USER = 'bench-user';
process.env.LINE_API_PASS = 'bench-pass-word';
const previousIntegrations = config.integrations;
const savedEnv = { ...process.env };
config.integrations = {
  line_api: { allow_hosts: ['127.0.0.1'], window_retention_days: 7, raw_retention: 10, cache_sweep_interval_hours: 0 },
};

after(async () => {
  config.integrations = previousIntegrations;
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
  await api.close();
  rmSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true, force: true });
  try { db.close(); } catch { /* already closed */ }
  rmSync(dbDir, { recursive: true, force: true });
});

/**
 * The POST + JSON + bearer window tool the editor submits, plus one defaulted
 * and one required parameter. A parameter the Agent must supply carries a
 * description (the save-time rule), plus label / unit / example.
 */
function benchSpec(overrides = {}) {
  return {
    tool_id: 'bench_tool',
    name: 'Bench 工具',
    description: '连接测试',
    params: [
      { name: 'beginTime', in: 'body', type: 'datetime', template: '{{start}}', format: 'YYYY-MM-DD HH:mm:ss' },
      { name: 'endTime', in: 'body', type: 'datetime', template: '{{end}}', format: 'YYYY-MM-DD HH:mm:ss' },
      { name: 'line', in: 'body', type: 'string', default: 'FW3' },
      { name: 'limit', in: 'query', type: 'number', required: true, label: '行数上限', unit: '行', example: 100, description: '最多返回的数据行数（1–1000）' },
      { name: 'only', in: 'query', type: 'boolean', example: true, description: '只返回有判异标记的行' },
    ],
    time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 1 },
    request: {
      method: 'POST',
      url: `${api.url}/api/trend`,
      auth: { type: 'bearer', token_ref: 'env:LINE_API_TOKEN' },
      headers: { 'X-Plant': 'env:LINE_API_TOKEN' },
      body: { encoding: 'json' },
    },
    response: { kind: 'auto', encoding: 'auto', time_column: 'time' },
    dataset: { default_intent: 'quick-screen', sample_interval_s: 60, min_rows: 2, timezone: 'Asia/Shanghai' },
    ...overrides,
  };
}
const RANGE = { start: '2026-05-13 00:00:00', end: '2026-05-13 06:00:00' };
const MANAGER = session(users.manager);

/** A GET table tool (no time window) — used where a request must not need a range. */
function tableSpec({ url, auth = { type: 'none' } } = {}) {
  return {
    tool_id: 'bench_table',
    name: 'Bench 数据表',
    description: '连接测试',
    params: [
      { name: 'line', in: 'query', type: 'string', default: 'FW3' },
      { name: 'limit', in: 'query', type: 'number', required: true, description: '最多返回的数据行数' },
    ],
    time_range: null,
    request: { method: 'GET', url, auth },
    response: { kind: 'auto', encoding: 'auto' },
    dataset: { profile: 'table', timezone: 'Asia/Shanghai' },
  };
}
const dataDirAbs = join(PROJECT_ROOT, TEST_DATA_DIR);
const landedFolders = () => (readdirSync(dataDirAbs).length ? readdirSync(dataDirAbs) : []);
const callsOf = (toolId) => registry.listCalls(toolId, 50).map((call) => ({ purpose: call.purpose, ok: call.ok, code: call.code, status: call.http_status }));

// ── draftTool ───────────────────────────────────────────────────────────────

test('draftTool: an unnamed draft gets placeholder identity; an invalid definition is the catalog error with its issues', () => {
  const tool = draftTool({ request: { url: `${api.url}/x` }, params: [] }, LINE);
  assert.equal(tool.tool_id, 'draft');
  assert.equal(tool.name, 'draft');
  assert.equal(tool.line_id, LINE);
  assert.equal(tool.enabled, true);
  assert.equal(tool.draft, true);
  assert.equal(tool.contract.request.method, 'GET');

  // A draft keeps the identity it was given; nothing is normalised away.
  const named = draftTool({ tool_id: 'My_Tool', name: ' x ', description: 'y', request: { url: `${api.url}/x` } }, LINE);
  assert.equal(named.tool_id, 'my_tool');
  assert.equal(named.name, 'x');
});

test('draftTool: validation failures carry the offending path/issue list, never a crash', () => {
  assert.throws(
    () => draftTool({ request: { url: 'ftp://127.0.0.1/x' } }, LINE),
    (err) => err.code === 'LINEAPI_CONTRACT_INVALID' && err.status === 400 && Boolean(err.details?.path || err.details?.issues),
  );
  assert.throws(
    () => draftTool({ request: { url: `${api.url}/x`, auth: { type: 'bearer', token_ref: 'env:NOT_ALLOWED_PREFIX' } } }, LINE),
    (err) => err.code === 'LINEAPI_CONTRACT_INVALID',
  );
});

// ── preflight ───────────────────────────────────────────────────────────────

test('preflight (draft): the resolved request, every parameter source, credential state, policy verdict and a cURL — without a single request sent', async () => {
  hits = 0;
  const out = await service.preflightLineToolDraft(MANAGER, LINE, { spec: benchSpec(), range: RANGE, params: { limit: 50, only: true } });
  assert.equal(hits, 0, 'pre-flight sends nothing');
  assert.equal(out.draft, true);
  assert.equal(out.tool_id, 'bench_tool');
  assert.equal(out.ok, true, JSON.stringify(out.issues));
  assert.deepEqual(out.issues, []);
  assert.equal(out.request.method, 'POST');
  assert.equal(out.request.url, `${api.url}/api/trend?limit=50&only=true`);
  // Masked, but with the scheme: the person can see what kind of credential goes out.
  assert.equal(out.request.headers.Authorization, 'Bearer ***');
  assert.equal(out.request.headers['X-Plant'], '***');
  assert.equal(out.request.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(out.request.body), { beginTime: '2026-05-13 00:00:00', endTime: '2026-05-13 06:00:00', line: 'FW3' });
  assert.equal(out.window.hours, 6);
  assert.equal(out.window.start, '2026-05-12T16:00:00.000Z');
  assert.deepEqual(out.params.map((p) => [p.name, p.in, p.source, p.value]), [
    ['beginTime', 'body', 'template', '2026-05-13 00:00:00'],
    ['endTime', 'body', 'template', '2026-05-13 06:00:00'],
    ['line', 'body', 'default', 'FW3'],
    ['limit', 'query', 'supplied', 50],
    ['only', 'query', 'supplied', true],
  ]);
  assert.equal(out.params[0].template, '{{start}}');
  assert.deepEqual(out.auth_env, [{ ref: 'env:LINE_API_TOKEN', set: true }]);
  assert.equal(out.policy.allowed, true);
  assert.equal(out.policy.host, '127.0.0.1');
  assert.match(out.curl, /curl -X POST/);
  assert.match(out.curl, /-H 'Authorization: Bearer \$\{LINE_API_TOKEN\}'/);
  assert.match(out.curl, /-H 'X-Plant: \$\{LINE_API_TOKEN\}'/);
  assert.match(out.curl, /--data-raw/);
  assert.equal(JSON.stringify(out).includes(SECRET), false, 'pre-flight never carries the credential value');
});

test('preflight (draft): an optional parameter left empty is reported as empty, not sent', async () => {
  const out = await service.preflightLineToolDraft(MANAGER, LINE, { spec: benchSpec(), range: RANGE, params: { limit: 5 } });
  assert.equal(out.ok, true);
  assert.equal(out.request.url.endsWith('/api/trend?limit=5'), true, out.request.url);
  assert.deepEqual(out.params.find((p) => p.name === 'only'), { name: 'only', in: 'query', type: 'boolean', required: false, source: 'empty', value: null });
});

test('preflight (draft): parameter problems are issues, each with the code, the parameter and the hint', async () => {
  const bad = await service.preflightLineToolDraft(MANAGER, LINE, { spec: benchSpec(), range: RANGE, params: { limit: 'abc' } });
  assert.equal(bad.ok, false);
  assert.equal(bad.issues.length, 1);
  assert.equal(bad.issues[0].code, 'LINEAPI_PARAM_INVALID');
  assert.equal(bad.issues[0].param, 'limit');
  assert.equal(typeof bad.issues[0].hint, 'string');
  assert.equal(bad.request, null, 'nothing is shown as "would be sent" when the request cannot be built');

  const unknown = await service.preflightLineToolDraft(MANAGER, LINE, { spec: benchSpec(), range: RANGE, params: { nope: 1, limit: 5 } });
  assert.equal(unknown.issues[0].code, 'LINEAPI_PARAM_UNKNOWN');

  const missing = await service.preflightLineToolDraft(MANAGER, LINE, { spec: benchSpec(), range: RANGE });
  assert.equal(missing.issues[0].code, 'LINEAPI_PARAM_REQUIRED');
  assert.equal(missing.issues[0].param, 'limit');

  const noRange = await service.preflightLineToolDraft(MANAGER, LINE, { spec: benchSpec(), params: { limit: 5 } });
  assert.equal(noRange.ok, true, 'without a range the default window applies');
  assert.equal(noRange.window.hours, 1);
});

test('preflight (draft): an invalid definition is reported, not thrown', async () => {
  const out = await service.preflightLineToolDraft(MANAGER, LINE, { spec: { tool_id: 'Broken_Id', request: { url: 'ftp://x' } } });
  assert.equal(out.ok, false);
  assert.equal(out.draft, true);
  assert.equal(out.issues[0].code, 'LINEAPI_CONTRACT_INVALID');
  assert.ok(out.issues[0].issues?.length || out.issues[0].path);
});

test('preflight (draft): the outbound policy verdict — a private address outside the allowlist is refused before anything is sent', async () => {
  hits = 0;
  const out = await service.preflightLineToolDraft(MANAGER, LINE, {
    spec: tableSpec({ url: 'http://10.20.30.40/api/trend' }), params: { limit: 5 },
  });
  assert.equal(hits, 0);
  assert.equal(out.ok, false, JSON.stringify(out.issues));
  assert.equal(out.policy.allowed, false);
  assert.equal(out.policy.host, '10.20.30.40');
  assert.equal(out.issues[0].code, 'LINEAPI_URL_BLOCKED');
  // The request itself is still shown: the person sees the URL that was refused.
  assert.equal(out.request.url, 'http://10.20.30.40/api/trend?line=FW3&limit=5');
});

test('preflight (draft): an unset credential is an issue AND the request is still shown with a placeholder', async () => {
  const saved = process.env.LINE_API_TOKEN;
  delete process.env.LINE_API_TOKEN;
  try {
    const out = await service.preflightLineToolDraft(MANAGER, LINE, { spec: benchSpec(), range: RANGE, params: { limit: 5 } });
    assert.equal(out.ok, false);
    assert.equal(out.request_placeholder, true);
    assert.equal(out.issues[0].code, 'LINEAPI_AUTH_UNRESOLVED');
    assert.equal(out.issues[0].path, 'request.auth.token_ref');
    assert.deepEqual(out.auth_env, [{ ref: 'env:LINE_API_TOKEN', set: false }]);
    assert.equal(out.request.headers.Authorization, 'Bearer ***');
    assert.equal(out.policy.allowed, true, 'the host verdict does not depend on the credential');
    assert.match(out.curl, /\$\{LINE_API_TOKEN\}/);
    assert.equal(JSON.stringify(out).includes('__unset__'), false, 'the placeholder value itself is never shown');
  } finally {
    process.env.LINE_API_TOKEN = saved;
  }
});

test('preflight (saved tool) and curl forms: basic auth, api_key in query, env header', async () => {
  service.createLineTool(MANAGER, LINE, benchSpec({ tool_id: 'saved_bench' }));
  const out = await service.preflightLineTool(MANAGER, LINE, 'saved_bench', { range: RANGE, params: { limit: 5 } });
  assert.equal(out.draft, false);
  assert.equal(out.ok, true);
  assert.equal(out.request.url, `${api.url}/api/trend?limit=5`);

  const basic = draftTool(tableSpec({ url: `${api.url}/x`, auth: { type: 'basic', username_ref: 'env:LINE_API_USER', password_ref: 'env:LINE_API_PASS' } }), LINE);
  const basicCurl = curlOf(basic.contract, await build(basic, { limit: 5 }));
  assert.match(basicCurl, /-u '\$\{LINE_API_USER\}:\$\{LINE_API_PASS\}'/);
  assert.equal(basicCurl.includes('bench-pass-word'), false);
  assert.doesNotMatch(basicCurl, /Authorization/);
  // What the bench shows for basic auth: the scheme and the mask, never the base64 pair.
  const basicShown = await service.preflightLineToolDraft(MANAGER, LINE, {
    spec: tableSpec({ url: `${api.url}/x`, auth: { type: 'basic', username_ref: 'env:LINE_API_USER', password_ref: 'env:LINE_API_PASS' } }),
    params: { limit: 5 },
  });
  assert.equal(basicShown.request.headers.Authorization, 'Basic ***');
  assert.equal(JSON.stringify(basicShown).includes(Buffer.from('bench-user:bench-pass-word').toString('base64')), false);

  const apiKey = draftTool(tableSpec({ url: `${api.url}/x`, auth: { type: 'api_key', name: 'apikey', in: 'query', token_ref: 'env:LINE_API_TOKEN' } }), LINE);
  const apiKeyRequest = await build(apiKey, { limit: 5 });
  assert.match(apiKeyRequest.redacted.url, /apikey=\*\*\*/);
  const apiKeyCurl = curlOf(apiKey.contract, apiKeyRequest);
  assert.match(apiKeyCurl, /apikey=\$\{LINE_API_TOKEN\}/);
  assert.equal(apiKeyCurl.includes(SECRET), false);
});

async function build(tool, params = {}) {
  const { buildRequest } = await import('../src/services/line-api/request.mjs');
  return buildRequest(tool.contract, { now: NOW, params });
}

// ── draft test call ─────────────────────────────────────────────────────────

test('draft test call: the real request runs on the unsaved definition, lands nothing, is audited, and reports what it saw', async () => {
  hits = 0;
  mode = 'ok';
  const before = landedFolders();
  const out = await service.testLineToolDraft(MANAGER, LINE, { spec: benchSpec({ tool_id: 'draft_bench' }), range: RANGE, params: { limit: 50 } });
  assert.equal(out.ok, true);
  assert.equal(out.test, true);
  assert.equal(out.rows, 12);
  assert.equal(out.preview.columns.length, 3);
  assert.equal(hits, 1);
  assert.equal(out.data_path, null);
  assert.deepEqual(landedFolders(), before, 'a draft test lands nothing');
  assert.deepEqual(callsOf('draft_bench'), [{ purpose: 'test', ok: 1, code: null, status: 200 }]);
  assert.equal(JSON.stringify(registry.listCalls('draft_bench', 5)).includes(SECRET), false, 'the audit never holds the credential');

  const { debug } = out;
  assert.equal(debug.tool_id, 'draft_bench');
  assert.equal(debug.call_id, out.call_id);
  assert.equal(debug.request.method, 'POST');
  assert.equal(debug.request.url, `${api.url}/api/trend?limit=50`);
  assert.equal(debug.request.headers.Authorization, 'Bearer ***');
  assert.deepEqual(JSON.parse(debug.request.body), { beginTime: '2026-05-13 00:00:00', endTime: '2026-05-13 06:00:00', line: 'FW3' });
  assert.deepEqual(debug.params.map((p) => p.source), ['template', 'template', 'default', 'supplied', 'empty']);
  assert.equal(debug.window.hours, 6);
  assert.deepEqual(debug.auth_env, [{ ref: 'env:LINE_API_TOKEN', set: true }]);
  assert.equal(debug.http.status, 200);
  assert.ok(debug.http.latency_ms >= 0 && debug.http.latency_ms < 10_000);
  assert.match(debug.http.content_type, /text\/csv/);
  assert.equal(debug.http.final_url, `${api.url}/api/trend?limit=50`);
  assert.equal(debug.http.headers['x-request-id'], 'req-ok');
  assert.equal(debug.http.headers['set-cookie'], undefined, 'response cookies are never shown');
  assert.equal(debug.response.bytes > 100, true);
  assert.equal(debug.response.binary, false);
  assert.equal(debug.response.kind, 'csv_file');
  assert.ok(debug.response.snippet.startsWith('time,temp_C,pressure_bar\n'));
  assert.match(debug.curl, /curl -X POST/);
  assert.equal(JSON.stringify(out).includes(SECRET), false, 'the whole envelope never carries the credential value');
  // The tool itself was never created.
  assert.equal(registry.findTool('draft_bench'), null);
});

test('draft test call: a definition with no identity yet still runs (tool id "draft")', async () => {
  const { tool_id, name, description, ...rest } = benchSpec();
  const out = await service.testLineToolDraft(MANAGER, LINE, { spec: rest, range: RANGE, params: { limit: 5 } });
  assert.equal(out.ok, true);
  assert.equal(out.tool_id, 'draft');
  assert.equal(out.debug.tool_id, 'draft');
  assert.deepEqual(callsOf('draft').at(-1), { purpose: 'test', ok: 1, code: null, status: 200 });
});

test('draft test call: an invalid definition or a refused parameter is a typed failure envelope, not a thrown error', async () => {
  const invalid = await service.testLineToolDraft(MANAGER, LINE, { spec: { request: { url: 'ftp://x' } }, range: RANGE });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.code, 'LINEAPI_CONTRACT_INVALID');
  assert.equal(typeof invalid.hint, 'string');

  const param = await service.testLineToolDraft(MANAGER, LINE, { spec: benchSpec(), range: RANGE, params: { limit: 'abc' } });
  assert.equal(param.ok, false);
  assert.equal(param.code, 'LINEAPI_PARAM_INVALID');
  assert.equal(param.details.param, 'limit');
  assert.equal(param.debug.request, null, 'nothing was built, so nothing is claimed as sent');
});

test('draft test call: HTTP error statuses keep the status and the request that was attempted', async () => {
  for (const [m, code, status] of [['fail', 'LINEAPI_UPSTREAM_5XX', 500], ['auth', 'LINEAPI_UPSTREAM_AUTH', 401]]) {
    mode = m;
    const out = await service.testLineToolDraft(MANAGER, LINE, { spec: benchSpec(), range: RANGE, params: { limit: 5 } });
    assert.equal(out.ok, false);
    assert.equal(out.code, code);
    assert.equal(typeof out.retryable, 'boolean');
    assert.equal(typeof out.hint, 'string');
    assert.equal(out.debug.http.status, status);
    assert.equal(out.debug.http.headers['x-request-id'], m === 'fail' ? 'req-500' : undefined);
    assert.equal(out.debug.request.method, 'POST');
    assert.equal(out.debug.request.headers.Authorization, 'Bearer ***');
    // The plant's error answer: the transport only read a short snippet of it.
    assert.equal(out.debug.response.error, true);
    assert.match(out.debug.response.snippet, m === 'fail' ? /boom/ : /denied/);
    assert.match(out.debug.curl, /curl -X POST/);
  }
  mode = 'ok';
  // listCalls is newest-first; the two 4xx/5xx probes above are the two most recent.
  assert.deepEqual(callsOf('bench_tool').slice(0, 2), [
    { purpose: 'test', ok: 0, code: 'LINEAPI_UPSTREAM_AUTH', status: 401 },
    { purpose: 'test', ok: 0, code: 'LINEAPI_UPSTREAM_5XX', status: 500 },
  ]);
});

test('draft test call: an empty window (200 + header only) is LINEAPI_EMPTY, and the bench still shows the header the plant sent', async () => {
  mode = 'header-only';
  try {
    const out = await service.testLineToolDraft(MANAGER, LINE, { spec: benchSpec(), range: RANGE, params: { limit: 5 } });
    assert.equal(out.ok, false);
    assert.equal(out.code, 'LINEAPI_EMPTY');
    assert.equal(out.retryable, false);
    assert.match(out.hint, /range/);
    assert.equal(out.debug.http.status, 200, 'the exchange did complete');
    // The engine rejected the body, but the response exists: it is not reported as "no body".
    assert.equal(out.debug.response.error, undefined);
    assert.equal(out.debug.response.snippet, 'time,temp_C,pressure_bar\n');
  } finally {
    mode = 'ok';
  }
});

test('draft test call: an unreachable endpoint is typed, retryable and still shows the request', async () => {
  const out = await service.testLineToolDraft(MANAGER, LINE, {
    spec: benchSpec({ request: { method: 'POST', url: `${unreachableUrl}/api/trend`, auth: { type: 'none' } } }), range: RANGE, params: { limit: 5 },
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, 'LINEAPI_UPSTREAM_UNREACHABLE');
  assert.equal(out.retryable, true);
  assert.equal(out.debug.http, null, 'no status: the transport never completed an exchange');
  assert.equal(out.debug.request.url, `${unreachableUrl}/api/trend?limit=5`);
  assert.match(out.debug.curl, new RegExp(unreachableUrl));
});

test('a response that echoes the credential is masked everywhere it is shown', async () => {
  const authorization = `Bearer ${SECRET}`;
  assert.equal(maskSecrets(`token ${authorization} and ${encodeURIComponent(SECRET)}`, [SECRET]), 'token Bearer *** and ***');

  const echoSpec = {
    tool_id: 'bench_echo', name: 'Bench 回显', description: '连接测试',
    params: [{ name: 'limit', in: 'query', type: 'number', required: true, description: '最多返回的数据行数' }],
    time_range: null,
    request: { method: 'GET', url: `${api.url}/echo`, auth: { type: 'bearer', token_ref: 'env:LINE_API_TOKEN' } },
    response: { kind: 'json_records', records_path: 'data', encoding: 'auto' },
    dataset: { profile: 'table', timezone: 'Asia/Shanghai' },
  };
  mode = 'echo';
  try {
    const echoed = await service.testLineToolDraft(MANAGER, LINE, { spec: echoSpec, params: { limit: 5 } });
    assert.equal(echoed.ok, true, echoed.message);
    assert.equal(echoed.profile, 'table');
    assert.equal(echoed.rows, 2);
    assert.equal(JSON.stringify(echoed).includes(SECRET), false, 'neither the envelope nor the debug block carries the value');
    assert.match(echoed.debug.response.snippet, /"note":"Bearer \*\*\*"/);
    assert.deepEqual(echoed.preview.rows.map((row) => row[1]), ['Bearer ***', 'seen Bearer ***'], 'the preview is a display surface: masked');
    assert.deepEqual(echoed.preview.columns, ['batch', 'note']);

    mode = 'echo-fail';
    const failed = await service.testLineToolDraft(MANAGER, LINE, { spec: benchSpec(), range: RANGE, params: { limit: 5 } });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, 'LINEAPI_UPSTREAM_4XX');
    assert.equal(JSON.stringify(failed).includes(SECRET), false, 'the upstream error body in details and debug is masked');
    assert.match(String(failed.details.upstream_body), /Bearer \*\*\*/);
    assert.match(failed.debug.response.snippet, /Bearer \*\*\*/);
    assert.equal(JSON.stringify(registry.listCalls('bench_tool', 3)).includes(SECRET), false, 'nor the audit row');
    assert.equal(JSON.stringify(registry.listCalls('bench_echo', 3)).includes(SECRET), false);
  } finally {
    mode = 'ok';
  }
});

test('authorization: the bench needs manage on the line; a run-only member, a viewer and a non-member are refused', async () => {
  const before = hits;
  for (const actor of [session(users.runner), session(users.viewer)]) {
    await assert.rejects(service.preflightLineToolDraft(actor, LINE, { spec: benchSpec(), range: RANGE, params: { limit: 5 } }), (err) => err.status === 403);
    await assert.rejects(service.testLineToolDraft(actor, LINE, { spec: benchSpec(), range: RANGE, params: { limit: 5 } }), (err) => err.status === 403);
    await assert.rejects(service.preflightLineTool(actor, LINE, 'saved_bench', {}), (err) => err.status === 403);
  }
  await assert.rejects(service.testLineToolDraft(session(users.outsider), LINE, { spec: benchSpec() }), (err) => err.status === 404);
  await assert.rejects(service.preflightLineTool(MANAGER, OTHER_LINE, 'saved_bench', {}), (err) => err.status === 404);
  assert.equal(hits, before, 'none of the refused calls reached the plant');
});

test('routes: draft pre-flight and draft test need a human session with manage; one envelope shape', async (t) => {
  const app = express();
  app.use(express.json());
  let actor = {};
  app.use((req, _res, next) => { Object.assign(req, actor); next(); });
  app.use('/api/lines', lineApiToolRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = async (who, method, path, body) => {
    actor = who;
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const base = `/api/lines/${LINE}/api-tools`;
  const as = (user, auth_type) => ({ user, auth_type });
  const spec = benchSpec({ tool_id: 'route_draft' });
  const input = { spec, range: RANGE, params: { limit: 5 } };

  for (const [method, path] of [['POST', `${base}/preflight`], ['POST', `${base}/test`], ['POST', `${base}/saved_bench/preflight`]]) {
    const denied = await call(as(users.manager, 'token'), method, path, input);
    assert.equal(denied.status, 403, `${method} ${path}`);
    assert.equal(denied.body.code, 'HUMAN_SESSION_REQUIRED');
    const viewer = await call(as(users.viewer, 'session'), method, path, input);
    assert.equal(viewer.status, 403);
    assert.equal(viewer.body.code, 'LINE_FORBIDDEN');
  }

  const pre = await call(as(users.manager, 'session'), 'POST', `${base}/preflight`, input);
  assert.equal(pre.status, 200);
  assert.equal(pre.body.success, true);
  assert.equal(pre.body.data.ok, true);
  assert.equal(pre.body.data.draft, true);
  assert.equal(pre.body.data.policy.allowed, true);

  const saved = await call(as(users.manager, 'session'), 'POST', `${base}/saved_bench/preflight`, { range: RANGE, params: { limit: 5 } });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.data.draft, false);
  assert.equal(saved.body.data.tool_id, 'saved_bench');

  const tested = await call(as(users.manager, 'session'), 'POST', `${base}/test`, input);
  assert.equal(tested.status, 200);
  assert.equal(tested.body.success, true);
  assert.equal(tested.body.data.test, true);
  assert.equal(tested.body.data.debug.http.status, 200);
  assert.equal(JSON.stringify(tested.body).includes(SECRET), false);

  // The saved-tool route keeps its envelope and gains the same debug block.
  const probed = await call(as(users.manager, 'session'), 'POST', `${base}/saved_bench/test`, { range: RANGE, params: { limit: 5 } });
  assert.equal(probed.status, 200);
  assert.equal(probed.body.data.debug.tool_id, 'saved_bench');

  const broken = await call(as(users.manager, 'session'), 'POST', `${base}/test`, { spec: { request: { url: 'nope' } } });
  assert.equal(broken.status, 200, 'a bad draft is a failure envelope, not an HTTP error: the person is still typing');
  assert.equal(broken.body.data.ok, false);
  assert.equal(broken.body.data.code, 'LINEAPI_CONTRACT_INVALID');
});
