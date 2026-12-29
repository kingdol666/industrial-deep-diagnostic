// Contract-tool pulls through the real engine against a loopback fake plant API
// (allowed through an injected allowlist — production code never allows
// loopback on its own). Isolated temp database + temp data dir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TEST_DATA_DIR = `.tmp-line-api-${process.pid}`;
const dbDir = mkdtempSync(join(tmpdir(), 'idd-line-api-'));
process.env.DATABASE_PATH = join(dbDir, 'test.sqlite');
process.env.DATA_DIR = TEST_DATA_DIR;

const { config, PROJECT_ROOT } = await import('../../../config/loader.mjs');
config.data.dir = TEST_DATA_DIR;
mkdirSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true });
const { db } = await import('../src/db/database.mjs');
const { pullDataSource, listDataSources, getWatermark } = await import('../src/services/data-source.service.mjs');
const { sweepLineApiCache, cacheUsage } = await import('../src/services/line-api/landing.mjs');

const LINE = '7d5a0003-0000-4000-8000-000000000003';
const OTHER_LINE = '7d5a0004-0000-4000-8000-000000000004';
const member = { id: 910001, username: 'line-api-member', role: 'user' };
const outsider = { id: 910002, username: 'line-api-outsider', role: 'user' };
db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?, 'line-api-member', 'x', 'user')").run(member.id);
db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?, 'line-api-outsider', 'x', 'user')").run(outsider.id);
for (const lineId of [LINE, OTHER_LINE]) {
  db.prepare('INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?, ?, ?)').run(lineId, `line-${lineId.slice(0, 8)}`, member.id);
}
db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?, ?, 'manage')").run(LINE, member.id);
db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?, ?, 'manage')").run(OTHER_LINE, outsider.id);

const previousIntegrations = config.integrations;
test.after(() => {
  config.integrations = previousIntegrations;
  rmSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true, force: true });
  try { db.close(); } catch { /* already closed */ }
  rmSync(dbDir, { recursive: true, force: true });
});

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function jsonBody(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  return raw ? JSON.parse(raw) : null;
}

const NOW = Date.parse('2026-12-20T02:00:00.000Z');
const DAY = 86_400_000;
const ALLOW = { allowHosts: ['127.0.0.1'] };
const ENV = { LINE_API_TOKEN: 's3cret' };

function csvRows({ start = NOW - 10 * 60_000, rows = 12, stepMs = 60_000, header = 'time,temp_C,pressure_bar' } = {}) {
  const lines = [header];
  for (let i = 0; i < rows; i += 1) lines.push(`${new Date(start + i * stepMs).toISOString()},${(180 + i / 10).toFixed(1)},${(4.2 - i / 100).toFixed(2)}`);
  return `${lines.join('\n')}\n`;
}

/** POST + JSON + bearer trend tool with a templated time window. */
function trendTool(url, overrides = {}) {
  return {
    name: 'MDO 趋势',
    description: '纵拉段工艺趋势',
    line_id: LINE,
    request: {
      method: 'POST',
      url: `${url}/api/trend`,
      auth: { type: 'bearer', token_ref: 'env:LINE_API_TOKEN' },
      body: { encoding: 'json' },
    },
    params: [
      { name: 'beginTime', in: 'body', type: 'datetime', template: '{{start}}', format: 'YYYY-MM-DD HH:mm:ss' },
      { name: 'endTime', in: 'body', type: 'datetime', template: '{{end}}', format: 'YYYY-MM-DD HH:mm:ss' },
    ],
    time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 1 },
    response: { kind: 'auto', encoding: 'auto', time_column: 'time' },
    dataset: { default_intent: 'quick-screen', sample_interval_s: 60, min_rows: 2, timezone: 'Asia/Shanghai' },
    ...overrides,
  };
}

/** GET tool without a time window (params/time_range overridable). */
function getTool(url, path, overrides = {}) {
  return trendTool(url, { request: { method: 'GET', url: `${url}${path}` }, params: [], time_range: null, ...overrides });
}

function useSources(t, sources) {
  config.integrations = { data_sources: sources };
  t.after(() => { config.integrations = previousIntegrations; });
}

