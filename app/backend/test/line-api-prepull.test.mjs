// Pre-pull at run start (console /start and /tasks): a named source is pulled
// first and the run starts on what landed — a one-dataset bundle folder for
// dataset tools (CSV + sidecars), the original file for file tools; a refused
// pull answers with the typed engine failure. The scheduler and the watch
// reuse the same engine: bundle landing for pull-analyze schedules, required
// parameters checked up front, window-only watch sources whose default window
// covers the cadence, and empty windows as neutral skips that health reports.
// Isolated temp database, temp data dir and temp run workspace.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const TEST_DATA_DIR = `.tmp-line-api-prepull-${process.pid}`;
const dbDir = mkdtempSync(join(tmpdir(), 'idd-line-api-prepull-'));
process.env.DATABASE_PATH = join(dbDir, 'test.sqlite');
process.env.DATA_DIR = TEST_DATA_DIR;
process.env.ENGINE_CLOSE_RUN_DELAY = '0';

// The config singleton is shared: redirect the run workspace before any engine
// module captures it, so mock runs never touch the real workspace.
const { config, PROJECT_ROOT } = await import('../../../config/loader.mjs');
config.data.dir = TEST_DATA_DIR;
config.data.workspace_dir = `${TEST_DATA_DIR}/runs`;
// This suite deliberately creates many runs in one process; the per-user start
// budget is exercised elsewhere, so lift it before the routes capture it.
config.security = { ...(config.security || {}), start_rate_limit: { window_ms: 60_000, max: 1000 } };
config.external = { ...(config.external || {}), analyze_rate_limit: { window_ms: 60_000, max: 1000 } };
mkdirSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true });

const express = (await import('express')).default;
const { db } = await import('../src/db/database.mjs');
const service = await import('../src/services/line-api-tool.service.mjs');
const watchPolicy = await import('../src/services/watch-policy.service.mjs');
const { createSchedule, tickSchedules, runScheduleNow } = await import('../src/services/schedule.service.mjs');
const { default: diagnosisRoutes } = await import('../src/routes/diagnosis.routes.mjs');
const { default: externalRoutes } = await import('../src/routes/external.routes.mjs');

const LINE = '7d5a0007-0000-4000-8000-000000000007';
const USER = { id: 930001, username: 'prepull-user', role: 'user', auth_type: 'session' };
db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?, 'prepull-user', 'x', 'user')").run(USER.id);
db.prepare('INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?, ?, ?)').run(LINE, 'prepull line', USER.id);
db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?, ?, 'manage')").run(LINE, USER.id);

const NOW = Date.now();
let seenBody = null;
const api = await new Promise((resolve) => {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    seenBody = raw ? JSON.parse(raw) : null;
    if (req.url === '/api/file') {
      // A minimal ZIP container (xlsx is a zip): the file tool must keep the bytes.
      const zip = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(64, 1), Buffer.from([0x50, 0x4b, 0x05, 0x06]), Buffer.alloc(18, 0)]);
      res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': 'attachment; filename="trial.xlsx"' });
      res.end(zip);
      return;
    }
    const lines = ['time,temp_C,pressure_bar'];
    for (let i = 0; i < 12; i += 1) lines.push(`${new Date(NOW - 12 * 60_000 + i * 60_000).toISOString()},${(180 + i / 10).toFixed(1)},${(4.2 - i / 100).toFixed(2)}`);
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
    res.end(`${lines.join('\n')}\n`);
  });
  server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
});

const baseTool = (overrides) => ({
  tool_id: 'win_tool',
  name: '窗口工具',
  description: '纵拉段趋势窗口',
  params: [
    { name: 'beginTime', in: 'body', type: 'datetime', template: '{{start}}', format: 'YYYY-MM-DD HH:mm:ss' },
    { name: 'endTime', in: 'body', type: 'datetime', template: '{{end}}', format: 'YYYY-MM-DD HH:mm:ss' },
  ],
  time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 1 },
  request: { method: 'POST', url: `${api.url}/api/trend`, auth: { type: 'none' }, body: { encoding: 'json' } },
  response: { kind: 'auto', encoding: 'auto', time_column: 'time' },
  dataset: { default_intent: 'quick-screen', sample_interval_s: 60, min_rows: 2, timezone: 'Asia/Shanghai' },
  ...overrides,
});

