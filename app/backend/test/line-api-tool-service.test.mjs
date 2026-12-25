// Line-API tool management — service + routes: lifecycle, authorization (line
// roles + human-session writes), line isolation, file-managed read-only,
// in-use protection, watermark reset, test pull, call log and the data cache
// (usage + sweep). Isolated temp database + temp data dir; the loopback fake
// plant API is admitted through the configured allowlist (the real code path).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import express from 'express';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TEST_DATA_DIR = `.tmp-line-api-svc-${process.pid}`;
const dbDir = mkdtempSync(join(tmpdir(), 'idd-line-api-svc-'));
process.env.DATABASE_PATH = join(dbDir, 'test.sqlite');
process.env.DATA_DIR = TEST_DATA_DIR;

const { config, PROJECT_ROOT } = await import('../../../config/loader.mjs');
config.data.dir = TEST_DATA_DIR;
mkdirSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true });
const { db } = await import('../src/db/database.mjs');
const service = await import('../src/services/line-api-tool.service.mjs');
const registry = await import('../src/services/line-api-registry.mjs');
const { dbWatermarkStore } = await import('../src/services/data-source.service.mjs');
const { errorEntry } = await import('../src/services/line-api/errors.mjs');
const lineApiToolRoutes = (await import('../src/routes/line-api-tool.routes.mjs')).default;

const LINE = '7d5a0005-0000-4000-8000-000000000005';
const OTHER_LINE = '7d5a0006-0000-4000-8000-000000000006';
const DAY = 86_400_000;
const NOW = Date.now();
const users = {
  manager: { id: 920001, username: 'la-manager', role: 'user' },
  runner: { id: 920002, username: 'la-runner', role: 'user' },
  viewer: { id: 920003, username: 'la-viewer', role: 'user' },
  otherManager: { id: 920004, username: 'la-other-manager', role: 'user' },
};
for (const user of Object.values(users)) {
  db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?, ?, 'x', 'user')").run(user.id, user.username);
}
for (const lineId of [LINE, OTHER_LINE]) {
  db.prepare('INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?, ?, ?)').run(lineId, `line-${lineId.slice(0, 8)}`, users.manager.id);
}
const membership = db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?, ?, ?)");
membership.run(LINE, users.manager.id, 'manage');
membership.run(LINE, users.runner.id, 'run');
membership.run(LINE, users.viewer.id, 'read');
membership.run(OTHER_LINE, users.otherManager.id, 'manage');
const session = (user) => ({ ...user, auth_type: 'session' });
const token = (user) => ({ ...user, auth_type: 'token' });

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

let mode = 'ok';
const api = await listen((req, res) => {
  if (mode === 'fail') {
    res.writeHead(500, { 'Content-Type': 'application/json' });
    res.end('{"message":"boom"}');
    return;
  }
  const lines = ['time,temp_C,pressure_bar'];
  for (let i = 0; i < 12; i += 1) lines.push(`${new Date(NOW - 12 * 60_000 + i * 60_000).toISOString()},${(180 + i / 10).toFixed(1)},${(4.2 - i / 100).toFixed(2)}`);
  res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
  res.end(`${lines.join('\n')}\n`);
});

process.env.LINE_API_TOKEN = 'svc-s3cret';
const previousIntegrations = config.integrations;
const previousToken = process.env.LINE_API_TOKEN;

/** POST + JSON + bearer window tool, the shape the console editor submits. */
function trendSpec(overrides = {}) {
  return {
    tool_id: 'mdo_trend',
    name: 'MDO 趋势',
    description: '纵拉段工艺趋势',
    params: [
      { name: 'beginTime', in: 'body', type: 'datetime', template: '{{start}}', format: 'YYYY-MM-DD HH:mm:ss' },
      { name: 'endTime', in: 'body', type: 'datetime', template: '{{end}}', format: 'YYYY-MM-DD HH:mm:ss' },
    ],
    time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 1 },
    request: {
      method: 'POST',
      url: `${api.url}/api/trend`,
      auth: { type: 'bearer', token_ref: 'env:LINE_API_TOKEN' },
      body: { encoding: 'json' },
    },
    response: { kind: 'auto', encoding: 'auto', time_column: 'time' },
    dataset: { default_intent: 'quick-screen', sample_interval_s: 60, min_rows: 2, timezone: 'Asia/Shanghai' },
    ...overrides,
  };
}