const pull = (args) => pullDataSource({ user: member, policy: ALLOW, env: ENV, now: NOW, ...args });

test('direct CSV: POST JSON + bearer → normalized dataset in the cache with sidecars, raw evidence and an audit row', async (t) => {
  let seen = null;
  const api = await listen(async (req, res) => {
    seen = { url: req.url, method: req.method, auth: req.headers.authorization, body: await jsonBody(req) };
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="trend.csv"' });
    res.end(csvRows({ start: NOW - 12 * 60_000 }));
  });
  t.after(() => api.close());
  useSources(t, { mdo_trend: trendTool(api.url) });

  const out = await pull({ sourceId: 'mdo_trend', purpose: 'api' });
  assert.equal(out.ok, true);
  assert.equal(out.kind, 'csv_file');
  assert.equal(out.encoding, 'utf-8');
  assert.equal(out.rows, 12);
  assert.equal(out.columns, 3);
  assert.equal(out.in_run, false);
  assert.equal(out.landing, 'cache');
  assert.match(out.data_path, new RegExp(`^${TEST_DATA_DIR}/ingest-mdo_trend-u${member.id}/mdo_trend-\\d+T\\d+_\\d+T\\d+\\.csv$`));
  assert.ok(existsSync(join(PROJECT_ROOT, out.data_path)));
  assert.equal(out.sha256, createHash('sha256').update(readFileSync(join(PROJECT_ROOT, out.data_path))).digest('hex'));
  assert.ok(existsSync(join(PROJECT_ROOT, out.context_path)), 'report_context sidecar');
  const manifest = JSON.parse(readFileSync(join(PROJECT_ROOT, out.manifest_path), 'utf8'));
  assert.equal(manifest.tool_id, 'mdo_trend');
  assert.equal(manifest.kind, 'csv_file');
  assert.equal(manifest.call_id, out.call_id);
  assert.ok(existsSync(join(PROJECT_ROOT, out.raw_path)), 'raw evidence kept');
  assert.match(out.next, /stage_to_run/);
  // The request honoured the contract: default 1h window rendered in Asia/Shanghai.
  assert.equal(seen.method, 'POST');
  assert.equal(seen.auth, 'Bearer s3cret');
  assert.deepEqual(seen.body, { beginTime: '2026-12-20 09:00:00', endTime: '2026-12-20 10:00:00' });
  const audit = db.prepare('SELECT purpose, ok, code, run_id, params_json, line_id FROM line_api_calls WHERE call_id = ?').get(out.call_id);
  assert.equal(audit.ok, 1);
  assert.equal(audit.purpose, 'api');
  assert.equal(audit.line_id, LINE);
  assert.equal(JSON.stringify(audit).includes('s3cret'), false, 'audit never holds the credential');
  assert.equal(JSON.stringify(listDataSources({ user: member })).includes('s3cret'), false);
});

test("in-run fetch lands in the run's 00_input/data and returns the CSV path", async (t) => {
  const api = await listen((req, res) => { res.writeHead(200, { 'Content-Type': 'text/csv' }); res.end(csvRows()); });
  t.after(() => api.close());
  useSources(t, { mdo_trend: trendTool(api.url) });
  const runDir = join(PROJECT_ROOT, TEST_DATA_DIR, 'run-a');
  mkdirSync(join(runDir, '00_input'), { recursive: true });

  const out = await pull({ sourceId: 'mdo_trend', purpose: 'agent', runId: 'run-la-1', target: { kind: 'run', runDir } });
  assert.equal(out.in_run, true);
  assert.equal(out.landing, 'run');
  assert.match(out.data_path, new RegExp(`^${TEST_DATA_DIR}/run-a/00_input/data/mdo_trend-\\d+T\\d+_\\d+T\\d+\\.csv$`));
  assert.equal(out.run_path, `00_input/data/${out.filename}`);
  assert.equal(out.absolute_path, join(runDir, '00_input', 'data', out.filename));
  assert.equal(existsSync(join(PROJECT_ROOT, out.data_path)), true);
  assert.equal(existsSync(join(runDir, '00_input', 'report_context.json')), true, 'context at the location analysis skills read');
  assert.equal(existsSync(join(runDir, '00_input', 'data', `${out.filename.replace(/\.csv$/, '')}.report_context.json`)), true);
  assert.match(out.next, /00_input\/data/);
  assert.equal(readdirSync(join(PROJECT_ROOT, TEST_DATA_DIR)).includes(`ingest-mdo_trend-u${member.id}`), true, 'raw evidence still goes to the central cache');
  const audit = db.prepare('SELECT purpose, run_id FROM line_api_calls WHERE call_id = ?').get(out.call_id);
  assert.equal(audit.run_id, 'run-la-1');
  assert.equal(audit.purpose, 'agent');
});

