// Calling standard — how a custom line API tells the Agent what to pass.
//   fixed  set on the tool (default / time template / fixed header) — never passed
//   auto   filled by the engine from the time window (`range`)
//   agent  supplied by the Agent; `required` says whether it must
// Covers the contract rules (label / unit / example, save-time description
// rule), `callingStandard` / `describeTool` output, the Agent-facing
// `list_sources` card, and a request matrix over every parameter location
// (query / body-json / body-form / path / header) and every scalar type.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';

const dbDir = mkdtempSync(join(tmpdir(), 'idd-calling-standard-'));
process.env.DATABASE_PATH = join(dbDir, 'test.sqlite');
process.env.RAG_AUTOSTART = '0';

const contractLib = await import('../src/services/line-api/contract.mjs');
const { buildRequest } = await import('../src/services/line-api/request.mjs');
const { lineApiFail } = await import('../src/services/line-api/errors.mjs');
const { maskSecrets } = await import('../src/services/line-api/redact.mjs');

// Credentials the definitions reference (values never appear in any assertion).
process.env.LINE_API_TOKEN = 'std-secret-token-value';
process.env.LINE_API_CLIENT = 'idd-console';

after(() => {
  try { rmSync(dbDir, { recursive: true, force: true }); } catch { /* already gone */ }
});

const NOW = Date.UTC(2026, 4, 12, 16, 0, 0); // 2026-05-13 00:00 Beijing
const LINE = '7d5c0007-0000-4000-8000-000000000007';
const api = { url: 'http://127.0.0.1:1', spec: null, seen: [] };

/** A tool that exercises every parameter location and type at once. */
const fullSpec = () => ({
  tool_id: 'std_full',
  name: '全参数标准工具',
  description: '覆盖 query / body-json / body-form / path / header × 五种类型的工具',
  params: [
    // auto — the window (filled from `range`)
    { name: 'begin_time', in: 'body', type: 'datetime', template: '{{start}}', format: 'YYYY-MM-DD HH:mm:ss' },
    { name: 'end_time', in: 'body', type: 'datetime', template: '{{end}}', format: 'YYYY-MM-DD HH:mm:ss' },
    // fixed — default answers it
    { name: 'plant', in: 'body', type: 'string', default: 'FW3', description: '产线代号' },
    { name: 'page_size', in: 'query', type: 'number', default: 200, unit: '行' },
    { name: 'verbose', in: 'query', type: 'boolean', default: false },
    // agent — required, each with a meaning (the save-time rule) and a sample
    { name: 'batch_no', in: 'body', type: 'string', required: true, label: '批次号', example: 'H2652733', description: '要查询的生产批次编号' },
    { name: 'shift', in: 'body', type: 'enum', required: true, options: ['A', 'B', 'C'], example: 'A', label: '班次', description: '班次：A 早班 / B 中班 / C 夜班' },
    { name: 'thickness', in: 'body', type: 'number', required: true, unit: 'μm', example: 12.5, label: '厚度', description: '产品厚度设定值' },
    { name: 'rework', in: 'query', type: 'boolean', required: true, example: false, description: '是否包含返工批次' },
    { name: 'line', in: 'path', type: 'string', required: true, example: 'fw3', description: '产线代码（出现在 URL 路径里）' },
    { name: 'X-Request-Reason', in: 'header', type: 'string', required: true, example: 'stability-check', description: '请求原因，写入请求头供产线审计' },
    // agent — optional
    { name: 'note', in: 'body', type: 'string', max_length: 50, example: 'R55', description: '备注（可选）' },
  ],
  time_range: { start_param: 'begin_time', end_param: 'end_time', default_hours: 6 },
  request: {
    method: 'POST',
    url: `${api.url}/api/{line}/batches`,
    auth: { type: 'bearer', token_ref: 'env:LINE_API_TOKEN' },
    headers: { 'X-Plant-Code': 'FW3', 'X-Client': 'env:LINE_API_CLIENT' },
    body: { encoding: 'json' },
  },
  response: { kind: 'json_records', encoding: 'utf-8', records_path: 'data' },
  dataset: { profile: 'table', timezone: 'Asia/Shanghai' },
});

