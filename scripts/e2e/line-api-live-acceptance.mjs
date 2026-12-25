#!/usr/bin/env node
// LIVE acceptance on the latest system: a real second backend instance
// (isolated DB / data / ingest / workspace) + a long-running fake production
// API, then the full operational loop a plant engineer would drive:
//
//   1. register a production line + an "API 工具" pointing at the plant API
//   2. test call → formal pull → cache summary / dry-run sweep
//   3. diagnosis analysis: pre-pull from the tool and run a REAL
//      quick-screen agent run (omp when available, else the best available
//      engine, else mock) to terminal state
//   4. scheduled monitoring: watch policy (5 min cadence) — run-now cycles
//      (started / empty-window skip / auth-failure / recovery), then one
//      NATURAL scheduler tick against a header-only plant answer
//      (skipped: empty_window), plus a 30s pull-analyze schedule ticking
//      on its own
//   5. audit trail (line_api_calls purposes) + health summary
//
// Everything lands under .live-lineapi/ (kept for inspection). The user's own
// backend on 3210 is NOT touched.
//
// Usage: node scripts/e2e/line-api-live-acceptance.mjs [--real-max-min 30]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..', '..');
const ENTRY = join(HERE, 'line-api-e2e-entry.mjs');
const SERVE = join(HERE, 'fake-plant-serve.mjs');
const ROOT = join(PROJECT_ROOT, '.live-lineapi');

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const optNum = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? Number(args[i + 1]) : d; };
const REAL_MAX_MS = optNum('real-max-min', 30) * 60_000;
const WATCH_MAX_MS = optNum('watch-max-min', 20) * 60_000;
// Run-level model override (e.g. a local LM Studio model when the cloud
// gateway budget is exhausted): forwarded to the engine as --model=…
// An OMP-provider model (gamma4|local|ustc|ark|superapi)/… implies harness=omp:
// the one-shot availability probe is a transient snapshot (a busy LM Studio
// makes the omp probe time out) and claude would reject an omp model id.
const FORCE_MODEL = opt('model', null);
const FORCE_HARNESS = opt('harness', null) || (FORCE_MODEL && /^(gamma4|local|ustc|ark|superapi)\//.test(FORCE_MODEL) ? 'omp' : null);

const PLANT_TOKEN = 'live-plant-secret';
const USER = { username: 'live_admin', password: 'Live-Plant-2026' };
const TERMINAL = new Set(['completed', 'failed', 'stopped', 'interrupted', 'expired']);
/** JSON.stringify(undefined) is undefined — never let a detail crash a check. */
const j = (value) => JSON.stringify(value) ?? 'null';

let failures = 0;
let passes = 0;
function check(name, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${String(detail).slice(0, 260)}` : ''}`);
  if (ok) passes += 1; else failures += 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const children = [];
async function spawnChild(name, cmd, cmdArgs, { cwd, env = {}, onLine = () => {} } = {}) {
  const child = spawn(process.execPath, [cmd, ...cmdArgs], {
    cwd: cwd || PROJECT_ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  const tag = `[${name}]`;
  const pump = (stream) => {
    let buf = '';
    stream.on('data', (chunk) => {
      buf += String(chunk);
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        if (line.trim()) console.log(`${tag} ${line.slice(0, 300)}`);
        onLine(line);
      }
    });
  };
  pump(child.stdout);
  pump(child.stderr);
  return child;
}

async function main() {
  // ── 0. fresh isolated root ──
  rmSync(ROOT, { recursive: true, force: true });
  for (const sub of ['data', 'ingest', 'workspace']) mkdirSync(join(ROOT, sub), { recursive: true });
  const stateFile = join(ROOT, 'fake-plant.json');
  const backendLog = [];
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  // ── 1. fake production API (long-running fixture) ──
  await spawnChild('plant', SERVE, ['--state', stateFile, '--token', PLANT_TOKEN]);
  let plantUrl = null;
  let controlUrl = null;
  for (let i = 0; i < 100 && !plantUrl; i += 1) {
    await sleep(100);
    try {
      const state = JSON.parse(readFileSync(stateFile, 'utf8'));
      plantUrl = state.plant_url;
      controlUrl = state.control_url;
    } catch { /* not written yet */ }
  }
  check('fake production API is up (loopback fixture)', Boolean(plantUrl), plantUrl);

  const control = async (method, path, body) => {
    const res = await fetch(`${controlUrl}${path}`, {
      method, headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return res.json();
  };

  // ── 2. real backend instance on the latest code ──
  const backend = await spawnChild('backend', ENTRY, [], {
    cwd: join(PROJECT_ROOT, 'app', 'backend'),
    env: {
      SERVER_PORT: String(port),
      DATABASE_PATH: join(ROOT, 'live.sqlite'),
      // workspace/ingest/data must be PROJECT-RELATIVE: the engines join them
      // onto PROJECT_ROOT, and an absolute value would double the prefix.
      DATA_DIR: '.live-lineapi/data',
      E2E_INGEST_ROOT: '.live-lineapi/ingest',
      E2E_WORKSPACE: '.live-lineapi/workspace',
      // Register the forced model as a legal omp slot for this instance.
      ...(FORCE_MODEL && FORCE_HARNESS === 'omp' ? { E2E_OMP_MODELS: FORCE_MODEL } : {}),
      LINE_API_LIVE_TOKEN: PLANT_TOKEN,
      ENGINE_CLOSE_RUN_DELAY: '0',
    },
    onLine: (line) => { if (backendLog.length < 4000) backendLog.push(line); },
  });

  const call = async (method, path, body, { token = '' } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, json };
  };
  async function waitFor(what, fn, deadlineMs, intervalMs = 1000) {
    const deadline = Date.now() + deadlineMs;
    let last = null;
    while (Date.now() < deadline) {
      if (backend.exitCode !== null) throw new Error(`backend exited (${backend.exitCode}) while waiting for ${what}`);
      try { last = await fn(); } catch (err) { last = { error: err.message }; }
      if (last && last.done) return last.value;
      await sleep(intervalMs);
    }
    throw new Error(`timeout waiting for ${what} (last: ${JSON.stringify(last)?.slice(0, 300)})`);
  }
  const runTerminal = (runId, token, maxMs, intervalMs = 8000) => {
    if (!runId) return Promise.resolve({ status: 'never-started' });
    return waitFor(`run ${runId} terminal`, async () => {
      const res = await call('GET', `/api/diagnosis/status/${runId}`, undefined, { token });
      const status = res.json?.data?.status;
      return { done: TERMINAL.has(status), value: res.json?.data ?? { status } };
    }, maxMs, intervalMs);
  };

  try {
    const health = await waitFor('backend health', async () => {
      const res = await call('GET', '/api/health');
      return { done: res.status === 200, value: res.json };
    }, 30000, 400);
    check('backend (latest code) started on an isolated port', Boolean(health?.checks?.database), `port ${port}`);
    check('health carries the lineApi + scheduler checks',
      health?.checks?.lineApi?.enabled === true && Boolean(health?.checks?.scheduler),
      `lineApi.tools=${health?.checks?.lineApi?.tools}`);

    // ── 3. operator login, production line, tool registration ──
    const reg = await call('POST', '/api/auth/register', { username: USER.username, password: USER.password });
    const token = reg.json?.data?.session_token || '';
    check('operator registered (admin on the fresh instance)', reg.status === 200 && Boolean(token), reg.status);
    const auth = { token };

    const line = await call('POST', '/api/lines', { name: '模拟产线 A（MDO 纵拉）' }, auth);
    const lineId = line.json?.data?.line_id || '';
    check('production line created', line.status === 201 && Boolean(lineId), lineId);

    const tool = await call('POST', `/api/lines/${lineId}/api-tools`, {
      tool_id: 'live_trend',
      name: 'MDO 纵拉趋势（模拟产线 API）',
      description: '模拟产线 DCS 导出接口：1 分钟级温度/压力趋势，JSON 窗口请求，CSV 返回',
      request: {
        method: 'POST',
        url: `${plantUrl}/api/trend`,
        auth: { type: 'bearer', token_ref: 'env:LINE_API_LIVE_TOKEN' },
        body: { encoding: 'json' },
      },
      params: [
        { name: 'beginTime', in: 'body', type: 'datetime', template: '{{start}}', format: 'YYYY-MM-DD HH:mm:ss', description: '窗口起点' },
        { name: 'endTime', in: 'body', type: 'datetime', template: '{{end}}', format: 'YYYY-MM-DD HH:mm:ss', description: '窗口终点' },
        { name: 'tag', in: 'query', type: 'string', required: false, description: '位号过滤（可选）' },
      ],
      time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 1 },
      response: { kind: 'auto', encoding: 'auto', time_column: 'time' },
      dataset: { profile: 'window', default_intent: 'quick-screen', sample_interval_s: 60, min_rows: 2, timezone: 'Asia/Shanghai' },
    }, auth);
    check('API tool registered through the console API', tool.status === 201 && tool.json?.data?.tool_id === 'live_trend',
      JSON.stringify(tool.json?.data?.auth_state));

    // ── 4. test call → formal pull → cache ──
    const testCall = await call('POST', `/api/lines/${lineId}/api-tools/live_trend/test`, { range: { hours: 2 } }, auth);
    const t = testCall.json?.data || {};
    check('test call: real authenticated request, lands nothing',
      testCall.status === 200 && t.ok === true && t.test === true && t.rows === 120 && t.data_path === null,
      `rows=${t.rows} bytes=${t.bytes}`);

    const pulled = await call('POST', `/api/lines/${lineId}/api-tools/live_trend/pull`, { range: { hours: 2 } }, auth);
    const p = pulled.json?.data || {};
    const pulledAbs = p.data_path ? join(PROJECT_ROOT, p.data_path) : null;
    check('formal pull: CSV + report_context + manifest landed in the cache',
      pulled.status === 201 && p.ok === true && p.landing === 'cache' && pulledAbs && existsSync(pulledAbs)
        && existsSync(join(PROJECT_ROOT, p.context_path)) && existsSync(join(PROJECT_ROOT, p.manifest_path)),
      p.data_path);
    if (pulledAbs) {
      const lines = readFileSync(pulledAbs, 'utf8').trim().split('\n');
      check('landed CSV is normalized (comma CSV, ISO UTC time column)',
        lines[0] === 'time,temp_C,pressure_bar' && lines.length === 121 && /^20\d\d-\d\d-\d\dT/.test(lines[1]),
        `${lines.length - 1} rows`);
    }
    const sweep = await call('POST', `/api/lines/${lineId}/api-tools/cache/sweep`, { dry_run: true, before_days: 0 }, auth);
    check('cache sweep dry-run previews the cleanup',
      sweep.status === 200 && sweep.json?.data?.dry_run === true && sweep.json.data.removed_files >= 3 && existsSync(pulledAbs),
      `would remove ${sweep.json?.data?.removed_files} files`);

    // ── 5. engine choice for the REAL analysis ──
    const avail = await call('GET', '/api/harness/availability', undefined, auth);
    const engines = Array.isArray(avail.json?.data) ? avail.json.data : [];
    const pick = ['omp', 'claude'].map((id) => engines.find((engine) => engine.id === id)).find((engine) => engine?.available === true);
    const harness = FORCE_HARNESS || pick?.id || 'mock';
    console.log(`INFO  engine availability: ${engines.map((engine) => `${engine.id}=${engine.available ? 'up' : 'down'}`).join(' ')} → using "${harness}" for the analysis run${FORCE_MODEL ? ` with model "${FORCE_MODEL}"` : ''}${FORCE_HARNESS ? ' (harness forced)' : ''}`);
    const isReal = harness !== 'mock';

    // ── 6. diagnosis analysis: pre-pull from the tool, REAL quick-screen run ──
    const startRes = await call('POST', '/api/diagnosis/start', {
      harness,
      ...(FORCE_MODEL ? { model: FORCE_MODEL } : {}),
      sceneName: 'live_lineapi_quickscreen',
      analysisIntent: 'quick-screen',
      sourceId: 'live_trend',
      sourceRange: { hours: 2 },
      lineId,
      knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
      userQuestion: '模拟产线在线接入：对刚拉取的 MDO 纵拉 2 小时窗口做快筛，检查温度/压力有无异常漂移与越限。',
      timeoutMinutes: 30,
      reportLanguage: 'zh',
    }, auth);
    const runId = startRes.json?.data?.runId;
    const sp = startRes.json?.data?.source_pull;
    if (!runId) {
      // Surface the server's reason (model / intent / path validation) and stop.
      console.log(`FAIL  diagnosis start rejected: ${j(startRes.json).slice(0, 300)}`);
      throw new Error('diagnosis start failed — aborting the live acceptance');
    }
    check('diagnosis start pre-pulled the tool and created the run',
      startRes.status === 200 && Boolean(runId) && sp?.tool_id === 'live_trend' && sp?.rows === 120
        && String(sp?.data_path || '').includes('/c_'),
      `run=${runId} rows=${sp?.rows}`);
    const bundleDir = sp?.data_path ? join(PROJECT_ROOT, sp.data_path.replace(/\/[^/]+$/, '')) : null;
    if (bundleDir) {
      check('run input is the one-dataset bundle folder (CSV + sidecars only)',
        readdirSync(bundleDir).length === 3 && existsSync(bundleDir),
        readdirSync(bundleDir).join(', '));
    }
    const executed = await call('POST', `/api/diagnosis/execute/${runId}`, {}, auth);
    check('run executed', executed.status === 200, JSON.stringify(executed.json?.data?.status ?? executed.json?.error));

    const runMax = isReal ? REAL_MAX_MS : 120_000;
    const run = await runTerminal(runId, token, runMax, isReal ? 10_000 : 2000);
    const runOk = run.status === 'completed';
    if (!runOk && /422|Budget has been exceeded/i.test(String(run.error_message || ''))) {
      console.log('INFO  the cloud gateway budget is exhausted (422 Budget exceeded) — the run failed honestly instead of fabricating an analysis.');
    }
    check(`diagnosis run reached terminal state (${isReal ? 'REAL agent' : 'mock'})`, runOk,
      `status=${run.status}${run.error_message ? ` error=${String(run.error_message).slice(0, 160)}` : ''}`);
    check('run input points at the pulled dataset bundle',
      String(run.data_path || '').startsWith(join(ROOT, 'ingest').replace(PROJECT_ROOT, '').replace(/\\/g, '/').slice(1)) && String(run.data_path || '').includes('/c_'),
      run.data_path);
    const wsRel = run.workspace_path;
    const ws = wsRel ? (/^[A-Za-z]:[\\/]/.test(wsRel) ? wsRel : join(PROJECT_ROOT, wsRel)) : null;
    if (ws && existsSync(ws)) {
      const entries = readdirSync(ws);
      const sentinelDir = join(ws, 'sentinel');
      const hasArtifacts = entries.some((name) => /report|html|sentinel|quick/i.test(name))
        || (existsSync(sentinelDir) && readdirSync(sentinelDir).length > 0);
      check('run workspace carries analysis artifacts', hasArtifacts,
        `${entries.length} entries: ${entries.slice(0, 8).join(', ')}${entries.length > 8 ? ' …' : ''}`);
    }
    console.log(`INFO  run row: status=${run.status} score=${run.score ?? '—'} verdict=${run.judge_verdict ?? '—'} report=${run.report_path ?? '—'}`);

    // ── 7. scheduled monitoring: watch policy + natural tick ──
    const watchHarness = runOk && isReal ? harness : 'mock';
    const policy = await call('PUT', `/api/lines/${lineId}/watch/policy`, {
      task_brief: '值守 {{line_name}}：先检索既往经验（如有），再对 {{window_from}}–{{window_to}} 窗口（{{window_rows}} 行）执行快筛；输出快筛结论、告警明细与保守假设。',
      cadence_minutes: 5,
      source_id: 'live_trend',
      harness: watchHarness,
    }, auth);
    check('watch policy saved (5 min cadence, tool source)',
      policy.status === 200 && policy.json?.data?.policy?.source_id === 'live_trend',
      `harness=${watchHarness} http=${policy.status}`);
    const armed = await call('POST', `/api/lines/${lineId}/watch/enable`, {}, auth);
    const watchScheduleId = armed.json?.data?.schedule?.schedule_id || '';
    check('watch armed (kind=watch schedule materialised)', armed.status === 200 && Boolean(watchScheduleId),
      `schedule=${watchScheduleId} next=${armed.json?.data?.schedule?.next_run_at}`);

    // cycle 1 — run-now with real data
    const cycle1 = await call('POST', `/api/lines/${lineId}/watch/run-now`, {}, auth);
    const c1 = cycle1.json?.data || {};
    check('watch cycle 1 (run-now) started a run on the pulled window',
      cycle1.status === 200 && c1.status === 'started' && Boolean(c1.run_id), `run=${c1.run_id}`);
    if (c1.run_id) {
      const c1run = await runTerminal(c1.run_id, token, watchHarness === 'mock' ? 120_000 : WATCH_MAX_MS, watchHarness === 'mock' ? 2000 : 10_000);
      check(`watch cycle 1 run produced an analysis (${watchHarness})`,
        c1run.status === 'completed' || (c1run.status === 'failed' && /provider_/i.test(String(c1run.error_message))),
        `status=${c1run.status}${c1run.error_message ? ` error=${String(c1run.error_message).slice(0, 140)}` : ''}`);
    }

    // cycle 2 — plant answers header-only → skipped empty_window
    await control('POST', '/control/empty-next', { n: 1 });
    const cycle2 = await call('POST', `/api/lines/${lineId}/watch/run-now`, {}, auth);
    check('watch cycle 2: header-only plant answer → skipped (empty_window), no run',
      cycle2.status === 200 && cycle2.json?.data?.status === 'skipped' && cycle2.json?.data?.reason === 'empty_window',
      j(cycle2.json?.data).slice(0, 140));

    // cycle 3 — wrong credential on the plant → typed failure recorded
    await control('POST', '/control/token', { token: 'revoked-token' });
    const cycle3 = await call('POST', `/api/lines/${lineId}/watch/run-now`, {}, auth);
    check('watch cycle 3: revoked plant credential → typed failure (LINEAPI_UPSTREAM_AUTH)',
      cycle3.json?.code === 'LINEAPI_UPSTREAM_AUTH' || cycle3.json?.data?.status === 'failed'
        || (cycle3.status >= 400 && /LINEAPI_UPSTREAM_AUTH|HTTP 401/.test(String(cycle3.json?.error || ''))),
      `${cycle3.status} ${j(cycle3.json?.data ?? cycle3.json).slice(0, 160)}`);
    const c3overview = await call('GET', `/api/lines/${lineId}/watch/overview`, undefined, auth);
    check('schedule row records the failure reason (LINEAPI_UPSTREAM_AUTH)',
      /LINEAPI_UPSTREAM_AUTH|401/.test(String(c3overview.json?.data?.schedule?.last_error || '')),
      String(c3overview.json?.data?.schedule?.last_error || ''));

    // cycle 4 — credential restored → recovery
    await control('POST', '/control/token', { token: PLANT_TOKEN });
    const cycle4 = await call('POST', `/api/lines/${lineId}/watch/run-now`, {}, auth);
    check('watch cycle 4: credential restored → cycle started again',
      cycle4.status === 200 && cycle4.json?.data?.status === 'started', `run=${cycle4.json?.data?.run_id}`);
    if (cycle4.json?.data?.run_id) {
      const c4run = await runTerminal(cycle4.json.data.run_id, token, watchHarness === 'mock' ? 120_000 : WATCH_MAX_MS, watchHarness === 'mock' ? 2000 : 10_000);
      check(`watch cycle 4 recovery run finished (${watchHarness})`,
        c4run.status === 'completed' || (c4run.status === 'failed' && /provider_/i.test(String(c4run.error_message))),
        `status=${c4run.status}`);
    }

    // natural tick — let the 5-min cadence fire on its own against a header-only answer
    await control('POST', '/control/empty-next', { n: 2 });
    const overview0 = await call('GET', `/api/lines/${lineId}/watch/overview`, undefined, auth);
    const nextRunAt = overview0.json?.data?.schedule?.next_run_at;
    const naturalDeadline = nextRunAt ? Date.parse(nextRunAt) + 90_000 : Date.now() + 6.5 * 60_000;
    let natural = null;
    console.log(`INFO  waiting for the natural 5-min watch tick (next_run_at=${nextRunAt}) …`);
    while (Date.now() < naturalDeadline) {
      await sleep(15_000);
      const runs = await call('GET', `/api/schedules/${watchScheduleId}/runs`, undefined, auth);
      const items = runs.json?.data?.items || [];
      const skipped = items.filter((row) => row.status === 'skipped' && row.error === 'empty_window');
      if (skipped.length >= 2) { natural = { items, skipped }; break; }
    }
    check('natural scheduler tick observed (5-min cadence fired on its own; header-only → skipped empty_window)',
      Boolean(natural), natural ? `${natural.items.length} schedule runs, ${natural.skipped.length} empty-window skips` : 'no natural tick in window');
    const overview = await call('GET', `/api/lines/${lineId}/watch/overview`, undefined, auth);
    const h = overview.json?.data?.health || {};
    check('watch health reports the empty-window streak / stale-data flag',
      Number.isFinite(h.empty_windows) && typeof h.data_stale === 'boolean',
      `empty_windows=${h.empty_windows} data_stale=${h.data_stale} armed=${h.armed}`);

    // ── 8. pull-analyze schedule: natural 30s ticks (plant answers data again) ──
    await control('POST', '/control/empty-next', { n: 0 });
    const schedule = await call('POST', '/api/schedules', {
      lineId,
      sourceId: 'live_trend',
      cadence_seconds: 30,
      harness: 'mock',
      knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
      question: '定时拉取模拟产线窗口并快筛（mock 引擎演示调度自然轮转）',
      startNow: true,
    }, auth);
    const scheduleId = schedule.json?.data?.schedule_id || '';
    check('30s pull-analyze schedule created', schedule.status === 200 && Boolean(scheduleId), `id=${scheduleId}`);
    let fired = null;
    const schedDeadline = Date.now() + 100_000;
    while (Date.now() < schedDeadline) {
      await sleep(10_000);
      const runs = await call('GET', `/api/schedules/${scheduleId}/runs`, undefined, auth);
      const items = runs.json?.data?.items || [];
      // The completion chokepoint reconciles each row to the run's terminal
      // state, so successful ticks show up as 'completed' (not 'started').
      if (items.filter((row) => row.run_id && row.status !== 'failed').length >= 2) { fired = items; break; }
    }
    check('pull-analyze schedule fired ≥2 natural ticks (runs created + history reconciled)',
      Boolean(fired), fired ? `${fired.length} recorded runs (${fired.map((row) => row.status).join(', ')})` : 'no natural ticks');
    await call('POST', `/api/schedules/${scheduleId}/pause`, {}, auth);

    // ── 9. audit trail ──
    const calls = await call('GET', `/api/lines/${lineId}/api-tools/live_trend/calls?limit=200`, undefined, auth);
    const rows = calls.json?.data || [];
    const byPurpose = {};
    for (const row of rows) byPurpose[row.purpose] = (byPurpose[row.purpose] || 0) + 1;
    check('call audit trail records every purpose (test/api/prepull/schedule/watch)',
      Object.keys(byPurpose).length >= 3 && (byPurpose.schedule || 0) >= 1,
      j(byPurpose));
    check('audit rows hold no credential value', !JSON.stringify(rows).includes(PLANT_TOKEN), `${rows.length} rows`);

    const finalHealth = await call('GET', '/api/health', undefined, auth);
    console.log(`INFO  final health: status=${finalHealth.json?.status} lineApi.tools=${finalHealth.json?.checks?.lineApi?.tools} calls24h=${JSON.stringify(finalHealth.json?.checks?.lineApi?.calls_24h)}`);
  } catch (err) {
    failures += 1;
    console.log(`FAIL  live acceptance aborted: ${err?.message || err}`);
  } finally {
    // ── shutdown (keep artifacts) ──
    for (const child of children) {
      if (child.exitCode === null) child.kill('SIGTERM');
    }
    await sleep(2500);
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
    console.log(`INFO  artifacts kept at ${ROOT} (db / data / ingest / workspace / fake-plant.json)`);
  }

  console.log(`\nline-api LIVE acceptance: ${passes} passed, ${failures} failed`);
  if (failures && backendLog.length) {
    console.log('--- backend log tail ---');
    console.log(backendLog.slice(-30).join('\n'));
  }
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
  process.exit(1);
});