test('auto-detection: GBK + semicolon + note line + footer → UTF-8 comma CSV with ISO time', async (t) => {
  // "乐凯 FW3 导出" / "时间;温度;压力" / two data rows / "合计;360;8" encoded in GBK.
  const gbk = Buffer.concat([
    Buffer.from([0xc0, 0xd6, 0xbf, 0xc6, 0x20, 0x46, 0x57, 0x33, 0x20, 0xb5, 0xbc, 0xb3, 0xf6, 0x0a]),
    Buffer.from([0xca, 0xb1, 0xbc, 0xe4, 0x3b, 0xce, 0xc2, 0xb6, 0xc8, 0x3b, 0xd1, 0xb9, 0xc1, 0xa6, 0x0a]),
    Buffer.from('2026/12/20 09:50:00;180.1;4.2\n2026/12/20 09:51:00;180.3;4.1\n', 'latin1'),
    Buffer.from([0xba, 0xcf, 0xbc, 0xc6, 0x3b, 0x33, 0x36, 0x30, 0x3b, 0x38, 0x0a]),
  ]);
  const api = await listen((req, res) => { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }); res.end(gbk); });
  t.after(() => api.close());
  useSources(t, {
    gbk_export: getTool(api.url, '/export', {
      response: { header_row: 2, skip_footer_rows: 1, column_map: { '温度': 'temp_C' }, time_column: '时间' },
    }),
  });
  const out = await pull({ sourceId: 'gbk_export' });
  assert.equal(out.kind, 'csv_file');
  assert.equal(out.encoding, 'gb18030');
  assert.equal(out.delimiter, ';');
  assert.equal(out.rows, 2);
  const lines = readFileSync(join(PROJECT_ROOT, out.data_path), 'utf8').trim().split('\n');
  assert.deepEqual(lines, ['时间,temp_C,压力', '2026-12-20T01:50:00.000Z,180.1,4.2', '2026-12-20T01:51:00.000Z,180.3,4.1']);
  const manifest = JSON.parse(readFileSync(join(PROJECT_ROOT, out.manifest_path), 'utf8'));
  assert.equal(manifest.encoding, 'gb18030');
  assert.equal(manifest.delimiter, ';');
});

