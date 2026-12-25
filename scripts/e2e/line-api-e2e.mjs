#!/usr/bin/env node
// Line-API tools end-to-end acceptance — a REAL second backend instance on an
// ephemeral port with an isolated database, data dir, ingest root and run
// workspace, talking to the loopback fake plant API (test/fixtures).
//
// Covers: startup wiring (migration v19, sweeper, health), session vs API-token
// permissions, tool create → test call → formal pull → cache summary/sweep,
// console pre-pull start + execute on a mock run (bundle folder as run input),
// typed pull failure on start, and the external /v1/data/{tools,pull} surface.
//
// Usage: node scripts/e2e/line-api-e2e.mjs
// Env:   E2E_KEEP=1  keep the temp directory (printed) for inspection.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakePlantApi } from '../../app/backend/test/fixtures/fake-plant-api.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..', '..');
const ENTRY = join(HERE, 'line-api-e2e-entry.mjs');
const TMP_NAME = `.tmp-line-api-e2e-${process.pid}`;
const TMP = join(PROJECT_ROOT, TMP_NAME);
mkdirSync(join(TMP, 'data'), { recursive: true });
mkdirSync(join(TMP, 'ingest'), { recursive: true });
mkdirSync(join(TMP, 'workspace'), { recursive: true });

let failures = 0;
let passes = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${String(detail).slice(0, 240)}` : ''}`);
  if (ok) passes += 1; else failures += 1;
}

function freePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolvePort(port));
    });
  });
}

const PLANT_TOKEN = 'e2e-plant-secret';
const plant = await startFakePlantApi({ token: PLANT_TOKEN, slowMs: 600 });
const port = await freePort();
const baseUrl = `http://127.0.0.1:${port}`;