const validate = (spec, options) => contractLib.validateToolSpec(spec, { agentParamDescriptions: true, ...options });
const toolOf = (spec) => { const { tool, contract } = validate(spec); return { ...tool, contract, tool_id: spec.tool_id }; };

// ── contract rules ────────────────────────────────────────────────────────

test('a parameter the Agent must supply carries a description — enforced when a definition is saved, not when an old one is loaded', () => {
  const bad = fullSpec();
  bad.params = bad.params.map((p) => (p.name === 'batch_no' ? { ...p, description: '' } : p));
  assert.throws(
    () => validate(bad),
    (err) => err.code === 'LINEAPI_CONTRACT_INVALID' && err.details?.path === 'params.batch_no.description',
    'the save-time rule names the parameter and the field',
  );
  // The same definition still loads from the registry / a deployment file.
  const { tool, contract } = contractLib.validateToolSpec(bad, {});
  assert.equal(tool.tool_id, 'std_full');
  assert.equal(contract.params.find((p) => p.name === 'batch_no').description, '');
  // A fixed parameter (default / template / window) may stay terse.
  const terse = fullSpec();
  terse.params = terse.params.map((p) => (['plant', 'page_size', 'begin_time'].includes(p.name) ? { ...p, description: '' } : p));
  assert.doesNotThrow(() => validate(terse));
  // An optional Agent parameter without a description is allowed.
  const opt = fullSpec();
  opt.params = opt.params.map((p) => (p.name === 'note' ? { ...p, description: '' } : p));
  assert.doesNotThrow(() => validate(opt));
});

test('label / unit / example are validated against the parameter type and options', () => {
  const withParam = (name, patch) => { const s = fullSpec(); s.params = s.params.map((p) => (p.name === name ? { ...p, ...patch } : p)); return s; };
  assert.throws(() => validate(withParam('thickness', { example: 'thick' })), (e) => e.details?.path === 'params.thickness.example');
  assert.throws(() => validate(withParam('rework', { example: 'yes' })), (e) => e.details?.path === 'params.rework.example');
  assert.throws(() => validate(withParam('shift', { example: 'D' })), (e) => e.details?.path === 'params.shift.example');
  assert.throws(() => validate(withParam('note', { example: 'x'.repeat(60) })), (e) => e.details?.path === 'params.note.example');
  assert.throws(() => validate(withParam('rework', { unit: '次' })), (e) => e.details?.path === 'params.rework.unit');
  assert.doesNotThrow(() => validate(withParam('shift', { example: 'C' })));
  // The new fields survive normalization and the round trip to a spec.
  const { contract } = validate(fullSpec());
  const batch = contract.params.find((p) => p.name === 'batch_no');
  assert.deepEqual({ label: batch.label, example: batch.example, unit: batch.unit }, { label: '批次号', example: 'H2652733', unit: undefined });
  const spec = contractLib.contractToSpec(contract);
  assert.equal(spec.params.find((p) => p.name === 'thickness').unit, 'μm');
  assert.equal(spec.params.find((p) => p.name === 'X-Request-Reason').in, 'header');
});

// ── the calling standard ──────────────────────────────────────────────────