const previousIntegrations = config.integrations;
const previousWorkspace = 'workspace/diagnostic-runs';
config.integrations = {
  ...(previousIntegrations || {}),
  ingest_root: TEST_DATA_DIR,
  line_api: { allow_hosts: ['127.0.0.1'], window_retention_days: 7, raw_retention: 10 },
  data_sources: {
    ...(previousIntegrations?.data_sources || {}),
    legacy_src: { url: 'https://example.invalid/export', method: 'GET', format: 'csv', default_line_id: LINE, default_intent: 'quick-screen' },
  },
};

service.createLineTool(USER, LINE, baseTool());
service.createLineTool(USER, LINE, baseTool({
  tool_id: 'win_tool_b', name: '窗口工具 B', description: '第二路在线窗口数据源（多源验收）',
}));
service.createLineTool(USER, LINE, baseTool({
  tool_id: 'file_tool', name: '试验文件', description: '小试记录原文件', params: [], time_range: null,
  request: { method: 'GET', url: `${api.url}/api/file`, auth: { type: 'none' } },
  response: { mode: 'file', kind: 'auto' },
}));
service.createLineTool(USER, LINE, baseTool({
  tool_id: 'table_tool', name: '批次表', description: '当日批次列表', time_range: null,
  params: [{ name: 'line', in: 'query', type: 'string', required: true, description: '产线' }],
  request: { method: 'GET', url: `${api.url}/api/trend`, auth: { type: 'none' } },
  dataset: { profile: 'table', min_rows: 1, timezone: 'Asia/Shanghai' },
}));