test('JSON shapes: records envelope, column object and a file_url second request', async (t) => {
  const requests = [];
  let base = '';
  const api = await listen((req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization || null });
    if (req.url === '/records') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: 0, data: [{ time: '2026-12-20T01:50:00Z', temp_C: 180.1 }, { time: '2026-12-20T01:51:00Z', temp_C: 180.2 }] }));
    } else if (req.url === '/columns') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ time: ['2026-12-20T01:50:00Z', '2026-12-20T01:51:00Z'], temp_C: [1, 2] }));
    } else if (req.url === '/envelope') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: true, file: { url: `${base}/download/window.csv` } }));
    } else if (req.url === '/failed') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: false, message: '时间范围过大' }));
    } else {
      res.writeHead(200, { 'Content-Type': 'text/csv' });
      res.end(csvRows());
    }
  });
  base = api.url;
  t.after(() => api.close());
  useSources(t, {
    j_records: getTool(api.url, '/records'),
    j_columns: getTool(api.url, '/columns'),
    j_file: getTool(api.url, '/envelope', {
      request: { method: 'GET', url: `${api.url}/envelope`, auth: { type: 'bearer', token_ref: 'env:LINE_API_TOKEN' } },
      response: { kind: 'auto', url_path: 'file.url' },
    }),
    j_failed: getTool(api.url, '/failed', { response: { success_path: 'success', message_path: 'message' } }),
  });
  const records = await pull({ sourceId: 'j_records' });
  assert.equal(records.kind, 'json_records');
  assert.equal(readFileSync(join(PROJECT_ROOT, records.data_path), 'utf8'), 'time,temp_C\n2026-12-20T01:50:00.000Z,180.1\n2026-12-20T01:51:00.000Z,180.2\n');
  const columns = await pull({ sourceId: 'j_columns' });
  assert.equal(columns.kind, 'json_columns');
  assert.equal(columns.rows, 2);
  const file = await pull({ sourceId: 'j_file' });
  assert.equal(file.kind, 'csv_file');
  const download = requests.find((entry) => entry.url === '/download/window.csv');
  assert.ok(download, 'the file address was fetched');
  assert.equal(download.auth, 'Bearer s3cret', 'same-origin download carries the tool credentials');
  assert.equal(file.rows, 12);
  await assert.rejects(() => pull({ sourceId: 'j_failed' }), (err) => err.code === 'LINEAPI_UPSTREAM_ERROR' && err.message.includes('时间范围过大'));
});

test('file mode lands the original bytes with a manifest; HTML and disallowed types are refused', async (t) => {
  const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const api = await listen((req, res) => {
    if (req.url === '/run.xlsx') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="run.xlsx"' });
      res.end(zip);
    } else if (req.url === '/html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>login</html>');
    } else {
      res.writeHead(200, { 'Content-Type': 'application/x-shockwave-flash' });
      res.end(zip);
    }
  });
  t.after(() => api.close());
  useSources(t, {
    batch_file: getTool(api.url, '/run.xlsx', { response: { mode: 'file', kind: 'auto' } }),
    file_html: getTool(api.url, '/html', { response: { mode: 'file', kind: 'raw' } }),
    file_flash: getTool(api.url, '/x', { response: { mode: 'file', kind: 'raw', allowed_content_types: ['application/zip'] } }),
  });
  const out = await pull({ sourceId: 'batch_file' });
  assert.equal(out.format, 'file');
  assert.equal(out.file_type, 'xlsx');
  assert.equal(out.filename, 'batch_file_run.xlsx');
  assert.deepEqual([...readFileSync(join(PROJECT_ROOT, out.data_path))], [...zip]);
  assert.equal(out.rows, null);
  const manifest = JSON.parse(readFileSync(join(PROJECT_ROOT, out.manifest_path), 'utf8'));
  assert.equal(manifest.mode, 'file');
  assert.equal(manifest.bytes, zip.length);
  await assert.rejects(() => pull({ sourceId: 'file_html' }), (err) => err.code === 'LINEAPI_CONTENT_INVALID' && err.status === 422);
  await assert.rejects(() => pull({ sourceId: 'file_flash' }), (err) => err.code === 'LINEAPI_CONTENT_INVALID');
});