test('callingStandard splits every parameter into fixed / auto / agent and builds a ready-to-copy call', () => {
  const std = contractLib.callingStandard(toolOf(fullSpec()));
  const byOrigin = (list) => list.map((p) => p.name).sort();
  assert.deepEqual(byOrigin(std.agent_params), ['X-Request-Reason', 'batch_no', 'line', 'note', 'rework', 'shift', 'thickness'].sort());
  assert.deepEqual(std.required_params.sort(), ['X-Request-Reason', 'batch_no', 'line', 'rework', 'shift', 'thickness'].sort());
  assert.deepEqual(byOrigin(std.fixed.params), ['page_size', 'plant', 'verbose']);
  assert.deepEqual(byOrigin(std.auto), ['begin_time', 'end_time']);
  // Fixed headers: the static ones, the env-referenced one and the auth scheme's.
  assert.deepEqual(std.fixed.headers.sort(), ['Authorization', 'X-Client', 'X-Plant-Code'].sort());
  assert.equal(std.method, 'POST');
  assert.equal(std.body_encoding, 'json');
  // The Agent-facing card carries meaning, unit, options and a sample for an Agent parameter.
  const thickness = std.agent_params.find((p) => p.name === 'thickness');
  assert.deepEqual(thickness, {
    name: 'thickness', in: 'body', type: 'number', label: '厚度', description: '产品厚度设定值', unit: 'μm', required: true, origin: 'agent', example: 12.5,
  });
  // The call example passes only Agent parameters and the window.
  assert.deepEqual(std.call, {
    tool: 'fetch_window', source_id: 'std_full',
    params: { batch_no: 'H2652733', shift: 'A', thickness: 12.5, rework: false, line: 'fw3', 'X-Request-Reason': 'stability-check', note: 'R55' },
    range: { start: '<YYYY-MM-DD HH:mm:ss>', end: '<YYYY-MM-DD HH:mm:ss>' },
  });
  // Nothing fixed or automatic leaks into the example's params.
  for (const name of ['plant', 'page_size', 'verbose', 'begin_time', 'end_time']) assert.equal(name in std.call.params, false, name);
});

test('describeTool marks each parameter with its origin and exposes the same standard for list_sources', () => {
  const described = contractLib.describeTool(toolOf(fullSpec()));
  const originOf = Object.fromEntries(described.params.map((p) => [p.name, p.origin]));
  assert.deepEqual(originOf, {
    begin_time: 'auto', end_time: 'auto',
    plant: 'fixed', page_size: 'fixed', verbose: 'fixed',
    batch_no: 'agent', shift: 'agent', thickness: 'agent', rework: 'agent', line: 'agent', 'X-Request-Reason': 'agent', note: 'agent',
  });
  assert.equal(described.agent_params.length, 7);
  assert.deepEqual(described.required_params.sort(), ['X-Request-Reason', 'batch_no', 'line', 'rework', 'shift', 'thickness'].sort());
  assert.equal(described.call.source_id, 'std_full');
  assert.equal(described.fixed.params.length, 3);
  // label / unit / example reach the Agent through the flat parameter list too.
  const batch = described.params.find((p) => p.name === 'batch_no');
  assert.equal(batch.label, '批次号');
  assert.equal(batch.example, 'H2652733');
});

test('the contract refuses "required + default" — a parameter is either supplied or answered, never both', () => {
  const spec = fullSpec();
  spec.params.push({ name: 'mode', in: 'query', type: 'enum', options: ['fast', 'full'], default: 'fast', description: '分析模式' });
  // With a default the parameter is FIXED: the Agent may omit it (and may still override it).
  const std = contractLib.callingStandard(toolOf(spec));
  assert.equal(std.fixed.params.find((p) => p.name === 'mode').value, 'fast');
  assert.equal(std.agent_params.some((p) => p.name === 'mode'), false);
  const contradictory = fullSpec();
  contradictory.params.push({ name: 'mode', in: 'query', type: 'enum', required: true, options: ['fast', 'full'], default: 'fast', description: '分析模式' });
  assert.throws(() => validate(contradictory), (err) => err.code === 'LINEAPI_CONTRACT_INVALID' && err.details?.path === 'params.mode');
  // A fixed parameter can still be overridden explicitly — it is simply not mandatory.
  const { contract } = validate(spec);
  const request = buildRequest(contract, {
    params: { batch_no: 'H1', shift: 'A', thickness: 1, rework: false, line: 'fw3', 'X-Request-Reason': 'x', mode: 'full' },
    now: NOW, env: process.env,
  });
  assert.equal(request.values.mode, 'full');
  assert.equal(request.resolutions.find((r) => r.name === 'mode').source, 'supplied');
});