config.integrations = {
  data_sources: {
    file_tool: { ...trendSpec(), tool_id: 'file_tool', name: '文件工具', line_id: LINE },
  },
  line_api: { allow_hosts: ['127.0.0.1'], window_retention_days: 7, raw_retention: 10, cache_sweep_interval_hours: 0 },
};

after(async () => {
  config.integrations = previousIntegrations;
  if (previousToken === undefined) delete process.env.LINE_API_TOKEN;
  else process.env.LINE_API_TOKEN = previousToken;
  await api.close();
  rmSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true, force: true });
  try { db.close(); } catch { /* already closed */ }
  rmSync(dbDir, { recursive: true, force: true });
});

/**
 * The error is the catalog's: right code and the status that belongs to it.
 * Codes owned by other services (line membership) carry no catalog entry.
 */
const errOf = (code, extra = () => true) => (err) => err?.code === code
  && err.status === (errorEntry(code)?.status ?? err.status) && extra(err);
const dataDirAbs = join(PROJECT_ROOT, TEST_DATA_DIR);

test('lifecycle: create → list → detail → PATCH (objects merge, params replace, identity ignored) → delete', () => {
  const created = service.createLineTool(session(users.manager), LINE, trendSpec({ tool_id: 'life_tool' }));
  assert.equal(created.tool_id, 'life_tool');
  assert.equal(created.line_id, LINE);
  assert.equal(created.managed, 'ui');
  assert.equal(created.enabled, true);
  assert.equal(created.method, 'POST');
  assert.equal(created.profile, 'window');
  assert.equal(created.response_kind, 'auto');
  assert.match(created.fingerprint, /^[0-9a-f]{16}$/);
  assert.deepEqual(created.auth_state.map((entry) => entry.ref), ['env:LINE_API_TOKEN'], 'auth is described, never returned as a value');

  const detail = service.getLineTool(session(users.viewer), LINE, 'life_tool');
  assert.equal(detail.contract.request.url, `${api.url}/api/trend`);
  const listed = service.lineTools(session(users.viewer), LINE);
  const entry = listed.find((tool) => tool.tool_id === 'life_tool');
  assert.ok(entry, 'visible in the list');
  assert.equal(entry.contract, undefined, 'list view carries metadata only');
  assert.equal(entry.params.length, 2);
  assert.equal(entry.time_range.default_hours, 1);

  // A cosmetic edit keeps the contract (and so the fingerprint) untouched.
  const renamed = service.updateLineTool(session(users.manager), LINE, 'life_tool', { description: '只改说明' });
  assert.equal(renamed.description, '只改说明');
  assert.equal(renamed.fingerprint, created.fingerprint);

  // Nested objects merge onto the stored definition; `params` is replaced whole.
  const merged = service.updateLineTool(session(users.manager), LINE, 'life_tool', {
    request: { headers: { 'X-Plant': 'mdo-1' } },
    response: { time_column: 'timestamp' },
    params: [{ name: 'line', in: 'query', type: 'string', required: true, description: '产线' }],
    time_range: null,
  });
  assert.equal(merged.contract.request.method, 'POST', 'untouched request keys survive the merge');
  assert.equal(merged.contract.request.headers['X-Plant'], 'mdo-1');
  assert.equal(merged.contract.request.auth.type, 'bearer');
  assert.equal(merged.contract.response.timeColumn, 'timestamp');
  assert.equal(merged.contract.response.kind, 'auto');
  assert.deepEqual(merged.params.map((param) => param.name), ['line']);
  assert.equal(merged.time_range, null);
  assert.notEqual(merged.fingerprint, created.fingerprint, 'a contract change moves the fingerprint');

  // Identity fields in a PATCH are ignored.
  const same = service.updateLineTool(session(users.manager), LINE, 'life_tool', { tool_id: 'hijack', line_id: OTHER_LINE, managed: 'file' });
  assert.equal(same.tool_id, 'life_tool');
  assert.equal(same.line_id, LINE);
  assert.equal(same.managed, 'ui');

  const disabled = service.updateLineTool(session(users.manager), LINE, 'life_tool', { enabled: false });
  assert.equal(disabled.enabled, false);
  assert.equal(service.getLineTool(session(users.viewer), LINE, 'life_tool').enabled, false, 'a disabled tool stays readable');

  assert.deepEqual(service.deleteLineTool(session(users.manager), LINE, 'life_tool'), { deleted: true, tool_id: 'life_tool' });
  assert.equal(service.lineTools(session(users.manager), LINE).some((tool) => tool.tool_id === 'life_tool'), false);
});