test('redirects are re-validated hop by hop; cross-origin hops drop every credential', async (t) => {
  const seen = [];
  const record = (server) => (req) => seen.push({ server, url: req.url, auth: req.headers.authorization || null, method: req.method });
  const target = await listen((req, res) => {
    record('target')(req);
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(csvRows());
  });
  t.after(() => target.close());
  const front = await listen((req, res) => {
    record('front')(req);
    if (req.url.startsWith('/moved')) {
      res.writeHead(302, { Location: `${target.url}/final.csv` });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(csvRows());
  });
  t.after(() => front.close());
  useSources(t, {
    r_same: trendTool(front.url, { request: { method: 'POST', url: `${front.url}/trend`, auth: { type: 'bearer', token_ref: 'env:LINE_API_TOKEN' }, body: { encoding: 'json' } } }),
    r_cross: trendTool(front.url, { request: { method: 'POST', url: `${front.url}/moved`, auth: { type: 'bearer', token_ref: 'env:LINE_API_TOKEN' }, body: { encoding: 'json' } } }),
  });
  assert.equal((await pull({ sourceId: 'r_same' })).rows, 12);
  assert.equal((await pull({ sourceId: 'r_cross' })).rows, 12);
  assert.deepEqual(seen, [
    { server: 'front', url: '/trend', auth: 'Bearer s3cret', method: 'POST' },
    { server: 'front', url: '/moved', auth: 'Bearer s3cret', method: 'POST' },
    { server: 'target', url: '/final.csv', auth: null, method: 'GET' },
  ]);
});

test('failures carry typed, model-safe codes and are audited', async (t) => {
  const api = await listen((req, res) => {
    if (req.url === '/401') { res.writeHead(401, { 'Content-Type': 'text/plain' }); res.end('denied'); return; }
    if (req.url === '/500') { res.writeHead(500); res.end('boom'); return; }
    if (req.url === '/html') { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><html>login</html>'); return; }
    if (req.url === '/empty') { res.writeHead(200, { 'Content-Type': 'text/csv' }); res.end(''); return; }
    if (req.url === '/header-only') { res.writeHead(200, { 'Content-Type': 'text/csv' }); res.end('time,temp_C\n'); return; }
    if (req.url === '/big') { res.writeHead(200, { 'Content-Type': 'text/csv' }); res.end('x'.repeat(64 * 1024)); return; }
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(csvRows());
  });
  t.after(() => api.close());
  useSources(t, {
    e_401: getTool(api.url, '/401'),
    e_500: getTool(api.url, '/500'),
    e_html: getTool(api.url, '/html'),
    e_body: getTool(api.url, '/empty'),
    e_header: getTool(api.url, '/header-only'),
    e_big: getTool(api.url, '/big', { response: { max_bytes: 4096 } }),
    e_ok: getTool(api.url, '/ok'),
    e_disabled: getTool(api.url, '/ok', { enabled: false }),
    e_missing_env: getTool(api.url, '/ok', { request: { method: 'GET', url: `${api.url}/ok`, auth: { type: 'bearer', token_ref: 'env:LINE_API_MISSING' } } }),
    e_required: getTool(api.url, '/ok', { params: [{ name: 'batch', in: 'query', type: 'string', required: true }] }),
  });
  const expect = async (args, code, status, extra = {}) => {
    await assert.rejects(() => pull(args), (err) => {
      assert.equal(err.code, code);
      assert.equal(err.status, status);
      assert.equal(typeof err.retryable, 'boolean');
      assert.ok(err.hint && err.hint.length > 0);
      for (const [key, value] of Object.entries(extra)) assert.deepEqual(err[key], value, key);
      return true;
    });
  };
  await expect({ sourceId: 'e_401' }, 'LINEAPI_UPSTREAM_AUTH', 502, { retryable: false });
  await expect({ sourceId: 'e_500' }, 'LINEAPI_UPSTREAM_5XX', 502, { retryable: true });
  await expect({ sourceId: 'e_html' }, 'LINEAPI_CONTENT_INVALID', 422);
  await expect({ sourceId: 'e_body' }, 'LINEAPI_CONTENT_INVALID', 422);
  await expect({ sourceId: 'e_header' }, 'LINEAPI_EMPTY', 422);
  await expect({ sourceId: 'e_big' }, 'LINEAPI_TOO_LARGE', 413);
  await expect({ sourceId: 'e_ok', params: { nope: 1 } }, 'LINEAPI_PARAM_UNKNOWN', 400);
  await expect({ sourceId: 'e_missing_env', env: {} }, 'LINEAPI_AUTH_UNRESOLVED', 500);
  await expect({ sourceId: 'e_required' }, 'LINEAPI_PARAM_REQUIRED', 400);
  await expect({ sourceId: 'e_disabled' }, 'LINEAPI_TOOL_DISABLED', 409);
  await expect({ sourceId: 'e_ok', policy: { allowHosts: [] } }, 'LINEAPI_URL_BLOCKED', 400);
  await assert.rejects(() => pull({ sourceId: 'no_such_tool' }), (err) => err.code === 'DATA_SOURCE_UNKNOWN' && err.status === 404);
  const failed = db.prepare("SELECT code, ok, http_status, error_message FROM line_api_calls WHERE tool_id = 'e_401'").all();
  assert.equal(failed.length, 1);
  assert.equal(failed[0].ok, 0);
  assert.equal(failed[0].code, 'LINEAPI_UPSTREAM_AUTH');
  assert.equal(failed[0].http_status, 401);
});

test("per-line isolation: a non-member cannot pull or list another line's tool", async (t) => {
  const api = await listen((req, res) => { res.writeHead(200, { 'Content-Type': 'text/csv' }); res.end(csvRows()); });
  t.after(() => api.close());
  useSources(t, { mdo_trend: trendTool(api.url), other_tool: trendTool(api.url, { line_id: OTHER_LINE }) });
  await assert.rejects(
    () => pullDataSource({ user: outsider, sourceId: 'mdo_trend', policy: ALLOW, env: ENV, now: NOW }),
    (err) => err.code === 'LINE_NOT_FOUND' && err.status === 404,
  );
  assert.deepEqual(listDataSources({ user: outsider }).map((entry) => entry.source_id), ['other_tool']);
  assert.deepEqual(listDataSources({ user: member }).map((entry) => entry.source_id), ['mdo_trend']);
  assert.equal(listDataSources().length, 2, 'without a viewer the merged view lists everything');
});

test('supplementary tables bind the tool label and the exact landed CSV bytes', async (t) => {
  const api = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end('start_time,end_time,code\n2026-06-01 11:10:00,2026-06-01 12:10:00,A\n');
  });
  t.after(() => api.close());
  useSources(t, {
    batch_times: trendTool(api.url, { name: '批次记录', dataset: { profile: 'table', timezone: 'Asia/Shanghai' }, time_range: null, params: [] }),
  });
  const out = await pull({ sourceId: 'batch_times', lineId: LINE });
  const manifest = JSON.parse(readFileSync(join(PROJECT_ROOT, out.manifest_path), 'utf8'));
  assert.equal(manifest.tool_name, '批次记录');
  assert.equal(manifest.rows, 1);
  assert.equal(manifest.sha256, createHash('sha256').update(readFileSync(join(PROJECT_ROOT, out.data_path))).digest('hex'));
});