test('a GET tool without a body reports encoding none and puts its Agent parameters in the query string', () => {
  const spec = {
    tool_id: 'std_get', name: '查询工具', description: 'GET 查询',
    params: [{ name: 'batch', in: 'query', type: 'string', required: true, example: 'H1', description: '批次号' }],
    time_range: null,
    request: { method: 'GET', url: 'http://127.0.0.1:1/api/batches' },
    response: { kind: 'json_records', records_path: 'data' },
    dataset: { profile: 'table', timezone: 'Asia/Shanghai' },
  };
  const std = contractLib.callingStandard(toolOf(spec));
  assert.equal(std.method, 'GET');
  assert.equal(std.body_encoding, 'none');
  assert.deepEqual(std.call, { tool: 'fetch_window', source_id: 'std_get', params: { batch: 'H1' } });
});

// ── the request matrix: every location and type actually reaches the wire ──

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('request matrix: Agent parameters land in query / JSON body / form body / path / header with their types intact', async (t) => {
  const seen = [];
  const server = await listen((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ ok: 1 }] }));
    });
  });
  t.after(() => server.close());

  const agentParams = { batch_no: 'H2652733', shift: 'B', thickness: 12.5, rework: true, line: 'fw3', 'X-Request-Reason': 'stability-check', note: 'R55' };
  const range = { start: '2026-05-13 00:00:00', end: '2026-05-13 06:00:00' };
  const run = (spec, params = agentParams) => buildRequest(validate(spec).contract, { params, range, now: NOW, env: process.env });

  // POST + JSON
  api.url = server.url;
  const json = run(fullSpec());
  assert.equal(json.url, `${server.url}/api/fw3/batches?page_size=200&verbose=false&rework=true`);
  assert.deepEqual(JSON.parse(json.body), {
    begin_time: '2026-05-13 00:00:00', end_time: '2026-05-13 06:00:00', plant: 'FW3',
    batch_no: 'H2652733', shift: 'B', thickness: 12.5, note: 'R55',
  });
  assert.equal(json.headers['X-Request-Reason'], 'stability-check');
  assert.equal(json.headers['X-Plant-Code'], 'FW3');
  assert.equal(json.headers['X-Client'], 'idd-console');
  assert.equal(json.headers.Authorization, 'Bearer std-secret-token-value');
  // Where every value came from — the test bench shows exactly this.
  const sourceOf = Object.fromEntries(json.resolutions.map((r) => [r.name, r.source]));
  assert.deepEqual(sourceOf, {
    begin_time: 'template', end_time: 'template', plant: 'default', page_size: 'default', verbose: 'default',
    batch_no: 'supplied', shift: 'supplied', thickness: 'supplied', rework: 'supplied', line: 'supplied', 'X-Request-Reason': 'supplied', note: 'supplied',
  });
  // The redacted copy never carries the credential.
  assert.equal(json.redacted.headers.Authorization, '***');
  assert.equal(JSON.stringify(json.redacted).includes('std-secret-token-value'), false);

  // POST + form
  const formSpec = fullSpec();
  formSpec.request.body = { encoding: 'form' };
  const form = run(formSpec);
  const formFields = Object.fromEntries(new URLSearchParams(form.body));
  assert.deepEqual(formFields, {
    begin_time: '2026-05-13 00:00:00', end_time: '2026-05-13 06:00:00', plant: 'FW3',
    batch_no: 'H2652733', shift: 'B', thickness: '12.5', note: 'R55',
  });
  assert.equal(form.headers['Content-Type'], 'application/x-www-form-urlencoded');

  // GET: Agent parameters in query / path / header (a body is refused at validation)
  const getSpec = fullSpec();
  getSpec.request.method = 'GET';
  getSpec.request.body = { encoding: 'none' };
  getSpec.params = getSpec.params.filter((p) => p.in !== 'body');
  getSpec.time_range = null;
  const getReq = buildRequest(validate(getSpec).contract, {
    params: { rework: true, line: 'fw3', 'X-Request-Reason': 'stability-check' }, now: NOW, env: process.env,
  });
  assert.equal(getReq.method, 'GET');
  assert.equal(getReq.url, `${server.url}/api/fw3/batches?page_size=200&verbose=false&rework=true`);
  assert.equal(getReq.body, undefined);
  assert.equal(getReq.headers['X-Request-Reason'], 'stability-check');
  // A GET tool that declares a body parameter is refused at validation, the body parameter named.
  const getWithBody = fullSpec();
  getWithBody.request.method = 'GET';
  getWithBody.request.body = { encoding: 'none' };
  assert.throws(() => validate(getWithBody), (err) => {
    assert.equal(err.code, 'LINEAPI_CONTRACT_INVALID');
    assert.match(err.message, /body/);
    assert.equal(err.details?.path, 'params.begin_time');
    return true;
  });

  // Coercion is typed: a number arrives as a number, a boolean as a boolean.
  assert.equal(typeof json.values.thickness, 'number');
  assert.equal(json.values.rework, true);
});