test('invalid definitions are refused with the offending path', () => {
  const create = (overrides) => service.createLineTool(session(users.manager), LINE, trendSpec(overrides));
  assert.throws(() => create({ tool_id: 'Bad ID' }), errOf('LINEAPI_CONTRACT_INVALID'));
  assert.throws(() => create({ tool_id: 'x1', request: { method: 'GET', url: 'ftp://127.0.0.1/x' } }), errOf('LINEAPI_CONTRACT_INVALID'));
  // A credential pasted as a value is refused; only env: references are accepted.
  assert.throws(
    () => create({ tool_id: 'x2', request: { ...trendSpec().request, auth: { type: 'bearer', token_ref: 'LINE_API_TOKEN' } } }),
    errOf('LINEAPI_CONTRACT_INVALID'),
  );
  assert.throws(
    () => create({ tool_id: 'x3', request: { ...trendSpec().request, url: `${api.url}/api/trend?token=abc123` } }),
    errOf('LINEAPI_CONTRACT_INVALID'),
  );
  assert.throws(
    () => create({ tool_id: 'x4', request: { ...trendSpec().request, tls_insecure_skip_verify: true } }),
    errOf('LINEAPI_CONTRACT_INVALID', (err) => err.details?.path === 'request.tls_insecure_skip_verify'),
  );
  assert.throws(
    () => create({ tool_id: 'x5', request: { ...trendSpec().request, url: `${api.url}/{line}/trend` } }),
    errOf('LINEAPI_CONTRACT_INVALID', (err) => err.details?.path === 'request.url'),
  );
  assert.throws(
    () => create({ tool_id: 'x6', request: { ...trendSpec().request, auth: { type: 'bearer', token_ref: 'env:AWS_SECRET' } } }),
    errOf('LINEAPI_CONTRACT_INVALID', (err) => /AWS_SECRET/.test(err.message)),
  );
  assert.equal(service.lineTools(session(users.manager), LINE).length, 1, 'nothing invalid was stored');
});