test('incremental: full default window every tick; the watermark only decides duplicates and empty windows', async (t) => {
  const bodies = [];
  let mode = 'steady';
  const api = await listen(async (req, res) => {
    bodies.push(await jsonBody(req));
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    if (mode === 'empty') { res.end('time,temp_C,pressure_bar\n'); return; }
    // "steady": the window advances one minute per tick; "idle": the plant stopped producing.
    const shift = mode === 'idle' ? 0 : (bodies.length - 1) * 60_000;
    res.end(csvRows({ start: NOW - 12 * 60_000 + shift }));
  });
  t.after(() => api.close());
  useSources(t, {
    w_trend: trendTool(api.url),
    w_table: trendTool(api.url, { dataset: { profile: 'table', timezone: 'Asia/Shanghai' }, time_range: null, params: [] }),
    w_unbound: trendTool(api.url, { line_id: null }),
  });
  t.after(() => { db.prepare('DELETE FROM source_watermarks WHERE source_id = ?').run('w_trend'); });
  const tick = (extra = {}) => pull({ sourceId: 'w_trend', incremental: true, lineId: LINE, purpose: 'schedule', ...extra });

  const first = await tick();
  assert.equal(first.incremental.first_run, true);
  assert.equal(first.incremental.advanced, true);
  const second = await tick();
  assert.equal(second.incremental.duplicate, false);
  assert.equal(second.incremental.new_rows, 1);
  assert.equal(second.incremental.advanced, true);
  // Every tick asked for the same full default window — no `from` cursor in the request.
  assert.deepEqual(bodies[0], bodies[1]);
  assert.equal(Object.hasOwn(bodies[1], 'from'), false);

  mode = 'idle';
  const idle = await tick();
  assert.equal(idle.incremental.duplicate, true);
  assert.equal(idle.incremental.empty, false);
  assert.equal(idle.incremental.new_rows, 0);
  assert.equal(idle.incremental.last_ts, second.incremental.last_ts);

  mode = 'empty';
  const empty = await tick();
  assert.equal(empty.ok, true);
  assert.equal(empty.empty, true);
  assert.equal(empty.data_path, null);
  assert.equal(empty.incremental.duplicate, true);
  assert.equal(empty.incremental.empty, true);
  assert.deepEqual(empty.incremental.window, empty.incremental.requested_window);
  assert.equal(getWatermark('w_trend', LINE).last_ts, second.incremental.last_ts, 'an empty window never moves the watermark');

  await assert.rejects(() => pull({ sourceId: 'w_table', incremental: true, lineId: LINE }), (err) => err.code === 'LINEAPI_INCREMENTAL_UNSUPPORTED');
  await assert.rejects(() => pull({ sourceId: 'w_unbound', incremental: true, lineId: null }), (err) => err.code === 'LINEAPI_LINE_REQUIRED');

  // Without a watermark, zero rows is a failure — a misconfigured tool surfaces at once.
  db.prepare('DELETE FROM source_watermarks WHERE source_id = ?').run('w_trend');
  await assert.rejects(() => tick(), (err) => err.code === 'LINEAPI_EMPTY' && err.status === 422);
});