const logs = [];
const child = spawn(process.execPath, [ENTRY], {
  cwd: join(PROJECT_ROOT, 'app', 'backend'),
  env: {
    ...process.env,
    SERVER_PORT: String(port),
    DATABASE_PATH: join(TMP, 'e2e.sqlite'),
    DATA_DIR: `${TMP_NAME}/data`,
    E2E_INGEST_ROOT: `${TMP_NAME}/ingest`,
    E2E_WORKSPACE: `${TMP_NAME}/workspace`,
    LINE_API_E2E_TOKEN: PLANT_TOKEN,
    ENGINE_CLOSE_RUN_DELAY: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (chunk) => logs.push(String(chunk)));
child.stderr.on('data', (chunk) => logs.push(String(chunk)));
const childExit = new Promise((resolveExit) => child.once('exit', (code, signal) => resolveExit({ code, signal })));

async function call(method, path, body, { token = '' } = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function waitFor(what, fn, { timeoutMs = 20000, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    try { last = await fn(); } catch (err) { last = err; }
    if (last && last.done) return last.value;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`timeout waiting for ${what} (last: ${JSON.stringify(last)?.slice(0, 300)})`);
}

try {
  // ── 1. backend up ──
  const health = await waitFor('backend health', async () => {
    if (child.exitCode !== null) return { done: true, value: { exited: true } };
    const res = await call('GET', '/api/health');
    return { done: res.status === 200, value: res };
  }, { timeoutMs: 30000, intervalMs: 250 });
  check('backend instance started on the ephemeral port', health.status === 200 && !health.json?.exited, `port ${port}`);
  check('health reports the lineApi check', typeof health.json?.checks?.lineApi === 'object' && health.json.checks.lineApi.enabled === true,
    JSON.stringify(health.json?.checks?.lineApi));

  // ── 2. auth ──
  const reg = await call('POST', '/api/auth/register', { username: 'e2e_lineapi', password: 'E2e-LineApi-2026' });
  check('register returns a session token', reg.status === 200 && typeof reg.json?.data?.session_token === 'string', reg.status);
  const session = reg.json?.data?.session_token || '';
  const me = await call('GET', '/api/auth/me', undefined, { token: session });
  check('session token authenticates as session (auth_type=session)', me.status === 200 && me.json?.data?.auth_type === 'session', JSON.stringify(me.json?.data).slice(0, 120));

  // ── 3. line ──
  const createdLine = await call('POST', '/api/lines', { name: 'E2E 产线' }, { token: session });
  const lineId = createdLine.json?.data?.line_id || '';
  check('production line created (creator is manage)', createdLine.status === 201 && !!lineId, lineId);

  // ── 4. tool create ──
  const contract = {
    tool_id: 'e2e_trend',
    name: 'E2E 纵拉趋势',
    description: '纵拉段温度与压力趋势（分钟级），用于 e2e 验收',
    request: {
      method: 'POST',
      url: `${plant.url}/api/trend`,
      auth: { type: 'bearer', token_ref: 'env:LINE_API_E2E_TOKEN' },
      body: { encoding: 'json' },
    },
    params: [
      { name: 'beginTime', in: 'body', type: 'datetime', template: '{{start}}', format: 'YYYY-MM-DD HH:mm:ss' },
      { name: 'endTime', in: 'body', type: 'datetime', template: '{{end}}', format: 'YYYY-MM-DD HH:mm:ss' },
      { name: 'tag', in: 'query', type: 'string', required: false, description: '位号过滤' },
    ],
    time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 1 },
    response: { kind: 'auto', encoding: 'auto', time_column: 'time' },
    dataset: { default_intent: 'quick-screen', sample_interval_s: 60, min_rows: 2, timezone: 'Asia/Shanghai' },
  };
  const created = await call('POST', `/api/lines/${lineId}/api-tools`, contract, { token: session });
  check('tool created through the console API (201)', created.status === 201 && created.json?.data?.tool_id === 'e2e_trend',
    JSON.stringify(created.json).slice(0, 180));
  const listed = await call('GET', `/api/lines/${lineId}/api-tools`, undefined, { token: session });
  check('tool appears in the line list with credential state only',
    listed.status === 200 && listed.json?.data?.some((tool) => tool.tool_id === 'e2e_trend' && tool.auth_state?.[0]?.ref === 'env:LINE_API_E2E_TOKEN')
      && !JSON.stringify(listed.json).includes(PLANT_TOKEN));

  // ── 5. test call (real request, no landing) ──
  const testCall = await call('POST', `/api/lines/${lineId}/api-tools/e2e_trend/test`, { range: { hours: 2 } }, { token: session });
  const t = testCall.json?.data || {};
  // A 2h window at the fixture's 1/min cadence = 120 rows.
  check('test call makes the real request and lands nothing',
    testCall.status === 200 && t.ok === true && t.test === true && t.rows === 120 && t.data_path === null && t.preview?.rows?.length > 0,
    JSON.stringify({ code: t.code, rows: t.rows, data_path: t.data_path }).slice(0, 160));
  const trendCall = plant.state.calls.filter((entry) => entry.url === '/api/trend').at(-1);
  check('plant received the authenticated JSON window request',
    trendCall?.headers?.authorization === `Bearer ${PLANT_TOKEN}` && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trendCall?.body?.beginTime || '')
      && trendCall?.body?.endTime > trendCall?.body?.beginTime && trendCall?.headers?.['content-type']?.includes('application/json'),
    JSON.stringify(trendCall?.body));

  // ── 6. formal pull + cache ──
  const pulled = await call('POST', `/api/lines/${lineId}/api-tools/e2e_trend/pull`, { range: { hours: 2 } }, { token: session });
  const p = pulled.json?.data || {};
  check('formal pull lands the CSV in the cache with sidecars',
    pulled.status === 201 && p.ok === true && p.landing === 'cache' && p.rows === 120
      && p.data_path?.startsWith(`${TMP_NAME}/ingest/ingest-e2e_trend-u`) && existsSync(join(PROJECT_ROOT, p.data_path))
      && existsSync(join(PROJECT_ROOT, p.context_path)) && existsSync(join(PROJECT_ROOT, p.manifest_path)),
    p.data_path);
  const csvLines = p.data_path ? readFileSync(join(PROJECT_ROOT, p.data_path), 'utf8').trim().split('\n') : [];
  check('landed CSV is normalized (UTF-8, comma, ISO time column)', csvLines[0] === 'time,temp_C,pressure_bar' && csvLines.length === 121, csvLines[1]);

  const cache = await call('GET', `/api/lines/${lineId}/api-tools/cache`, undefined, { token: session });
  const item = cache.json?.data?.items?.find((entry) => entry.source_id === 'e2e_trend');
  check('cache summary lists the tool folder with the policy', cache.status === 200 && item?.files === 3 && cache.json?.data?.policy?.window_retention_days === 7,
    JSON.stringify(item));
  const sweepDry = await call('POST', `/api/lines/${lineId}/api-tools/cache/sweep`, { dry_run: true, before_days: 0 }, { token: session });
  check('cache sweep dry-run previews removal without deleting',
    sweepDry.status === 200 && sweepDry.json?.data?.dry_run === true && sweepDry.json.data.removed_files >= 3
      && existsSync(join(PROJECT_ROOT, p.data_path)),
    JSON.stringify(sweepDry.json?.data));

  // ── 7. console pre-pull start → run on the one-dataset bundle ──
  const startRes = await call('POST', '/api/diagnosis/start', {
    harness: 'mock',
    sceneName: 'e2e_lineapi',
    analysisIntent: 'quick-screen',
    sourceId: 'e2e_trend',
    sourceRange: { hours: 2 },
    lineId,
    knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
    userQuestion: 'e2e prepull start',
  }, { token: session });
  const runId = startRes.json?.data?.runId;
  const sp = startRes.json?.data?.source_pull;
  check('console start pre-pulls and starts on the one-dataset bundle',
    startRes.status === 200 && !!runId && sp?.tool_id === 'e2e_trend' && sp?.rows === 120
      && sp?.format === 'csv' && /\/c_[0-9a-f]+\/e2e_trend-.+\.csv$/.test(sp?.data_path || ''),
    JSON.stringify(sp).slice(0, 200));
  if (sp?.data_path) {
    const bundleDir = join(PROJECT_ROOT, sp.data_path.replace(/\/[^/]+$/, ''));
    const bundleFiles = readdirSync(bundleDir).sort();
    check('bundle folder holds exactly the dataset and its sidecars',
      bundleFiles.length === 3 && bundleFiles.some((name) => name.endsWith('.csv'))
        && bundleFiles.some((name) => name.endsWith('.report_context.json')) && bundleFiles.some((name) => name.endsWith('.manifest.json')),
      bundleFiles.join(', '));
  }
  const executed = await call('POST', `/api/diagnosis/execute/${runId}`, {}, { token: session });
  check('pre-pulled run executes (mock harness)', executed.status === 200, JSON.stringify(executed.json).slice(0, 160));
  const finalStatus = await waitFor('mock run terminal state', async () => {
    const res = await call('GET', `/api/diagnosis/status/${runId}`, undefined, { token: session });
    const status = res.json?.data?.status;
    return { done: ['completed', 'failed', 'stopped', 'interrupted'].includes(status), value: { status, run: res.json?.data } };
  }, { timeoutMs: 30000 });
  const runRow = finalStatus.run || {};
  check('run completed with the dataset folder as its input',
    finalStatus.status === 'completed' && String(runRow.data_path || '').startsWith(`${TMP_NAME}/ingest/ingest-e2e_trend-u`)
      && String(runRow.data_path || '').includes('/c_'),
    `status=${finalStatus.status} data_path=${runRow.data_path}`);

  // ── 8. a refused pull fails the start with the typed error and creates no run ──
  const badStart = await call('POST', '/api/diagnosis/start', {
    harness: 'mock', sceneName: 'e2e_lineapi_fail', sourceId: 'nope_tool', lineId,
    knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
  }, { token: session });
  check('start with an unknown source is refused (404 DATA_SOURCE_UNKNOWN) without creating a run',
    badStart.status === 404 && badStart.json?.code === 'DATA_SOURCE_UNKNOWN',
    JSON.stringify(badStart.json).slice(0, 160));

  // ── 9. external API: API token reads tools and pulls, but cannot configure ──
  const tokenRes = await call('POST', '/api/auth/tokens', { name: 'e2e api token' }, { token: session });
  const apiToken = tokenRes.json?.data?.token || '';
  check('API token created', tokenRes.status === 200 && apiToken.startsWith('idd_'));
  const extTools = await call('GET', '/api/external/v1/data/tools', undefined, { token: apiToken });
  check('external /v1/data/tools lists the registered tool',
    extTools.status === 200 && extTools.json?.data?.tools?.some((tool) => tool.source_id === 'e2e_trend'), JSON.stringify(extTools.json).slice(0, 160));
  const extPull = await call('POST', '/api/external/v1/data/pull', { sourceId: 'e2e_trend', range: { hours: 1 } }, { token: apiToken });
  check('external /v1/data/pull fetches a window with the API token',
    extPull.status === 201 && extPull.json?.data?.ok === true && existsSync(join(PROJECT_ROOT, extPull.json?.data?.data_path || '')),
    extPull.json?.data?.data_path);
  const tokenCreate = await call('POST', `/api/lines/${lineId}/api-tools`, { ...contract, tool_id: 'e2e_denied' }, { token: apiToken });
  check('an API token cannot reconfigure tools (403 HUMAN_SESSION_REQUIRED)',
    tokenCreate.status === 403 && tokenCreate.json?.code === 'HUMAN_SESSION_REQUIRED', JSON.stringify(tokenCreate.json).slice(0, 120));
  const extSources = await call('GET', '/api/external/v1/data/sources', undefined, { token: apiToken });
  check('external /v1/data/sources includes the line-bound tool for its member',
    extSources.status === 200 && extSources.json?.data?.sources?.some((source) => source.source_id === 'e2e_trend'), extSources.status);
} catch (err) {
  failures += 1;
  console.log(`FAIL  e2e aborted: ${err?.message || err}`);
} finally {
  // ── shutdown + cleanup ──
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    await Promise.race([childExit, new Promise((r) => setTimeout(r, 15000))]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  await plant.close();
  if (process.env.E2E_KEEP === '1') {
    console.log(`kept temp dir: ${TMP}`);
  } else {
    rmSync(TMP, { recursive: true, force: true });
  }
}

console.log(`\nline-api E2E: ${passes} passed, ${failures} failed`);
if (failures) {
  console.log('--- backend log tail ---');
  console.log(logs.join('').split('\n').slice(-40).join('\n'));
}
process.exit(failures ? 1 : 0);