test('authorization: line roles gate read / run / manage; non-members get the 404 of a missing line', async () => {
  service.createLineTool(session(users.manager), LINE, trendSpec({ tool_id: 'auth_tool' }));

  assert.equal(service.lineTools(session(users.viewer), LINE).some((tool) => tool.tool_id === 'auth_tool'), true, 'read');
  assert.ok(service.getLineTool(session(users.viewer), LINE, 'auth_tool'));
  assert.ok(service.lineToolCalls(session(users.viewer), LINE, 'auth_tool'));
  assert.ok(service.lineCacheSummary(session(users.viewer), LINE));

  // `run` may pull but neither configure nor run the editor's test call.
  assert.ok((await service.pullLineTool(session(users.runner), LINE, 'auth_tool')).ok);
  await assert.rejects(service.testLineTool(session(users.runner), LINE, 'auth_tool'), errOf('LINE_FORBIDDEN'));
  assert.throws(() => service.createLineTool(session(users.runner), LINE, trendSpec({ tool_id: 'x' })), errOf('LINE_FORBIDDEN'));
  assert.throws(() => service.updateLineTool(session(users.runner), LINE, 'auth_tool', { description: 'x' }), errOf('LINE_FORBIDDEN'));
  assert.throws(() => service.deleteLineTool(session(users.runner), LINE, 'auth_tool'), errOf('LINE_FORBIDDEN'));
  assert.throws(() => service.sweepLineCache(session(users.runner), LINE, {}), errOf('LINE_FORBIDDEN'));

  // `read` may not pull.
  await assert.rejects(service.pullLineTool(session(users.viewer), LINE, 'auth_tool'), errOf('LINE_FORBIDDEN'));

  // Someone outside the line sees "no such line", and never the tool.
  assert.throws(() => service.lineTools(session(users.otherManager), LINE), errOf('LINE_NOT_FOUND', (err) => err.status === 404));
  assert.throws(() => service.getLineTool(session(users.otherManager), LINE, 'auth_tool'), (err) => err.status === 404);
  await assert.rejects(service.pullLineTool(session(users.otherManager), LINE, 'auth_tool'), (err) => err.status === 404);
  // A tool of line A is unknown on line B even for B's manager.
  assert.deepEqual(service.lineTools(session(users.otherManager), OTHER_LINE).map((tool) => tool.tool_id), []);
  assert.throws(() => service.getLineTool(session(users.otherManager), OTHER_LINE, 'auth_tool'), errOf('LINEAPI_TOOL_UNKNOWN'));
  assert.throws(() => service.getLineTool(session(users.manager), LINE, 'nope'), errOf('LINEAPI_TOOL_UNKNOWN'));
  // A missing actor is never "everyone".
  await assert.rejects(service.pullLineTool(), (err) => err.status === 401);
});
test('ids are unique across stores; file-managed tools are read-only through the API', async () => {
  service.createLineTool(session(users.manager), LINE, trendSpec({ tool_id: 'dup_tool' }));
  assert.throws(() => service.createLineTool(session(users.manager), LINE, trendSpec({ tool_id: 'dup_tool' })), errOf('LINEAPI_CONTRACT_INVALID'));

  assert.throws(() => service.createLineTool(session(users.manager), LINE, trendSpec({ tool_id: 'file_tool' })), errOf('LINEAPI_TOOL_FILE_MANAGED'));
  assert.throws(() => service.updateLineTool(session(users.manager), LINE, 'file_tool', { description: 'x' }), errOf('LINEAPI_TOOL_FILE_MANAGED'));
  assert.throws(() => service.deleteLineTool(session(users.manager), LINE, 'file_tool'), errOf('LINEAPI_TOOL_FILE_MANAGED'));

  // … but it is listed, read and pulled like any other source.
  const listed = service.lineTools(session(users.viewer), LINE).find((tool) => tool.tool_id === 'file_tool');
  assert.equal(listed.managed, 'file');
  assert.equal(service.getLineTool(session(users.viewer), LINE, 'file_tool').contract.managed, 'file');
  assert.equal((await service.pullLineTool(session(users.runner), LINE, 'file_tool')).ok, true);

  // A disabled tool stays visible but cannot be pulled.
  service.updateLineTool(session(users.manager), LINE, 'dup_tool', { enabled: false });
  await assert.rejects(service.pullLineTool(session(users.runner), LINE, 'dup_tool'), errOf('LINEAPI_TOOL_DISABLED'));
});

test('a tool referenced by an enabled schedule or watch policy cannot be deleted or narrowed below the cadence', () => {
  service.createLineTool(session(users.manager), LINE, trendSpec({ tool_id: 'watched_tool' }));
  db.prepare(`INSERT INTO data_schedules
    (schedule_id, line_id, source_id, intent, harness, cadence_seconds, params_json, knowledge_policy_json, owner_user_id, kind)
    VALUES ('sch-la-1', ?, 'watched_tool', 'quick-screen', 'mock', 900, '{}', '{"mode":"off"}', ?, 'watch')`)
    .run(LINE, users.manager.id);
  const narrow = { start_param: 'beginTime', end_param: 'endTime', default_hours: 0.2 };
  const wide = { start_param: 'beginTime', end_param: 'endTime', default_hours: 2 };

  assert.throws(() => service.deleteLineTool(session(users.manager), LINE, 'watched_tool'), errOf('LINEAPI_TOOL_IN_USE'));
  assert.throws(() => service.updateLineTool(session(users.manager), LINE, 'watched_tool', { time_range: narrow }), errOf('LINEAPI_TOOL_IN_USE'));
  assert.equal(service.updateLineTool(session(users.manager), LINE, 'watched_tool', { time_range: wide }).time_range.default_hours, 2, 'widening is fine');

  // A watch policy keeps the tool alive after the schedule is disabled.
  db.prepare(`INSERT INTO watch_policies (line_id, source_id, harness, enabled, cadence_minutes, task_brief)
    VALUES (?, 'watched_tool', 'mock', 1, 30, 'watch')`).run(LINE);
  db.prepare("UPDATE data_schedules SET enabled = 0 WHERE schedule_id = 'sch-la-1'").run();
  assert.throws(() => service.deleteLineTool(session(users.manager), LINE, 'watched_tool'), errOf('LINEAPI_TOOL_IN_USE'));
  db.prepare('UPDATE watch_policies SET enabled = 0 WHERE line_id = ?').run(LINE);
  assert.deepEqual(service.deleteLineTool(session(users.manager), LINE, 'watched_tool'), { deleted: true, tool_id: 'watched_tool' });
});