test('test call lands nothing and returns a preview; range { hours } is honoured', async (t) => {
  let lastBody = null;
  const api = await listen(async (req, res) => {
    lastBody = await jsonBody(req);
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(csvRows());
  });
  t.after(() => api.close());
  useSources(t, { mdo_trend: trendTool(api.url) });
  const folder = join(PROJECT_ROOT, TEST_DATA_DIR, `ingest-mdo_trend-u${member.id}`);
  const count = () => (existsSync(folder) ? readdirSync(folder).length : 0);
  const before = count();
  const out = await pull({ sourceId: 'mdo_trend', purpose: 'test', land: false, range: { hours: 0.5 } });
  assert.equal(out.test, true);
  assert.equal(out.data_path, null);
  assert.equal(out.preview.columns.length, 3);
  assert.equal(out.preview.rows.length, 5);
  assert.equal(lastBody.beginTime, '2026-12-20 09:30:00');
  assert.equal(count(), before);
});

test('cache usage and sweep: age-based removal, live-run protection, raw bounded by count', async (t) => {
  let n = 0;
  const api = await listen((req, res) => {
    n += 1;
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(csvRows({ start: NOW - 12 * 60_000 + (n - 1) * 60_000 }));
  });
  t.after(() => api.close());
  useSources(t, { mdo_trend: trendTool(api.url) });
  const landed = [await pull({ sourceId: 'mdo_trend' }), await pull({ sourceId: 'mdo_trend' }), await pull({ sourceId: 'mdo_trend' })];
  assert.equal(new Set(landed.map((entry) => entry.data_path)).size, 3, 'three distinct windows');
  // Landed pulls expose the same short schema preview as /test (first 5 rows).
  assert.equal(landed[0].preview.columns.length, 3);
  assert.equal(landed[0].preview.rows.length, 5);
  // Age the files on disk (the sweep works on mtime, not on the logical pull time).
  const age = (entry, at) => {
    for (const path of [entry.data_path, entry.context_path, entry.manifest_path]) utimesSync(join(PROJECT_ROOT, path), at / 1000, at / 1000);
  };
  age(landed[0], NOW - 10 * DAY);
  age(landed[1], NOW - 2 * DAY);

  const dataDir = join(PROJECT_ROOT, TEST_DATA_DIR);
  const scope = { dataDir, sourceIds: new Set(['mdo_trend']), now: NOW };
  const usage = cacheUsage({ ...scope, retentionDays: 7 });
  assert.equal(usage.items.length, 1);
  assert.equal(usage.items[0].files, 9, 'three datasets × (csv + context + manifest)');
  // Raw originals accumulate across the earlier tests of this file too (one per landed pull).
  assert.equal(usage.items[0].raw_files, 5);
  assert.equal(usage.items[0].stale_files, 3, 'the 10-day-old dataset is stale');

  const dry = sweepLineApiCache({ ...scope, retentionDays: 7, rawRetention: 10, livePaths: [], dryRun: true });
  assert.equal(dry.removed_files, 3);
  assert.equal(existsSync(join(PROJECT_ROOT, landed[0].data_path)), true, 'dry run touches nothing');

  // A live run referencing the old dataset protects it.
  const protectedRun = sweepLineApiCache({ ...scope, retentionDays: 7, rawRetention: 10, livePaths: [landed[0].data_path] });
  assert.equal(protectedRun.kept_live, 1);
  assert.equal(protectedRun.removed_files, 0);
  assert.equal(existsSync(join(PROJECT_ROOT, landed[0].data_path)), true);

  const swept = sweepLineApiCache({ ...scope, retentionDays: 7, rawRetention: 2, livePaths: [] });
  assert.equal(swept.removed_files, 3);
  assert.equal(swept.removed_bytes, usage.items[0].stale_bytes);
  assert.equal(existsSync(join(PROJECT_ROOT, landed[0].data_path)), false);
  assert.equal(existsSync(join(PROJECT_ROOT, landed[1].data_path)), true);
  assert.equal(existsSync(join(PROJECT_ROOT, landed[2].data_path)), true);
  assert.equal(swept.raw_removed, 3, 'raw keeps only the newest N originals');
  const again = sweepLineApiCache({ ...scope, retentionDays: 7, rawRetention: 2, livePaths: [] });
  assert.equal(again.removed_files, 0);
});