test('typed refusals tell the Agent exactly which parameter to fix and what is allowed', () => {
  process.env.LINE_API_TOKEN = 'std-secret-token-value';
  const { contract } = validate(fullSpec());
  const agentParams = { batch_no: 'H2652733', shift: 'A', thickness: 1, rework: false, line: 'fw3', 'X-Request-Reason': 'x' };
  const call = (params) => buildRequest(contract, { params, now: NOW, env: process.env });
  // A missing required Agent parameter is named.
  const missing = { ...agentParams }; delete missing.batch_no;
  assert.throws(() => call(missing), (err) => err.code === 'LINEAPI_PARAM_REQUIRED' && err.details?.param === 'batch_no'
    && err.details?.missing?.length === 1 && err.hint === '补充 batch_no，或提供 range');
  // EVERY missing required parameter is named in ONE refusal, with where each one goes: one retry completes the call.
  assert.throws(() => call({ shift: 'A' }), (err) => err.code === 'LINEAPI_PARAM_REQUIRED'
    && JSON.stringify(err.details?.missing) === JSON.stringify(['batch_no', 'thickness', 'rework', 'line', 'X-Request-Reason'])
    && err.details?.in?.batch_no === 'body' && err.details?.in?.rework === 'query' && err.details?.in?.line === 'path'
    && err.details?.in?.['X-Request-Reason'] === 'header'
    && /缺少必填参数: batch_no、thickness、rework、line、X-Request-Reason/.test(err.message));
  // An undeclared parameter is refused with the allowed set (the list is what list_sources shows).
  assert.throws(() => call({ ...agentParams, recipe: 'R9' }), (err) => err.code === 'LINEAPI_PARAM_UNKNOWN' && err.details?.allowed.includes('batch_no'));
  // A FIXED parameter may be overridden explicitly — the Agent is not forced to accept the default.
  const overridden = call({ ...agentParams, plant: 'FW9' });
  assert.equal(overridden.values.plant, 'FW9');
  assert.equal(overridden.resolutions.find((r) => r.name === 'plant').source, 'supplied');
  // A wrong enum names the options.
  assert.throws(() => call({ ...agentParams, shift: 'D' }), (err) => err.code === 'LINEAPI_PARAM_INVALID' && err.details?.expected === 'A / B / C');
  // Passing a window parameter is harmless only through `range`; here it is simply a supplied value.
  const explicit = call({ ...agentParams, begin_time: '2026-05-13 01:00:00', end_time: '2026-05-13 02:00:00' });
  assert.equal(explicit.window.hours, 1);
});

test('maskSecrets covers a value echoed back in plain, URL-encoded and base64 form', () => {
  const secret = 'std-secret-token-value';
  assert.equal(maskSecrets(`token ${secret} ${encodeURIComponent(secret)} ${Buffer.from(secret).toString('base64')}`, [secret]), 'token *** *** ***');
});