test('a contract change resets the tool watermark; a cosmetic edit keeps it', () => {
  service.createLineTool(session(users.manager), LINE, trendSpec({ tool_id: 'wm_tool' }));
  dbWatermarkStore().advance('wm_tool', LINE, { lastTs: '2026-12-20T01:00:00.000Z', sha256: 'abc', at: '2026-12-20T01:00:05.000Z' });
  const watermarks = () => db.prepare('SELECT COUNT(*) AS n FROM source_watermarks WHERE source_id = ?').get('wm_tool').n;

  service.updateLineTool(session(users.manager), LINE, 'wm_tool', { description: 'cosmetic' });
  assert.equal(watermarks(), 1);
  service.updateLineTool(session(users.manager), LINE, 'wm_tool', { name: 'renamed' });
  assert.equal(watermarks(), 1);
  service.updateLineTool(session(users.manager), LINE, 'wm_tool', {
    time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 2 },
  });
  assert.equal(watermarks(), 0, 'the old watermark no longer describes the new window');
});

test('test pull makes the real request and lands nothing; a formal pull lands the CSV; calls are audited without the credential', async () => {
  service.createLineTool(session(users.manager), LINE, trendSpec({ tool_id: 'pull_tool' }));
  const folder = join(dataDirAbs, `ingest-pull_tool-u${users.manager.id}`);

  const probed = await service.testLineTool(session(users.manager), LINE, 'pull_tool', { range: { hours: 1 } });
  assert.equal(probed.ok, true);
  assert.equal(probed.test, true);
  assert.equal(probed.data_path, null);
  assert.equal(probed.rows, 12);
  assert.equal(probed.preview.columns.length, 3);
  assert.ok(probed.preview.rows.length > 0 && probed.preview.rows.length < 12, 'a short preview, not the dataset');
  assert.equal(existsSync(folder), false, 'a test call lands nothing');

  mode = 'fail';
  const failed = await service.testLineTool(session(users.manager), LINE, 'pull_tool');
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'LINEAPI_UPSTREAM_5XX');
  assert.equal(failed.retryable, true);
  assert.equal(typeof failed.hint, 'string');
  mode = 'ok';

  const pulled = await service.pullLineTool(session(users.runner), LINE, 'pull_tool');
  assert.equal(pulled.ok, true);
  assert.equal(pulled.landing, 'cache');
  assert.equal(pulled.data_path.startsWith(`${TEST_DATA_DIR}/ingest-pull_tool-u${users.runner.id}/`), true);
  assert.equal(existsSync(join(PROJECT_ROOT, pulled.data_path)), true);

  const calls = service.lineToolCalls(session(users.viewer), LINE, 'pull_tool');
  assert.deepEqual(calls.map((call) => [call.purpose, call.ok]).reverse(), [['test', 1], ['test', 0], ['api', 1]]);
  assert.equal(JSON.stringify(calls).includes('svc-s3cret'), false, 'the audit never holds the credential');
});