let server;
let baseUrl;
const call = async (method, path, body, user = USER) => {
  server.setUser(user);
  const res = await fetch(`${baseUrl}${path}`, {
    method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
};
const runRow = (runId) => db.prepare('SELECT data_path, status FROM diagnostic_runs WHERE run_id = ?').get(runId);
const dataDirAbs = join(PROJECT_ROOT, TEST_DATA_DIR);

after(async () => {
  if (server?.handle) server.handle.close();
  await new Promise((resolve) => api.server.close(resolve));
  config.integrations = previousIntegrations;
  config.data.workspace_dir = previousWorkspace;
  try { db.close(); } catch { /* already closed */ }
  rmSync(dataDirAbs, { recursive: true, force: true });
  rmSync(dbDir, { recursive: true, force: true });
});

test('console start pulls the named source first and starts on the one-dataset bundle', async () => {
  let currentUser = USER;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = currentUser; next(); });
  app.use('/api/diagnosis', diagnosisRoutes);
  app.use('/api/external', externalRoutes);
  const handle = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => handle.once('listening', resolve));
  server = { handle, setUser: (user) => { currentUser = user; } };
  baseUrl = `http://127.0.0.1:${handle.address().port}`;

  seenBody = null;
  const res = await call('POST', '/api/diagnosis/start', {
    harness: 'mock', sceneName: 'prepull_a', sourceId: 'win_tool', sourceRange: { hours: 2 },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const pull = res.json.data.source_pull;
  assert.equal(pull.tool_id, 'win_tool');
  assert.equal(pull.format, 'csv');
  assert.equal(pull.rows, 12);
  assert.match(pull.data_path, new RegExp(`^${TEST_DATA_DIR}/ingest-win_tool-u${USER.id}/c_[0-9a-f]+/win_tool-.+\\.csv$`));
  // The requested window reached the plant API (rendered in Asia/Shanghai).
  assert.equal(Date.parse(seenBody.endTime.replace(' ', 'T') + '+08:00') - Date.parse(seenBody.beginTime.replace(' ', 'T') + '+08:00'), 2 * 3600_000);

  // The run's input is the dataset folder: exactly this CSV and its sidecars.
  const run = runRow(res.json.data.runId);
  assert.equal(run.data_path, pull.data_path.slice(0, pull.data_path.lastIndexOf('/')));
  assert.deepEqual(
    readdirSync(join(PROJECT_ROOT, run.data_path)).sort(),
    [pull.data_path.slice(pull.data_path.lastIndexOf('/') + 1).replace(/\.csv$/, '.manifest.json'),
      pull.data_path.slice(pull.data_path.lastIndexOf('/') + 1),
      pull.data_path.slice(pull.data_path.lastIndexOf('/') + 1).replace(/\.csv$/, '.report_context.json')].sort(),
  );
  // A start without an online source is untouched.
  const plain = await call('POST', '/api/diagnosis/start', { harness: 'mock', sceneName: 'prepull_plain', dataPath: pull.data_path });
  assert.equal(plain.status, 200, JSON.stringify(plain.json));
  assert.equal(runRow(plain.json.data.runId).data_path, pull.data_path);
  assert.equal(plain.json.data.source_pull, undefined);

  // The pre-pull audit row is linked back to the run once it exists.
  const prepullCall = db.prepare("SELECT call_id FROM line_api_calls WHERE tool_id='win_tool' AND purpose='prepull' ORDER BY rowid DESC LIMIT 1").get();
  const linked = db.prepare('SELECT run_id, purpose FROM line_api_calls WHERE call_id = ?').get(prepullCall?.call_id);
  assert.equal(linked?.run_id, res.json.data.runId, 'prepull audit row carries the created run id');
});

test('multi-source pre-pull lands ONE composite folder; each source is audited and linked to the run', async () => {
  const res = await call('POST', '/api/diagnosis/start', {
    harness: 'mock', sceneName: 'prepull_multi', analysisIntent: 'stability-report',
    sourceIds: ['win_tool', 'win_tool_b'], sourceRange: { hours: 2 },
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.equal(res.json.data.source_pulls?.length, 2);
  assert.equal(res.json.data.source_pull?.tool_id, 'win_tool');
  const run = db.prepare('SELECT data_path, analysis_intent, status FROM diagnostic_runs WHERE run_id = ?').get(res.json.data.runId);
  assert.equal(run.analysis_intent, 'stability-report');
  assert.match(run.data_path, new RegExp(`^${TEST_DATA_DIR}/ingest-win_tool-u${USER.id}/c_[0-9a-f]{20}$`));
  const dirAbs = join(PROJECT_ROOT, run.data_path);
  const files = readdirSync(dirAbs);
  assert.ok(files.includes('sources.json'), 'source manifest present');
  assert.ok(files.includes('report_context.json'), 'composite context present');
  assert.equal(files.filter((f) => f.endsWith('.csv')).length, 2, 'two datasets in one composite folder');
  assert.equal(files.filter((f) => f.endsWith('.report_context.json')).length, 2, 'one sidecar per source');
  assert.ok(files.includes('report_context.json'), 'composite context file present');
  const audits = db.prepare('SELECT tool_id, purpose, run_id, ok FROM line_api_calls WHERE run_id = ? ORDER BY rowid').all(res.json.data.runId);
  assert.equal(audits.length, 2, 'both prepull audit rows carry the run id');
  assert.deepEqual(new Set(audits.map((a) => a.tool_id)), new Set(['win_tool', 'win_tool_b']));
  assert.ok(audits.every((a) => a.ok === 1 && a.purpose === 'prepull'));

  // Duplicate / too-many sources are refused before any pull side effect.
  const dup = await call('POST', '/api/diagnosis/start', { harness: 'mock', sourceIds: ['win_tool', 'win_tool'] });
  assert.equal(dup.status, 400);
  assert.equal(dup.json.code, 'LINEAPI_SOURCES_INVALID');
  const many = await call('POST', '/api/diagnosis/start', { harness: 'mock', sourceIds: Array.from({ length: 9 }, () => 'win_tool') });
  assert.equal(many.status, 400);
});

test('a file tool starts the run on the original file; the pull is audited as a pre-pull', async () => {
  const res = await call('POST', '/api/diagnosis/start', { harness: 'mock', sceneName: 'prepull_file', sourceId: 'file_tool' });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  const pull = res.json.data.source_pull;
  assert.equal(pull.format, 'file');
  assert.match(pull.data_path, /\.xlsx$/);
  assert.equal(existsSync(join(PROJECT_ROOT, pull.data_path)), true);
  assert.equal(runRow(res.json.data.runId).data_path, pull.data_path);
  const audit = db.prepare('SELECT purpose, ok, run_id FROM line_api_calls ORDER BY created_at DESC, rowid DESC LIMIT 1').get();
  assert.equal(audit.purpose, 'prepull');
  assert.equal(audit.ok, 1);
  assert.equal(audit.run_id, res.json.data.runId, 'file pre-pull audit row is linked to the run');
});

test('a refused pull answers with the typed failure and creates no run', async () => {
  const before = db.prepare('SELECT COUNT(*) AS n FROM diagnostic_runs').get().n;
  service.updateLineTool(USER, LINE, 'win_tool', { enabled: false });
  const disabled = await call('POST', '/api/diagnosis/start', { harness: 'mock', sceneName: 'prepull_x', sourceId: 'win_tool' });
  assert.equal(disabled.status, 409);
  assert.equal(disabled.json.code, 'LINEAPI_TOOL_DISABLED');
  assert.equal(disabled.json.retryable, false);
  assert.equal(typeof disabled.json.hint, 'string');
  // Missing declared parameters are named, so the caller knows what to add.
  const missing = await call('POST', '/api/diagnosis/start', { harness: 'mock', sceneName: 'prepull_y', sourceId: 'table_tool' });
  assert.equal(missing.status, 400);
  assert.equal(missing.json.code, 'LINEAPI_PARAM_REQUIRED');
  assert.match(missing.json.hint, /line/);
  assert.equal(missing.json.details?.param, 'line');
  const unknown = await call('POST', '/api/diagnosis/start', { harness: 'mock', sceneName: 'prepull_z', sourceId: 'nope' });
  assert.equal(unknown.status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM diagnostic_runs').get().n, before);
  service.updateLineTool(USER, LINE, 'win_tool', { enabled: true });
});

test('POST /tasks pre-pulls the same way and reports what landed', async () => {
  const res = await call('POST', '/api/diagnosis/tasks', {
    harness: 'mock', sceneName: 'prepull_task', sourceId: 'win_tool', userQuestion: 'prepull task',
  });
  assert.equal(res.status, 200, JSON.stringify(res.json));
  assert.ok(res.json.data.task_id);
  assert.match(res.json.data.source_pull.data_path, /c_[0-9a-f]+\/win_tool-.+\.csv$/);
  assert.equal(runRow(res.json.data.task_id).data_path, res.json.data.source_pull.data_path.slice(0, res.json.data.source_pull.data_path.lastIndexOf('/')));
  // The mock engine runs for real: let it finish before the database goes away.
  const { getRunStatus } = await import('../src/services/diagnosis.service.mjs');
  const deadline = Date.now() + 30_000;
  let status = null;
  while (Date.now() < deadline) {
    status = getRunStatus(res.json.data.task_id, USER)?.status;
    if (['completed', 'failed', 'stopped'].includes(status)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(['completed', 'failed'].includes(status), `task run ended (${status})`);
});

test('a pull-analyze schedule starts each run on the one-dataset folder; required parameters are checked up front', async () => {
  assert.throws(() => createSchedule(USER, {
    lineId: LINE, sourceId: 'table_tool', cadence_seconds: 60, knowledgePolicy: { mode: 'disabled', own_line: true, references: [] },
  }), (err) => err.code === 'SCHEDULE_PARAMS_REQUIRED' && /line/.test(err.message));
  const table = createSchedule(USER, {
    lineId: LINE, sourceId: 'table_tool', cadence_seconds: 3600, params: { line: 'L1' }, harness: 'mock',
    knowledgePolicy: { mode: 'disabled', own_line: true, references: [] },
  });
  assert.deepEqual(table.params, { line: 'L1' });

  const schedule = createSchedule(USER, {
    lineId: LINE, sourceId: 'win_tool', cadence_seconds: 3600, harness: 'mock', startNow: true,
    knowledgePolicy: { mode: 'disabled', own_line: true, references: [] },
  });
  let seen = null;
  await tickSchedules(new Date(Date.now() + 1000).toISOString(), {
    lineId: LINE,
    pull: async (input) => {
      seen = input;
      return { landing: 'bundle', data_path: `${TEST_DATA_DIR}/ingest-win_tool-u${USER.id}/c_abc123/win_tool-a_b.csv` };
    },
    createRun: (args) => { seen = { ...seen, create: args }; return { runId: 'prepull-sched-1' }; },
    trigger: () => {},
  });
  assert.equal(seen.purpose, 'schedule');
  assert.deepEqual(seen.target, { kind: 'bundle' });
  assert.equal(seen.create.folderPath, `${TEST_DATA_DIR}/ingest-win_tool-u${USER.id}/c_abc123`);
  assert.equal(seen.create.dataPath, undefined, 'a bundle is analysed as a folder');

  // A legacy source lands in its shared cache folder: the run keeps the single file.
  const legacy = createSchedule(USER, {
    lineId: LINE, sourceId: 'legacy_src', cadence_seconds: 3600, harness: 'mock', startNow: true,
    knowledgePolicy: { mode: 'disabled', own_line: true, references: [] },
  });
  assert.equal(legacy.source_id, 'legacy_src');
  await tickSchedules(new Date(Date.now() + 1000).toISOString(), {
    lineId: LINE,
    pull: async () => ({ data_path: `${TEST_DATA_DIR}/ingest-legacy_src-u${USER.id}/legacy_src-x.csv` }),
    createRun: (args) => { seen = args; return { runId: 'prepull-sched-2' }; },
    trigger: () => {},
  });
  assert.equal(seen.dataPath, `${TEST_DATA_DIR}/ingest-legacy_src-u${USER.id}/legacy_src-x.csv`);
  assert.equal(seen.folderPath, undefined);
});

test('watch arms only on window sources whose default window covers the cadence', () => {
  const save = (patch) => watchPolicy.upsertWatchPolicy(USER, LINE, { task_brief: 'watch {{line_name}}', cadence_minutes: 15, ...patch });
  assert.throws(() => save({ source_id: 'table_tool' }), (err) => err.code === 'WATCH_SOURCE_NOT_WINDOW' && err.status === 409);
  assert.throws(() => save({ source_id: 'file_tool' }), (err) => err.code === 'WATCH_SOURCE_NOT_WINDOW');
  assert.throws(() => save({ source_id: 'win_tool', cadence_minutes: 120 }), (err) => err.code === 'WATCH_CADENCE_TOO_LARGE' && err.status === 409);
  // A legacy source declares no default window: every cadence is accepted as before.
  assert.equal(save({ source_id: 'legacy_src', cadence_minutes: 120 }).source_id, 'legacy_src');
  assert.equal(save({ source_id: 'win_tool', cadence_minutes: 15 }).source_id, 'win_tool');
  const armed = watchPolicy.enableWatch(USER, LINE);
  assert.ok(armed.schedule.schedule_id);

  // The fit is re-checked at arm time: a tool narrowed after the save is refused.
  watchPolicy.disableWatch(USER, LINE);
  service.updateLineTool(USER, LINE, 'win_tool', { time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 0.2 } });
  assert.throws(() => watchPolicy.enableWatch(USER, LINE), (err) => err.code === 'WATCH_CADENCE_TOO_LARGE');
  service.updateLineTool(USER, LINE, 'win_tool', { time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 1 } });
  watchPolicy.enableWatch(USER, LINE);
});

test('watch: an empty window is a neutral skip; consecutive empty windows surface as stale data', async () => {
  const schedule = db.prepare("SELECT schedule_id FROM data_schedules WHERE line_id = ? AND kind = 'watch'").get(LINE);
  let created = 0;
  const empty = async () => ({
    ok: true, empty: true, data_path: null,
    incremental: { empty: true, duplicate: true, window: { from: '2026-12-20T01:00:00.000Z', to: '2026-12-20T02:00:00.000Z' } },
  });
  for (let i = 0; i < 3; i += 1) {
    const out = await runScheduleNow(USER, schedule.schedule_id, {
      pull: i === 1 ? async () => ({ ...empty, incremental: { duplicate: true, window: { from: 'a', to: 'b' } } }) : empty,
      createRun: () => { created += 1; return { runId: 'never' }; },
      trigger: () => {},
    });
    assert.equal(out.status, 'skipped');
    assert.equal(out.reason, i === 1 ? 'duplicate_window' : 'empty_window');
  }
  assert.equal(created, 0, 'no analysis is spent on a window that cannot show change');
  const reasons = db.prepare('SELECT error FROM data_schedule_runs WHERE schedule_id = ? ORDER BY id').all(schedule.schedule_id).map((row) => row.error);
  assert.deepEqual(reasons, ['empty_window', 'duplicate_window', 'empty_window']);
  const health = watchPolicy.watchOverview(USER, LINE).health;
  assert.equal(health.empty_windows, 2, 'duplicate skips do not break the streak');
  assert.equal(health.data_stale, false);
  await runScheduleNow(USER, schedule.schedule_id, { pull: empty, createRun: () => ({ runId: 'never' }), trigger: () => {} });
  const stale = watchPolicy.watchOverview(USER, LINE).health;
  assert.equal(stale.empty_windows, 3);
  assert.equal(stale.data_stale, true);
  assert.equal(stale.auto_paused, false, 'empty windows never disarm the watch');
  assert.equal(watchPolicy.watchOverview(USER, LINE).schedule.last_error, 'empty_window');
});

test('line-bound default API tools are injected when a run carries only lineId; explicit sources/local data override', async () => {
  const { listDataSources, lineDefaultSourceIds } = await import('../src/services/data-source.service.mjs');
  const byId = Object.fromEntries(listDataSources({ user: USER }).map((s) => [s.source_id, s]));
  assert.equal(byId.win_tool.auto_default, true, 'window contract tool bound to the line is auto-defaultable');
  assert.equal(byId.win_tool_b.auto_default, true);
  assert.equal(byId.file_tool.auto_default, false, 'file tool stays opt-in');
  assert.equal(byId.table_tool.auto_default, false, 'table tool stays opt-in');
  assert.equal(byId.legacy_src.auto_default, false, 'legacy source stays opt-in');
  assert.deepEqual(lineDefaultSourceIds({ user: USER, lineId: LINE }), ['win_tool', 'win_tool_b']);

  // A tool with a required custom parameter is never auto-injected.
  service.createLineTool(USER, LINE, baseTool({
    tool_id: 'required_param_tool', name: '必填参数工具', description: '带必填参数',
    params: [...baseTool().params, { name: 'line', in: 'query', type: 'string', required: true, description: '产线' }],
  }));
  assert.equal(listDataSources({ user: USER }).find((s) => s.source_id === 'required_param_tool').auto_default, false);
  assert.deepEqual(lineDefaultSourceIds({ user: USER, lineId: LINE }), ['win_tool', 'win_tool_b']);
  service.deleteLineTool(USER, LINE, 'required_param_tool');

  // Two defaultable line tools -> one composite input folder, both pulls audited.
  const multi = await call('POST', '/api/diagnosis/start', {
    harness: 'mock', sceneName: 'line_default_multi', lineId: LINE, analysisIntent: 'stability-report', sourceRange: { hours: 2 },
    knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
  });
  assert.equal(multi.status, 200, JSON.stringify(multi.json));
  assert.equal(multi.json.data.source_default, true);
  assert.deepEqual(multi.json.data.source_default_ids, ['win_tool', 'win_tool_b']);
  assert.equal(multi.json.data.source_pulls?.length, 2);
  assert.equal(multi.json.data.source_pull?.tool_id, 'win_tool');
  const multiRun = db.prepare('SELECT data_path, analysis_intent, line_id FROM diagnostic_runs WHERE run_id = ?').get(multi.json.data.runId);
  assert.equal(multiRun.line_id, LINE);
  assert.equal(multiRun.analysis_intent, 'stability-report');
  assert.match(multiRun.data_path, new RegExp(`^${TEST_DATA_DIR}/ingest-win_tool-u${USER.id}/c_[0-9a-f]{20}$`));
  const multiDir = join(PROJECT_ROOT, multiRun.data_path);
  assert.equal(readdirSync(multiDir).filter((f) => f.endsWith('.csv')).length, 2);
  assert.ok(existsSync(join(multiDir, 'sources.json')));
  const multiAudits = db.prepare('SELECT tool_id, purpose, run_id, ok FROM line_api_calls WHERE run_id = ? ORDER BY rowid').all(multi.json.data.runId);
  assert.equal(multiAudits.length, 2);
  assert.ok(multiAudits.every((a) => a.purpose === 'prepull' && a.ok === 1 && a.run_id === multi.json.data.runId));

  // Line-level toggle: disabling one bound tool narrows the default set to the other (single bundle).
  service.updateLineTool(USER, LINE, 'win_tool_b', { enabled: false });
  try {
    assert.deepEqual(lineDefaultSourceIds({ user: USER, lineId: LINE }), ['win_tool']);
    const single = await call('POST', '/api/diagnosis/start', {
      harness: 'mock', sceneName: 'line_default_single', lineId: LINE, analysisIntent: 'deep-diagnosis', sourceRange: { hours: 2 },
      knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
    });
    assert.equal(single.status, 200, JSON.stringify(single.json));
    assert.equal(single.json.data.source_default, true);
    assert.deepEqual(single.json.data.source_default_ids, ['win_tool']);
    assert.equal(single.json.data.source_pull?.tool_id, 'win_tool');
    assert.equal(single.json.data.source_pulls, undefined);
    assert.match(db.prepare('SELECT data_path FROM diagnostic_runs WHERE run_id = ?').get(single.json.data.runId).data_path,
      new RegExp(`^${TEST_DATA_DIR}/ingest-win_tool-u${USER.id}/c_[0-9a-f]+$`));
  } finally {
    service.updateLineTool(USER, LINE, 'win_tool_b', { enabled: true });
  }

  // Per-task explicit subset overrides the default (turning a tool off for this run only).
  const subset = await call('POST', '/api/diagnosis/start', {
    harness: 'mock', sceneName: 'line_default_subset', lineId: LINE, analysisIntent: 'stability-report',
    sourceIds: ['win_tool_b'], sourceRange: { hours: 2 },
    knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
  });
  assert.equal(subset.status, 200, JSON.stringify(subset.json));
  assert.equal(subset.json.data.source_default, undefined);
  assert.equal(subset.json.data.source_pull?.tool_id, 'win_tool_b');
  assert.equal(subset.json.data.source_pulls, undefined);

  // Explicit local data wins over the line default (no implicit pull).
  mkdirSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true });
  writeFileSync(join(PROJECT_ROOT, TEST_DATA_DIR, 'local.csv'), 'time,temp_C\n2026-12-01T00:00:00Z,180\n2026-12-01T00:01:00Z,181\n');
  const local = await call('POST', '/api/diagnosis/start', {
    harness: 'mock', sceneName: 'line_default_local', lineId: LINE, dataPath: `${TEST_DATA_DIR}/local.csv`,
    knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
  });
  assert.equal(local.status, 200, JSON.stringify(local.json));
  assert.equal(local.json.data.source_default, undefined);
  assert.equal(runRow(local.json.data.runId).data_path, `${TEST_DATA_DIR}/local.csv`);

  // External /v1/analyze: lineId only -> default sources, source_default flag, default intent online-diagnosis.
  const ext = await call('POST', '/api/external/v1/analyze', {
    lineId: LINE, harness: 'mock', question: 'line default external drive',
    knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
  });
  assert.equal(ext.status, 202, JSON.stringify(ext.json));
  assert.equal(ext.json.data.source_default, true);
  assert.deepEqual(ext.json.data.source_default_ids, ['win_tool', 'win_tool_b']);
  assert.equal(ext.json.data.source_pulls?.length, 2);
  const extRunId = ext.json.data.run_id;
  const extRun = db.prepare('SELECT run_id, line_id, analysis_intent, data_path, status FROM diagnostic_runs WHERE run_id = ?').get(extRunId);
  assert.equal(extRun.line_id, LINE);
  assert.equal(extRun.analysis_intent, 'online-diagnosis');
  assert.match(extRun.data_path, new RegExp(`^${TEST_DATA_DIR}/ingest-win_tool-u${USER.id}/c_[0-9a-f]{20}$`));
  const { getRunStatus } = await import('../src/services/diagnosis.service.mjs');
  const deadline = Date.now() + 10_000;
  let status = null;
  while (Date.now() < deadline) {
    status = getRunStatus(extRunId, USER)?.status;
    if (['completed', 'failed', 'stopped'].includes(status)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(['completed', 'failed'].includes(status), `external line-default run finished (${status})`);
});