test('pre-pull bundle: one dataset per sub-folder; the sweep treats each bundle as its own unit', async (t) => {
  const api = await listen((req, res) => { res.writeHead(200, { 'Content-Type': 'text/csv' }); res.end(csvRows()); });
  t.after(() => api.close());
  useSources(t, { mdo_trend: trendTool(api.url) });
  const prepull = () => pull({ sourceId: 'mdo_trend', purpose: 'prepull', target: { kind: 'bundle' }, filename: 'input.csv' });

  const first = await prepull();
  const second = await prepull();
  for (const out of [first, second]) {
    assert.equal(out.ok, true);
    assert.equal(out.landing, 'bundle');
    assert.equal(out.in_run, false);
    assert.equal(out.folder, `ingest-mdo_trend-u${member.id}/${out.call_id}`);
    assert.equal(out.data_path, `${TEST_DATA_DIR}/${out.folder}/input.csv`);
    // Exactly one dataset in the folder: a run started on it sees only this CSV.
    assert.deepEqual(
      readdirSync(join(PROJECT_ROOT, TEST_DATA_DIR, out.folder)).sort(),
      ['input.csv', 'input.manifest.json', 'input.report_context.json'],
    );
    assert.equal(JSON.parse(readFileSync(join(PROJECT_ROOT, out.manifest_path), 'utf8')).call_id, out.call_id);
  }
  assert.notEqual(first.call_id, second.call_id);

  // Sweep: the two datasets share a file name but live in different bundles.
  const dataDir = join(PROJECT_ROOT, TEST_DATA_DIR);
  const old = NOW - 10 * DAY;
  for (const name of readdirSync(join(dataDir, first.folder))) {
    utimesSync(join(dataDir, first.folder, name), old / 1000, old / 1000);
  }
  const scope = { dataDir, sourceIds: new Set(['mdo_trend']), now: NOW };
  assert.equal(cacheUsage({ ...scope, retentionDays: 7 }).items[0].stale_files, 3);
  const swept = sweepLineApiCache({ ...scope, retentionDays: 7, rawRetention: 10, livePaths: [] });
  assert.equal(swept.removed_files, 3);
  assert.equal(existsSync(join(dataDir, first.folder)), false, 'an emptied bundle folder is dropped');
  assert.deepEqual(
    readdirSync(join(dataDir, second.folder)).sort(),
    ['input.csv', 'input.manifest.json', 'input.report_context.json'],
    'the newer bundle is untouched',
  );
});