test('data cache: usage per source, dry run, sweep with before_days, manage-only, bounded arguments', () => {
  const folder = `ingest-pull_tool-u${users.runner.id}`;
  const itemOf = (summary) => summary.items.find((entry) => entry.folder === folder);

  const fresh = service.lineCacheSummary(session(users.viewer), LINE);
  assert.equal(fresh.policy.window_retention_days, 7);
  assert.equal(fresh.policy.raw_retention, 10);
  assert.equal(itemOf(fresh).files, 3, 'csv + context + manifest');
  assert.equal(itemOf(fresh).stale_files, 0, 'fresh data is not stale');

  // Age the dataset on disk (the sweep works on mtime): now stale.
  const old = new Date(Date.now() - 10 * DAY);
  for (const name of readdirSync(join(dataDirAbs, folder))) {
    if (name === 'raw') continue;
    utimesSync(join(dataDirAbs, folder, name), old, old);
  }
  assert.equal(itemOf(service.lineCacheSummary(session(users.viewer), LINE)).stale_files, 3);

  const dry = service.sweepLineCache(session(users.manager), LINE, { dry_run: true });
  assert.equal(dry.dry_run, true);
  assert.equal(dry.removed_files, 3);
  assert.equal(existsSync(join(dataDirAbs, folder)), true, 'a dry run touches nothing');

  assert.throws(() => service.sweepLineCache(session(users.runner), LINE, {}), errOf('LINE_FORBIDDEN'));
  assert.throws(() => service.sweepLineCache(session(users.manager), LINE, { before_days: -1 }), errOf('LINEAPI_CONTRACT_INVALID'));
  assert.throws(() => service.sweepLineCache(session(users.manager), LINE, { before_days: 'x' }), errOf('LINEAPI_CONTRACT_INVALID'));

  // before_days: 0 = "everything of this line not referenced by a live run".
  const everything = service.sweepLineCache(session(users.manager), LINE, { dry_run: true, before_days: 0 });
  assert.ok(everything.removed_files >= 3);
  assert.equal(existsSync(join(dataDirAbs, folder)), true, 'still only a dry run');
  const swept = service.sweepLineCache(session(users.manager), LINE, { before_days: 0 });
  assert.equal(swept.removed_files, everything.removed_files);
  assert.equal(swept.kept_live, 0);
  assert.deepEqual(readdirSync(join(dataDirAbs, folder)), ['raw'], 'raw originals stay, bounded by count');
  assert.equal(service.sweepLineCache(session(users.manager), LINE, { before_days: 0 }).removed_files, 0, 'idempotent');

  // The configured 0 means "no automatic cleanup", which a manual sweep honours.
  config.integrations.line_api.window_retention_days = 0;
  assert.equal(service.lineCacheSummary(session(users.viewer), LINE).policy.window_retention_days, 0);
  assert.equal(service.sweepLineCache(session(users.manager), LINE, {}).removed_files, 0);
  config.integrations.line_api.window_retention_days = 7;
});

test('the global sweep (startup / timer) covers every source and expires old audit rows; health summarises the registry', () => {
  const future = new Date(Date.now() + 200 * DAY);
  const before = db.prepare('SELECT COUNT(*) AS n FROM line_api_calls').get().n;
  assert.ok(before > 0);

  const dry = service.sweepAllLineApiCaches({ now: future.getTime(), dryRun: true });
  assert.equal(dry.dry_run, true);
  assert.equal(dry.expired_calls, 0, 'a dry run deletes nothing');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM line_api_calls').get().n, before);
  const real = service.sweepAllLineApiCaches({ now: future.getTime() });
  assert.equal(real.expired_calls, before);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM line_api_calls').get().n, 0);

  // The timer honours the configured interval; 0 means "startup sweep only".
  assert.equal(service.startLineApiCacheSweeper(), null);
  service.stopLineApiCacheSweeper();
  config.integrations.line_api.cache_sweep_interval_hours = 24;
  const timer = service.startLineApiCacheSweeper();
  assert.equal(typeof timer?.unref, 'function', 'the timer never keeps the process alive');
  service.stopLineApiCacheSweeper();
  config.integrations.line_api.cache_sweep_interval_hours = 0;

  const health = service.lineApiHealth();
  assert.equal(health.enabled, true);
  assert.equal(health.file_tools, 1);
  assert.equal(health.ui_tools, db.prepare('SELECT COUNT(*) AS n FROM line_api_tools').get().n);
  assert.equal(health.invalid_file_tools, 0);
  assert.equal(health.cache.window_retention_days, 7);
  assert.equal(health.calls_24h.total, 0);

  // A broken file entry is skipped (never fatal) and counted by health.
  config.integrations.data_sources.broken_tool = { ...trendSpec(), tool_id: 'broken_tool', request: { url: 'ftp://nope' } };
  assert.equal(service.lineApiHealth().invalid_file_tools, 1);
  assert.equal(service.lineTools(session(users.manager), LINE).some((tool) => tool.tool_id === 'broken_tool'), false);
  delete config.integrations.data_sources.broken_tool;

  // Disabling the feature turns the sweep and health off without touching data.
  config.integrations.line_api.enabled = false;
  assert.equal(service.sweepAllLineApiCaches(), null);
  assert.equal(service.startLineApiCacheSweeper(), null);
  assert.equal(service.lineApiHealth().enabled, false);
  config.integrations.line_api.enabled = true;
});

test('routes: writes need a human session; tokens read and pull; one envelope shape', async (t) => {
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
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const base = `/api/lines/${LINE}/api-tools`;
  const as = (user, auth_type) => ({ user, auth_type });

  const anonymous = await call(as(null, 'token'), 'GET', base);
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.success, false);

  const listed = await call(as(users.viewer, 'token'), 'GET', base);
  assert.equal(listed.status, 200);
  assert.equal(listed.body.success, true);
  assert.ok(Array.isArray(listed.body.data));

  // A token may read and pull but never reconfigure.
  const denied = await call(as(users.manager, 'token'), 'POST', base, trendSpec({ tool_id: 'route_tool' }));
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'HUMAN_SESSION_REQUIRED');
  for (const [method, path, body] of [
    ['PATCH', `${base}/pull_tool`, { description: 'x' }],
    ['DELETE', `${base}/pull_tool`],
    ['POST', `${base}/cache/sweep`, { dry_run: true }],
  ]) {
    const res = await call(as(users.manager, 'token'), method, path, body);
    assert.equal(res.status, 403, `${method} ${path}`);
    assert.equal(res.body.code, 'HUMAN_SESSION_REQUIRED');
  }
  const tokenPull = await call(as(users.runner, 'token'), 'POST', `${base}/pull_tool/pull`, {});
  assert.equal(tokenPull.status, 201);
  assert.equal(tokenPull.body.data.ok, true);

  const created = await call(as(users.manager, 'session'), 'POST', base, trendSpec({ tool_id: 'route_tool' }));
  assert.equal(created.status, 201);
  assert.equal(created.body.data.tool_id, 'route_tool');
  const invalid = await call(as(users.manager, 'session'), 'POST', base, trendSpec({ tool_id: 'bad_tool', request: { url: 'ftp://127.0.0.1/x' } }));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.code, 'LINEAPI_CONTRACT_INVALID');
  assert.ok(invalid.body.details?.path || invalid.body.details?.issues);
  assert.equal(invalid.body.retryable, false);
  assert.equal(typeof invalid.body.hint, 'string');

  const detail = await call(as(users.viewer, 'session'), 'GET', `${base}/route_tool`);
  assert.equal(detail.status, 200);
  assert.ok(detail.body.data.contract);
  const missing = await call(as(users.viewer, 'session'), 'GET', `${base}/nope_tool`);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.code, 'LINEAPI_TOOL_UNKNOWN');

  const probed = await call(as(users.manager, 'session'), 'POST', `${base}/route_tool/test`, { range: { hours: 1 } });
  assert.equal(probed.status, 200);
  assert.equal(probed.body.data.test, true);
  const viewerProbe = await call(as(users.viewer, 'session'), 'POST', `${base}/route_tool/test`, {});
  assert.equal(viewerProbe.status, 403);
  assert.equal(viewerProbe.body.code, 'LINE_FORBIDDEN');

  const patched = await call(as(users.manager, 'session'), 'PATCH', `${base}/route_tool`, { enabled: false });
  assert.equal(patched.status, 200);
  assert.equal(patched.body.data.enabled, false);
  const pulledDisabled = await call(as(users.runner, 'session'), 'POST', `${base}/route_tool/pull`, {});
  assert.equal(pulledDisabled.status, 409);
  assert.equal(pulledDisabled.body.code, 'LINEAPI_TOOL_DISABLED');

  const calls = await call(as(users.viewer, 'session'), 'GET', `${base}/route_tool/calls?limit=5`);
  assert.equal(calls.status, 200);
  assert.equal(calls.body.data.length, 1);

  const cache = await call(as(users.viewer, 'session'), 'GET', `${base}/cache`);
  assert.equal(cache.status, 200);
  assert.equal(cache.body.data.policy.window_retention_days, 7);
  assert.ok(cache.body.data.items.some((entry) => entry.source_id === 'pull_tool'));
  const swept = await call(as(users.manager, 'session'), 'POST', `${base}/cache/sweep`, { dry_run: true, before_days: 0 });
  assert.equal(swept.status, 200);
  assert.equal(swept.body.data.dry_run, true);

  const removed = await call(as(users.manager, 'session'), 'DELETE', `${base}/route_tool`);
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.data, { deleted: true, tool_id: 'route_tool' });

  const otherLine = await call(as(users.otherManager, 'session'), 'GET', `/api/lines/${OTHER_LINE}/api-tools`);
  assert.equal(otherLine.status, 200);
  assert.equal(otherLine.body.data.some((tool) => tool.tool_id === 'pull_tool'), false, 'line isolation on the route surface too');
});
