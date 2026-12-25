#!/usr/bin/env node
// Round-6 live acceptance (2026-12-20) — external API workflow on the running
// backend (default http://localhost:3210, latest code). Zero model quota:
// the analysis launched here uses the deterministic `mock` harness; real
// skill runs are launched by acceptance-round6-live.mjs after quota refresh.
//
// Modes: api | watch | all
//   api   — auth/tokens → capabilities → line + line-API tool → test/pull/cache
//           → external /data → analyze(mock quick-screen) → task lifecycle
//           → results library + categories + review guards → error contract
//           → SSE → tenancy isolation.
//   watch — external watch policy → enable → run-now(mock) → session/overview
//           → duplicate-window skip → compact → disable.
//
// State is persisted under .runtime/acceptance/round6-20261220/state.json.
import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const BASE = process.env.ACCEPT_BASE || 'http://localhost:3210';
const USER = process.env.ACCEPT_USER || 'e2e_ontology';
const PASS = process.env.ACCEPT_PASS || 'E2e-Onto-2026!';
const OUT = process.env.ACCEPT_OUT || join(ROOT, '.runtime', 'acceptance', 'round6-20261220');
const STATE_FILE = join(OUT, 'state.json');
const MODE = process.argv[2] || 'all';
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const GIST = 'https://gist.githubusercontent.com/kingdol666/d4f495aeca3268ad8b3314d11ef45dac/raw/window-1.csv';
const TOOL_ID = process.env.ACCEPT_TOOL_ID || `r6_${STAMP}`; // tool ids are globally unique (== source_id)
const INTENTS = ['deep-diagnosis', 'quick-screen', 'online-diagnosis', 'stability-report', 'doe-analysis', 'experience-mining', 'optimizer-campaign', 'improvement-advisory'];

mkdirSync(OUT, { recursive: true });
const checks = [];
let state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : {};

function saveState() { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); }
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 500) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${String(detail).slice(0, 220)}` : ''}`);
  return Boolean(ok);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const j = (x, n = 200) => JSON.stringify(x)?.slice(0, n) ?? 'undefined';

async function call(method, path, body, { token = '', headers = {} } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

// analyze has a per-user 10/min rate limit: pace our own launches and back off on 429.
const analyzeHits = [];
async function analyzeGate() {
  for (;;) {
    const now = Date.now();
    while (analyzeHits.length && now - analyzeHits[0] > 61_000) analyzeHits.shift();
    if (analyzeHits.length < 6) { analyzeHits.push(now); return; }
    const waitMs = 61_000 - (now - analyzeHits[0]) + 1500;
    console.log(`INFO  analyze rate-limit gate: sleeping ${Math.ceil(waitMs / 1000)}s …`);
    await sleep(waitMs);
  }
}
async function analyzeCall(body, token) {
  let last = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await analyzeGate();
    last = await call('POST', '/api/external/v1/analyze', body, { token });
    if (last.status !== 429) return last;
    console.log('INFO  analyze answered 429 RATE_LIMITED — cooling down 45s …');
    await sleep(45_000);
  }
  return last;
}

async function waitRun(runId, token, maxMs = 120_000, intervalMs = 1500) {
  const deadline = Date.now() + maxMs;
  let last = null;
  while (Date.now() < deadline) {
    const r = await call('GET', `/api/diagnosis/status/${runId}`, undefined, { token });
    last = r.json?.data || null;
    if (last && ['completed', 'failed', 'stopped', 'cancelled'].includes(last.status)) return last;
    await sleep(intervalMs);
  }
  return last;
}

async function waitTask(taskId, token, maxMs = 120_000, intervalMs = 1500) {
  const deadline = Date.now() + maxMs;
  let last = null;
  while (Date.now() < deadline) {
    const r = await call('GET', `/api/external/v1/tasks/${taskId}`, undefined, { token });
    last = r.json?.data || null;
    if (last && ['completed', 'failed', 'stopped', 'cancelled', 'timeout'].includes(last.status)) return last;
    await sleep(intervalMs);
  }
  return last;
}

function fileInfo(p) { try { return statSync(p); } catch { return null; } }

// ───────────────────────────────────────────────────────────── api mode ──
async function runApi() {
  // 1. session login + API token
  const login = await call('POST', '/api/auth/login', { username: USER, password: PASS });
  const session = login.json?.data?.session_token || login.json?.data?.token || '';
  check('session login (human console user)', login.status === 200 && Boolean(session), `http=${login.status}`);

  const tok = await call('POST', '/api/auth/tokens', { name: `acceptance-round6-${STAMP}`, expires_in_days: 7 }, { token: session });
  const apiToken = tok.json?.data?.token || '';
  check('API token issued (idd_…, plaintext shown once)', Boolean(apiToken) && apiToken.startsWith('idd_'),
    `prefix=${tok.json?.data?.token_prefix}`);
  const me = await call('GET', '/api/auth/me', undefined, { token: apiToken });
  check('API token authenticates as api_token identity', me.status === 200 && me.json?.data?.auth_type === 'api_token'
    && me.json?.data?.user?.username === USER && Boolean(me.json?.data?.token_id), j(me.json?.data).slice(0, 150));
  state.session = session; state.apiToken = apiToken; saveState();

  // 2. capabilities
  const noAuth = await call('GET', '/api/external/v1/capabilities');
  check('missing token → 401 AUTH_REQUIRED', noAuth.status === 401 && noAuth.json?.code === 'AUTH_REQUIRED', `http=${noAuth.status} code=${noAuth.json?.code}`);
  const caps = await call('GET', '/api/external/v1/capabilities', undefined, { token: apiToken });
  const cd = caps.json?.data || {};
  const intentIds = (cd.intents || []).map((x) => x.intent);
  check('capabilities: 8 intents listed', caps.status === 200 && intentIds.length === 8 && INTENTS.every((i) => intentIds.includes(i)), intentIds.join(','));
  const hs = cd.harnesses || [];
  const hMap = Object.fromEntries(hs.map((h) => [h.id, h]));
  check('capabilities: 14 harnesses, mock+omp reachable',
    hs.length === 14 && Boolean(hMap.mock) && Boolean(hMap.omp),
    `count=${hs.length} mock.resume=${hMap.mock?.session_resume} omp.resume=${hMap.omp?.session_resume} omp.memory_tools=${hMap.omp?.memory_tools}`);
  check('capabilities: engine truth — mock/omp/claude can resume sessions; omp/claude carry memory tools',
    hMap.mock?.session_resume === true && hMap.omp?.session_resume === true && hMap.claude?.session_resume === true
      && hMap.omp?.memory_tools === true && hMap.claude?.memory_tools === true && hMap.codex?.memory_tools === true,
    `mock=${hMap.mock?.session_resume} omp=${hMap.omp?.session_resume} claude=${hMap.claude?.session_resume} codex.mem=${hMap.codex?.memory_tools}`);
  check('capabilities: every listed harness declares its supported intents',
    hs.every((h) => Array.isArray(h.supported_intents) && h.supported_intents.length > 0 && h.supported_intents.every((i) => intentIds.includes(i))),
    `omp=${j(hMap.omp?.supported_intents, 120)} pi.intents=${j(hMap.pi?.supported_intents, 120)}`);
  check('capabilities: results index + endpoints + watch surface declared',
    cd.results_index === true && (cd.results_endpoints || []).length === 3 && (cd.watch?.endpoints || []).length === 5
      && (cd.watch?.template_vars || []).length === 6 && (cd.watch?.events || []).length === 4,
    `watch.events=${j(cd.watch?.events)}`);

  // 3. production line + line API tool (from yaml config-only to UI/API registry)
  const lineName = `R6验收线-${STAMP}`;
  const lineRes = await call('POST', '/api/lines', { name: lineName }, { token: session });
  const lineId = lineRes.json?.data?.line_id || '';
  state.lineId = lineId; state.lineName = lineName; saveState();
  check('production line created (creator = manage)', lineRes.status === 201 && Boolean(lineId), lineId);
  const lines = await call('GET', '/api/lines', undefined, { token: session });
  check('line appears in caller membership list', (lines.json?.data || []).some((l) => l.line_id === lineId), `count=${(lines.json?.data || []).length}`);

  const toolSpec = {
    tool_id: TOOL_ID,
    name: 'R6 验收趋势接口',
    description: '验收用产线趋势窗口接口（公网 CSV，GET+query 参数，自动编码/时间列归一）',
    request: { method: 'GET', url: GIST },
    params: [{ name: 'v', in: 'query', type: 'string', required: false, default: `r6-${STAMP}`, description: '缓存键' }],
    response: { kind: 'csv_file', encoding: 'auto', time_column: 'time' },
    dataset: { profile: 'window', default_intent: 'quick-screen', sample_interval_s: 60, min_rows: 120, timezone: 'UTC' },
  };
  const created = await call('POST', `/api/lines/${lineId}/api-tools`, toolSpec, { token: session });
  state.toolId = TOOL_ID; saveState();
  check('line API tool registered via console API (contract validated)', created.status === 201 && created.json?.data?.tool_id === TOOL_ID, j(created.json?.data?.auth_state ?? created.json?.code));

  const listed = await call('GET', `/api/lines/${lineId}/api-tools`, undefined, { token: session });
  const listArr = listed.json?.data?.tools || listed.json?.data || [];
  check('tool listed for the line', Array.isArray(listArr) && listArr.some((t) => t.tool_id === TOOL_ID), `count=${listArr.length}`);

  // 3a. test call (real outbound request through the deployment proxy; lands nothing)
  const testCall = await call('POST', `/api/lines/${lineId}/api-tools/${TOOL_ID}/test`, { params: { v: `r6-test-${STAMP}` } }, { token: session });
  const testData = testCall.json?.data || testCall.json || {};
  check('test call reaches the upstream API (1680 rows) and lands nothing',
    Boolean(testCall.json?.success) && testData.ok !== false && Number(testData.rows) === 1680 && !testData.data_path,
    `http=${testCall.status} ok=${testData.ok} rows=${testData.rows} file=${testData.data_path ?? 'null'}`);

  // 3b. formal pull → cache landing (CSV + context + manifest)
  const pull = await call('POST', `/api/lines/${lineId}/api-tools/${TOOL_ID}/pull`, { params: { v: `r6-pull-${STAMP}` } }, { token: session });
  const pd = pull.json?.data || pull.json || {};
  const pulledAbs = pd.data_path ? join(ROOT, pd.data_path) : '';
  const pulledFile = pulledAbs ? fileInfo(pulledAbs) : null;
  const shaOk = pulledFile ? createHash('sha256').update(readFileSync(pulledAbs)).digest('hex') === pd.sha256 : false;
  check('formal pull lands normalized CSV + context + manifest in cache',
    (pull.status === 201 || pull.status === 200) && pd.ok !== false && pd.rows === 1680 && Boolean(pulledFile)
      && existsSync(join(ROOT, pd.context_path || '')) && existsSync(join(ROOT, pd.manifest_path || '')) && shaOk,
    `path=${pd.data_path} rows=${pd.rows} sha_match=${shaOk} landing=${pd.landing}`);
  state.pulledPath = pd.data_path; saveState();

  const calls = await call('GET', `/api/lines/${lineId}/api-tools/${TOOL_ID}/calls?limit=50`, undefined, { token: session });
  const callRows = calls.json?.data || [];
  const purposes = [...new Set(callRows.map((r) => r.purpose))];
  check('call audit trail records test + console-pull purposes', callRows.length >= 2 && purposes.includes('test') && purposes.includes('api'),
    `rows=${callRows.length} purposes=${purposes.join(',')}`);

  const cache = await call('GET', `/api/lines/${lineId}/api-tools/cache`, undefined, { token: session });
  const cacheData = cache.json?.data || {};
  const cacheItems = cacheData.items || cacheData.tools || [];
  const item = cacheItems.find((x) => x.tool_id === TOOL_ID) || cacheItems[0];
  check('cache summary lists the tool folder with retention policy',
    cache.status === 200 && Boolean(cacheData.policy) && Boolean(item) && Number(item.files) >= 3,
    `files=${item?.files} retention=${cacheData.policy?.window_retention_days}d`);
  const sweep = await call('POST', `/api/lines/${lineId}/api-tools/cache/sweep`, { dry_run: true, before_days: 0 }, { token: session });
  const sdata = sweep.json?.data || {};
  check('cache sweep dry-run previews removal without deleting the fresh landing',
    sweep.status === 200 && Number(sdata.removed_files ?? 0) >= 3 && existsSync(pulledAbs),
    `dry_run removed_files=${sdata.removed_files} kept=${existsSync(pulledAbs)}`);

  // 4. external data surface
  const extTools = await call('GET', '/api/external/v1/data/tools', undefined, { token: apiToken });
  const extToolArr = extTools.json?.data?.tools || extTools.json?.data || [];
  const extTool = (Array.isArray(extToolArr) ? extToolArr : []).find((t) => t.tool_id === TOOL_ID || t.source_id === TOOL_ID);
  check('external /v1/data/tools exposes the tool (params/returns described)',
    extTools.status === 200 && Boolean(extTool) && Array.isArray(extTool.params) && extTool.params.some((p) => p.name === 'v'),
    `keys=${Object.keys(extTool || {}).slice(0, 12).join(',')}`);

  const extSources = await call('GET', '/api/external/v1/data/sources', undefined, { token: apiToken });
  const srcArr = extSources.json?.data?.sources || extSources.json?.data || [];
  check('external /v1/data/sources includes the line-bound tool and leaks no foreign line source',
    extSources.status === 200 && srcArr.some((s) => (s.source_id || s.tool_id) === TOOL_ID)
      && !srcArr.some((s) => s.source_id === 'acc_line_a' || s.source_id === 'verify_line_a'),
    `count=${srcArr.length} ids=${srcArr.map((s) => s.source_id || s.tool_id).slice(0, 8).join(',')}`);

  const extPull = await call('POST', '/api/external/v1/data/pull', { sourceId: TOOL_ID, params: { v: `r6-ext-${STAMP}` }, filename: `r6_ext_${STAMP}.csv` }, { token: apiToken });
  const ep = extPull.json?.data || extPull.json || {};
  check('external /v1/data/pull fetches a window into the cache with the API token',
    extPull.status === 201 && ep.ok !== false && ep.rows === 1680 && Boolean(ep.data_path) && Boolean(fileInfo(join(ROOT, ep.data_path || ''))),
    `status=${extPull.status} rows=${ep.rows} path=${ep.data_path}`);
  const badPull = await call('POST', '/api/external/v1/data/pull', { sourceId: 'no_such_source_r6' }, { token: apiToken });
  check('unknown sourceId → 404 DATA_SOURCE_UNKNOWN', badPull.status === 404 && badPull.json?.code === 'DATA_SOURCE_UNKNOWN', `http=${badPull.status} code=${badPull.json?.code}`);

  // 5. analysis task via external API (sourceId pre-pull + mock quick-screen)
  const mockScene = `r6_mock_qs_${STAMP}`;
  const an = await analyzeCall({
    sourceId: TOOL_ID, sourceParams: { v: `r6-analyze-${STAMP}` }, analysisIntent: 'quick-screen', harness: 'mock',
    sceneName: mockScene, question: 'R6 验收：对在线拉取窗口做快筛（mock 引擎验证契约）', lineId,
    knowledgePolicy: { mode: 'disabled', own_line: false, references: [] }, reportLanguage: 'zh',
  }, apiToken);
  const ad = an.json?.data || {};
  state.mockRunId = ad.run_id || ''; state.mockTaskId = ad.task_id || ''; saveState();
  check('POST /v1/analyze accepts sourceId pre-pull + lineId + disabled knowledge policy (202)',
    an.status === 202 && Boolean(ad.task_id) && Boolean(ad.run_id) && ad.status && Boolean(ad.links?.status) && Boolean(ad.links?.stream),
    `task=${ad.task_id} run=${ad.run_id} links=${j(Object.keys(ad.links || {}))}`);

  if (ad.task_id) {
    const term = await waitTask(ad.task_id, apiToken, 120_000, 1500);
    check('task polling reaches terminal completed (mock quick-screen)', term?.status === 'completed', `status=${term?.status} progress=${j(term?.progress)}`);
    const tRes = await call('GET', `/api/external/v1/tasks/${ad.task_id}/result`, undefined, { token: apiToken });
    const tr = tRes.json?.data || {};
    check('task result carries unified result (summary + report_md + files)',
      tRes.status === 200 && Boolean(tr.result) && Boolean(tr.result?.summary || tr.result?.report_md || tr.result?.verdict),
      `keys=${Object.keys(tr.result || {}).slice(0, 12).join(',')}`);
    const view = await call('GET', `/api/external/v1/analyze/${ad.run_id}`, undefined, { token: apiToken });
    const vd = view.json?.data || {};
    check('run-based unified view: completed, report md present, html artifact list reported',
      view.status === 200 && vd.status === 'completed' && String(vd.result?.report_md || '').includes('Mock')
      && vd.links?.report_md === `/api/files/workspace/report/${vd.run_id}` && Array.isArray(vd.html_reports) && Array.isArray(vd.files?.html),
      `status=${vd.status} md_len=${(vd.result?.report_md || '').length} html=${j(vd.html_reports).slice(0, 80)} link=${vd.links?.report_md}`);
  }

  // 5a. SSE replay on the terminal run ends with a result event
  if (state.mockRunId) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const res = await fetch(`${BASE}/api/external/v1/analyze/${state.mockRunId}/stream`, { headers: { authorization: `Bearer ${apiToken}` }, signal: ctrl.signal });
      let text = '';
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          text += dec.decode(value, { stream: true });
          if (text.includes('event: result')) { ctrl.abort(); break; }
        }
      } catch { /* aborted after result */ }
      check('SSE /v1/analyze/:runId/stream replays terminal state as a `result` event',
        res.status === 200 && /text\/event-stream/.test(res.headers.get('content-type') || '') && text.includes('event: result') && text.includes(state.mockRunId),
        `ctype=${res.headers.get('content-type')} bytes=${text.length}`);
    } catch (err) {
      check('SSE /v1/analyze/:runId/stream replays terminal state as a `result` event', false, err.message);
    } finally { clearTimeout(timer); }
  }

  // 6. results library
  const results = await call('GET', '/api/external/v1/results?limit=50', undefined, { token: apiToken });
  const rItems = results.json?.data?.items || results.json?.data?.results || results.json?.data || [];
  const mine = (Array.isArray(rItems) ? rItems : []).find((r) => (r.result_id || r.run_id) === state.mockRunId);
  check('results index lists the new result (result_id = run_id)', results.status === 200 && Boolean(mine) && Boolean(mine.summary || mine.display_text),
    `result_id=${mine?.result_id || mine?.run_id} keys=${Object.keys(mine || {}).slice(0, 10).join(',')}`);
  const detail = await call('GET', `/api/external/v1/results/${state.mockRunId}`, undefined, { token: apiToken });
  const dd = detail.json?.data || {};
  check('result detail returns summary_json + metadata + report_md',
    detail.status === 200 && Boolean(dd.summary_json ?? dd.summary) && Boolean(dd.metadata) && Boolean(dd.report_md),
    `keys=${Object.keys(dd).slice(0, 14).join(',')}`);
  const upd = await call('PATCH', `/api/external/v1/results/${state.mockRunId}`, { description: 'R6 验收：外部 API mock 快筛', tags: ['r6', 'mock', 'acceptance'] }, { token: apiToken });
  const ud = upd.json?.data || {};
  check('PATCH result description/tags persists (editable fields)',
    upd.status === 200 && (ud.description || '').includes('R6 验收') && (ud.tags || []).includes('mock'), `tags=${j(ud.tags)}`);
  const badPatch = await call('PATCH', `/api/external/v1/results/${state.mockRunId}`, { summary: 'tamper' }, { token: apiToken });
  check('PATCH summary is refused (SUMMARY_READONLY — system-managed)', badPatch.status === 400 && badPatch.json?.code === 'SUMMARY_READONLY', `http=${badPatch.status} code=${badPatch.json?.code}`);

  const catName = `R6分类-${STAMP}`;
  const catNew = await call('POST', '/api/external/v1/results/categories', { name: catName }, { token: apiToken });
  const catId = catNew.json?.data?.id ?? catNew.json?.data?.category_id ?? '';
  check('category created', catNew.status === 201 && Boolean(catId), `id=${catId}`);
  const catRen = await call('PATCH', `/api/external/v1/results/categories/${catId}`, { name: `${catName}-改` }, { token: apiToken });
  check('category renamed', catRen.status === 200, `http=${catRen.status}`);
  const catAssign = await call('PATCH', `/api/external/v1/results/${state.mockRunId}`, { category_id: catId }, { token: apiToken });
  check('result assigned to category', catAssign.status === 200 && (catAssign.json?.data?.category_id === catId), `cat=${catAssign.json?.data?.category_id}`);
  const catView = await call('GET', `/api/external/v1/results/categories/${catId}/results`, undefined, { token: apiToken });
  const cvItems = catView.json?.data?.items || catView.json?.data?.results || catView.json?.data || [];
  check('category view lists its results', catView.status === 200 && JSON.stringify(cvItems).includes(state.mockRunId), j(cvItems).slice(0, 120));
  const catDel = await call('DELETE', `/api/external/v1/results/categories/${catId}`, undefined, { token: apiToken });
  check('category deleted (result falls back to uncategorized)', catDel.status === 200, `http=${catDel.status}`);

  // 7. human review guards
  const rev = await call('GET', `/api/external/v1/results/${state.mockRunId}/review`, undefined, { token: apiToken });
  check('mock run review is closed at the read endpoint too (409 REVIEW_UNAVAILABLE)', rev.status === 409 && rev.json?.code === 'REVIEW_UNAVAILABLE', `http=${rev.status} code=${rev.json?.code}`);
  const revApiWrite = await call('PATCH', `/api/external/v1/results/${state.mockRunId}/review`, { revision: 0, status: 'confirmed' }, { token: apiToken });
  // eligibility (mock) is judged before auth type; the real-run 403 HUMAN_SESSION_REQUIRED is covered in the live script
  check('API token review write is refused (409 REVIEW_UNAVAILABLE for mock; 403 HUMAN_SESSION_REQUIRED for real runs)', revApiWrite.status === 409 && revApiWrite.json?.code === 'REVIEW_UNAVAILABLE', `http=${revApiWrite.status} code=${revApiWrite.json?.code}`);
  const revMock = await call('PATCH', `/api/external/v1/results/${state.mockRunId}/review`, { revision: 0, status: 'confirmed', comment: 'x' }, { token: session });
  check('mock run is not reviewable (409 REVIEW_UNAVAILABLE — real runs only)', revMock.status === 409 && revMock.json?.code === 'REVIEW_UNAVAILABLE', `http=${revMock.status} code=${revMock.json?.code}`);

  // 8. error contract + validation
  const e1 = await analyzeCall({}, apiToken);
  check('analyze without data → 400 EXTERNAL_DATA_REQUIRED', e1.status === 400 && e1.json?.code === 'EXTERNAL_DATA_REQUIRED', `http=${e1.status} code=${e1.json?.code}`);
  const e2 = await analyzeCall({ folderPath: 'bopet_demo', analysisIntent: 'nope' }, apiToken);
  check('analyze unknown intent → 400 EXTERNAL_INTENT_UNKNOWN', e2.status === 400 && e2.json?.code === 'EXTERNAL_INTENT_UNKNOWN', `http=${e2.status} code=${e2.json?.code}`);
  const e3 = await analyzeCall({ folderPath: 'bopet_demo', harness: 'nope' }, apiToken);
  check('analyze unknown harness → 400 HARNESS_UNKNOWN', e3.status === 400 && e3.json?.code === 'HARNESS_UNKNOWN', `http=${e3.status} code=${e3.json?.code}`);
  // NOTE: the old "registered-but-unavailable → 409 HARNESS_UNAVAILABLE" probe used `pi`,
  // but in this environment pi.cmd (v0.73.1) now resolves, so a pi probe would create a real
  // run. HARNESS_UNAVAILABLE is covered by the backend e2e suite; here we verify the probe surface.
  const avail = await call('GET', '/api/harness/availability', undefined, { token: session });
  const availList = avail.json?.data || [];
  const availIds = availList.filter((h) => h.available).map((h) => h.id);
  check('harness availability probe: 14 engines, every entry carries probe metadata',
    avail.status === 200 && availList.length === 14 && availList.every((h) => typeof h.available === 'boolean' && h.meta),
    `available=${availIds.length}/${availList.length} (${availIds.join(',')})`);
  const e5 = await analyzeCall({ folderPath: 'bopet_demo', analysisIntent: 'experience-mining', harness: 'mock', ontologyMode: 'auto' }, apiToken);
  check('ontologyMode on unsupported intent → 400 ONTOLOGY_UNSUPPORTED_INTENT', e5.status === 400 && e5.json?.code === 'ONTOLOGY_UNSUPPORTED_INTENT', `http=${e5.status} code=${e5.json?.code}`);
  const e6 = await analyzeCall({ folderPath: 'bopet_demo', analysisIntent: 'deep-diagnosis', harness: 'mock', preprocessingMode: 'single_primary' }, apiToken);
  check('preprocessingMode on unsupported intent → 400 PREPROCESSING_MODE_UNSUPPORTED_INTENT', e6.status === 400 && e6.json?.code === 'PREPROCESSING_MODE_UNSUPPORTED_INTENT', `http=${e6.status} code=${e6.json?.code}`);
  const e7 = await call('GET', '/api/external/v1/tasks/task_does_not_exist_r6', undefined, { token: apiToken });
  check('unknown task → 404', e7.status === 404, `http=${e7.status} code=${e7.json?.code}`);
  const e8 = await call('GET', '/api/external/v1/results?intent=nope', undefined, { token: apiToken });
  check('results invalid intent filter → 400 RESULTS_QUERY_INVALID', e8.status === 400 && e8.json?.code === 'RESULTS_QUERY_INVALID', `http=${e8.status} code=${e8.json?.code}`);
  const e9 = await call('POST', '/api/external/v1/chat', { run_id: 'nope_r6', message: 'hi' }, { token: apiToken });
  check('chat on unknown run → 404 RUN_NOT_FOUND', e9.status === 404 && e9.json?.code === 'RUN_NOT_FOUND', `http=${e9.status} code=${e9.json?.code}`);

  // 9. tenancy isolation — fresh user cannot see our line/result/tool
  const isoName = `r6_iso_${STAMP.slice(-8)}`;
  const reg = await call('POST', '/api/auth/register', { username: isoName, password: `R6-Iso-${STAMP}!` });
  const isoSession = reg.json?.data?.session_token || '';
  check('second tenant registered for isolation test', reg.status === 200 && Boolean(isoSession), `user=${isoName} http=${reg.status}`);
  if (isoSession) {
    const isoTok = await call('POST', '/api/auth/tokens', { name: 'r6-iso', expires_in_days: 1 }, { token: isoSession });
    const isoT = isoTok.json?.data?.token || '';
    const isoView = await call('GET', `/api/external/v1/analyze/${state.mockRunId}`, undefined, { token: isoT });
    check('foreign tenant sees our run as 404 (no existence leak)', isoView.status === 404, `http=${isoView.status}`);
    const isoRes = await call('GET', `/api/external/v1/results/${state.mockRunId}`, undefined, { token: isoT });
    check('foreign tenant cannot read our result', isoRes.status === 404, `http=${isoRes.status}`);
    const isoPull = await call('POST', '/api/external/v1/data/pull', { sourceId: TOOL_ID }, { token: isoT });
    check('foreign tenant cannot pull our line tool (404 LINE_NOT_FOUND, line-bound non-member)', isoPull.status === 404 && isoPull.json?.code === 'LINE_NOT_FOUND', `http=${isoPull.status} code=${isoPull.json?.code}`);
    const isoLines = await call('GET', '/api/lines', undefined, { token: isoSession });
    check('foreign tenant line list excludes our line', !(isoLines.json?.data || []).some((l) => l.line_id === lineId), `count=${(isoLines.json?.data || []).length}`);
  }
}

// ─────────────────────────────────────────────────────────── watch mode ──
// This instance runs with IDD_TRUSTED_KNOWLEDGE_RUNTIME=1, so an armed watch
// schedule is materialised with the on-demand knowledge policy. A harness with
// an on-demand memory adapter (omp/claude/codex) starts an online-diagnosis
// run; a harness without one (mock) is rejected at createRun with
// KNOWLEDGE_UNAVAILABLE_ON_HARNESS and the cycle is recorded as failed
// (fail-closed; 3 consecutive failures auto-pause). The healthy
// started → completed → session-ledger path with mock runs on the isolated
// instance (line-api-live-acceptance.mjs --harness mock, trusted runtime off),
// and the omp path is exercised by acceptance-round6-live.mjs after quota refresh.
async function runWatch() {
  const { session, apiToken, lineId, toolId } = state;
  if (!session || !lineId) throw new Error('run api mode first (no state)');

  const polBody = {
    lineId,
    source_id: toolId,
    harness: 'mock',
    cadence_minutes: 5,
    window_rows: 240,
    task_brief: '值守 {{line_name}}：对 {{window_from}}–{{window_to}} 窗口（{{window_rows}} 行）执行在线快筛并输出告警；既往摘要：{{session_digest}}；日期 {{date}}',
  };
  const put = await call('PUT', '/api/external/v1/watch/policies', polBody, { token: apiToken });
  const pol = put.json?.data?.policy || put.json?.data || {};
  check('external watch policy saved (5 min cadence, line tool source, mock harness)',
    put.status === 200 && pol.source_id === toolId && Number(pol.cadence_minutes) === 5 && pol.harness === 'mock',
    `http=${put.status} source=${pol.source_id} cadence=${pol.cadence_minutes}`);
  const getPol = await call('GET', `/api/external/v1/watch/policies?lineId=${lineId}`, undefined, { token: apiToken });
  check('external watch policy readable back', getPol.status === 200 && JSON.stringify(getPol.json?.data || {}).includes(toolId), j(getPol.json?.data).slice(0, 140));

  const ov0 = await call('GET', `/api/external/v1/watch/overview?lineId=${lineId}`, undefined, { token: apiToken });
  const ovd0 = ov0.json?.data || {};
  check('watch overview before enable: policy present, schedule not armed',
    ov0.status === 200 && Boolean(ovd0.policy) && !ovd0.schedule?.enabled && ovd0.health?.armed === false,
    `armed=${j(ovd0.schedule?.enabled)} health.armed=${ovd0.health?.armed}`);

  const armed = await call('POST', `/api/lines/${lineId}/watch/enable`, {}, { token: session });
  const sch = armed.json?.data?.schedule || {};
  const schedId = sch.schedule_id || '';
  check('watch armed → kind=watch schedule materialised, policy flipped enabled',
    armed.status === 200 && Boolean(schedId) && armed.json?.data?.policy?.enabled === true,
    `schedule=${schedId} next=${sch.next_run_at} warnings=${(armed.json?.data?.warnings || []).length}`);

  const runRows = async () => {
    const r = await call('GET', `/api/schedules/${schedId}/runs`, undefined, { token: session });
    return r.json?.data?.items || [];
  };
  const viewLine = (rows) => rows.map((x) => `${x.status}${x.error ? `(${String(x.error).slice(0, 40)})` : ''}`).join(' | ');

  const c1 = await call('POST', '/api/external/v1/watch/run-now', { lineId }, { token: apiToken });
  const c1d = c1.json?.data || {};
  let rows = await runRows();
  let startedRunId = c1d.run_id || (rows.find((r) => r.status === 'started' && r.run_id) || {}).run_id || null;
  if (!startedRunId && !rows.length) {
    // next_run_at = now on arm → the natural tick may claim the first cycle; wait for its ledger row
    for (let i = 0; i < 25 && !rows.length; i += 1) { await sleep(1000); rows = await runRows(); }
    startedRunId = (rows.find((r) => r.status === 'started' && r.run_id) || {}).run_id || null;
  }
  if (startedRunId) {
    check('watch cycle starts an online-diagnosis run on the pulled window', true, `run=${startedRunId}`);
    const run = await waitRun(startedRunId, session, 180_000, 2000);
    check('watch cycle run reaches a terminal state', ['completed', 'failed', 'stopped'].includes(run?.status),
      `status=${run?.status} intent=${run?.analysis_intent ?? run?.intent}`);
    state.watchRunId = startedRunId; saveState();
  } else {
    const failedRow = rows.find((r) => r.status === 'failed');
    check('watch cycle on a memory-incapable harness fails closed with an explicit reason (trusted runtime → on_demand policy)',
      rows.length >= 1 && Boolean(failedRow) && /记忆|memory/i.test(String(failedRow?.error || '')),
      `run-now http=${c1.status} code=${c1.json?.code || ''} ledger=[${viewLine(rows)}]`);
  }

  // cycle 2: the pull in cycle 1 advanced the source watermark, so the same window is a duplicate
  const c2 = await call('POST', '/api/external/v1/watch/run-now', { lineId }, { token: apiToken });
  const c2d = c2.json?.data || {};
  rows = await runRows();
  const dup = (c2d.status === 'skipped' && c2d.reason === 'duplicate_window')
    || rows.some((r) => r.status === 'skipped' && r.error === 'duplicate_window');
  check('watch cycle 2: unchanged window → skipped duplicate_window, no new run', dup,
    `http=${c2.status} data=${j(c2d).slice(0, 100)} ledger=[${viewLine(rows)}]`);

  const ses = await call('GET', `/api/external/v1/watch/session?lineId=${lineId}&page=1`, undefined, { token: apiToken });
  const digest = await call('GET', `/api/lines/${lineId}/watch/session/digest`, undefined, { token: session });
  check('watch session ledger + digest endpoints respond', ses.status === 200 && digest.status === 200 && Boolean(digest.json?.data),
    `ledger_keys=${j(Object.keys(ses.json?.data || {}))} digest_len=${String(digest.json?.data?.text || '').length}`);
  const ov1 = await call('GET', `/api/external/v1/watch/overview?lineId=${lineId}`, undefined, { token: apiToken });
  const o1 = ov1.json?.data || {};
  check('watch overview reflects armed state + last schedule outcome',
    ov1.status === 200 && o1.schedule?.enabled === true && typeof o1.schedule?.last_status === 'string',
    `last_status=${o1.schedule?.last_status} health=${j(o1.health)}`);

  const compact = await call('POST', `/api/lines/${lineId}/watch/session/compact`, { reason: 'r6 acceptance' }, { token: session });
  check('watch session compaction endpoint responds', compact.status === 200, `http=${compact.status}`);

  const dis = await call('POST', `/api/lines/${lineId}/watch/disable`, {}, { token: session });
  const ov2 = await call('GET', `/api/external/v1/watch/overview?lineId=${lineId}`, undefined, { token: apiToken });
  check('watch disabled at end of acceptance → disarmed in overview, no unattended mock loop left armed',
    dis.status === 200 && ov2.json?.data?.health?.armed === false, `armed=${ov2.json?.data?.health?.armed}`);
}

// ─────────────────────────────────────────────────────── knowledge mode ──
// Zero-quota walkthrough of the knowledge-publication + memory surfaces that
// back "本体/经验复用" and the human persistent-memory layer. The agent-side
// reuse (idd_memory retrieval inside a run, memory proposals from real runs,
// human review → L5 prior) needs real model runs — see acceptance-round6-live.mjs.
async function runKnowledge() {
  const { session, apiToken, lineId, mockRunId } = state;
  if (!session || !lineId) throw new Error('run api mode first (no state)');
  const me = await call('GET', '/api/auth/me', undefined, { token: session });
  const uid = me.json?.data?.user?.id;

  // 1. experience asset: draft → publish (confirmation gate) → read → catalog
  const exp = await call('POST', `/api/lines/${lineId}/assets`, {
    kind: 'experience', title: `R6 验收经验 ${STAMP}`,
    summary: 'MDO 纵拉区温度漂移的排查经验（验收样例，非生产结论）',
    content: '纵拉辊温控回路滞后于设定值时，优先核对导热油流量与PID输出限幅，再核对热电偶冷端补偿。',
    applicability: 'BOPET 纵拉 MDO 段；仅作排查参考',
  }, { token: session });
  const expAsset = exp.json?.data?.asset_id || '';
  check('knowledge asset (experience) created as v1 draft', exp.status === 201 && Boolean(expAsset) && exp.json?.data?.state === 'draft', `asset=${expAsset}`);
  const pubBad = await call('POST', `/api/knowledge/assets/${expAsset}/versions/1/publish`, { confirmed: false }, { token: session });
  check('publish requires explicit confirmation (confirmed:true)', pubBad.status === 400 && pubBad.json?.code === 'KNOWLEDGE_INVALID_INPUT', `http=${pubBad.status} code=${pubBad.json?.code}`);
  const pub = await call('POST', `/api/knowledge/assets/${expAsset}/versions/1/publish`, { confirmed: true, visibility: 'catalog', public_read: true }, { token: session });
  check('experience published to catalog with public_read', pub.status === 200 && pub.json?.data?.state === 'published', j(pub.json?.data).slice(0, 120));
  const readV = await call('GET', `/api/knowledge/assets/${expAsset}/versions/1`, undefined, { token: session });
  check('published version readable (content + applicability)', readV.status === 200 && String(readV.json?.data?.content || '').includes('纵拉'), `len=${String(readV.json?.data?.content || '').length}`);
  const catalog = await call('GET', `/api/knowledge/catalog?q=${encodeURIComponent('R6 验收经验')}&kind=experience`, undefined, { token: session });
  check('catalog search finds the published experience', catalog.status === 200 && (catalog.json?.data?.items || []).some((x) => x.asset_id === expAsset), `items=${(catalog.json?.data?.items || []).length}`);
  const ver2 = await call('POST', `/api/knowledge/assets/${expAsset}/versions`, {
    title: `R6 验收经验 ${STAMP}（v2 草稿）`, summary: 'v2 草稿', content: '修订内容', applicability: '',
  }, { token: session });
  check('new draft version created (v2) while v1 stays published', ver2.status === 201 && ver2.json?.data?.version === 2, `v=${ver2.json?.data?.version}`);
  const pub2 = await call('POST', `/api/knowledge/assets/${expAsset}/versions/2/publish`, { confirmed: true, visibility: 'private' }, { token: session });
  const wd = await call('POST', `/api/knowledge/assets/${expAsset}/versions/2/withdraw`, {}, { token: session });
  const readWd = await call('GET', `/api/knowledge/assets/${expAsset}/versions/2`, undefined, { token: session });
  check('version publish→withdraw lifecycle: withdrawn version no longer readable', pub2.status === 200 && wd.status === 200 && readWd.status === 404, `pub=${pub2.status} wd=${wd.status} get=${readWd.status}`);

  // 2. dataset asset: CSV snapshot (formula guard) → publish → download → line copy (reuse into another line)
  const badDs = await call('POST', `/api/lines/${lineId}/assets`, {
    kind: 'dataset', title: 'bad', summary: 'bad', use_restrictions: '内部',
    fields: [{ name: 'time', description: '时间' }, { name: 'v', description: '值' }],
    csv: 'time,v\n2026-01-01 00:00:00,=1+1\n',
  }, { token: session });
  check('dataset CSV with formula-like cell rejected (injection guard)', badDs.status === 400 && badDs.json?.code === 'KNOWLEDGE_INVALID_INPUT', `http=${badDs.status} code=${badDs.json?.code}`);
  const csv = 'time,temp_c\n2026-12-01 00:00:00,182.4\n2026-12-01 00:01:00,182.7\n';
  const ds = await call('POST', `/api/lines/${lineId}/assets`, {
    kind: 'dataset', title: `R6 对照数据 ${STAMP}`, summary: '验收用对照窗口', use_restrictions: '仅限内部对照，禁止外传',
    fields: [{ name: 'time', description: '时间' }, { name: 'temp_c', description: '温度' }], csv,
  }, { token: session });
  const dsAsset = ds.json?.data?.asset_id || '';
  check('dataset asset created with csv snapshot + field descriptions', ds.status === 201 && Boolean(dsAsset), `asset=${dsAsset}`);
  const dsPub = await call('POST', `/api/knowledge/assets/${dsAsset}/versions/1/publish`, { confirmed: true, visibility: 'catalog', public_read: true }, { token: session });
  const dlDenied = await fetch(`${BASE}/api/knowledge/assets/${dsAsset}/versions/1/download`, { headers: { authorization: `Bearer ${session}` } });
  check('dataset download is NOT implied by public_read (needs an explicit download grant)', dsPub.status === 200 && dlDenied.status === 404, `http=${dlDenied.status}`);
  const dsGrant = await call('PUT', `/api/knowledge/assets/${dsAsset}/versions/1/grants/${uid}`, { rights: ['read', 'download'] }, { token: session });
  const dlRes = await fetch(`${BASE}/api/knowledge/assets/${dsAsset}/versions/1/download`, { headers: { authorization: `Bearer ${session}` } });
  const dlText = await dlRes.text();
  check('granted dataset download is byte-identical CSV (attachment + nosniff)', dsGrant.status === 200 && dlRes.status === 200 && dlText === csv
    && /attachment/.test(dlRes.headers.get('content-disposition') || '') && dlRes.headers.get('x-content-type-options') === 'nosniff',
    `http=${dlRes.status} bytes=${dlText.length}`);
  await call('DELETE', `/api/knowledge/assets/${dsAsset}/versions/1/grants/${uid}`, undefined, { token: session });

  const line2 = await call('POST', '/api/lines', { name: `R6验收线B-${STAMP}` }, { token: session });
  const line2Id = line2.json?.data?.line_id || '';
  const copy = await call('POST', `/api/knowledge/assets/${expAsset}/versions/1/copy`, { lineId: line2Id }, { token: session });
  check('published experience copied to another line as a new v1 draft (provenance kept in summary)',
    copy.status === 201 && copy.json?.data?.asset_id !== expAsset && copy.json?.data?.version === 1 && Boolean(copy.json?.data?.copied_from),
    `new=${copy.json?.data?.asset_id} from=${j(copy.json?.data?.copied_from).slice(0, 60)}`);
  const grant = await call('PUT', `/api/knowledge/assets/${expAsset}/versions/1/grants/${uid}`, { rights: ['read', 'reuse'] }, { token: session });
  const revoke = await call('DELETE', `/api/knowledge/assets/${expAsset}/versions/1/grants/${uid}`, undefined, { token: session });
  check('per-user grant set → revoke on a published version', grant.status === 200 && (grant.json?.data?.rights || []).length === 2 && revoke.status === 200, `grant=${grant.status} revoke=${revoke.status}`);
  const apiCatalog = await call('GET', '/api/knowledge/catalog', undefined, { token: apiToken });
  check('knowledge catalog readable with an API token (discovery surface for external callers)', apiCatalog.status === 200, `http=${apiCatalog.status}`);

  // 3. memory surfaces that need no fresh run
  const propsNoScope = await call('GET', '/api/memory-proposals?limit=20', undefined, { token: session });
  check('memory-proposals requires a run/line scope (400 MEMORY_SCOPE_REQUIRED)',
    propsNoScope.status === 400 && propsNoScope.json?.code === 'MEMORY_SCOPE_REQUIRED', `http=${propsNoScope.status} code=${propsNoScope.json?.code}`);
  const props = await call('GET', `/api/memory-proposals?lineId=${lineId}&limit=20`, undefined, { token: session });
  const propItems = props.json?.data?.items || [];
  check('memory-proposals list responds for a line scope (user-scoped proposals)',
    props.status === 200 && Array.isArray(propItems), `items=${propItems.length}`);
  const revs = await call('GET', '/api/line-memory/reviews?status=confirmed', undefined, { token: session });
  check('line-memory reviews list endpoint responds (human review queue)', revs.status === 200, `http=${revs.status} keys=${j(Object.keys(revs.json?.data || {}))}`);
  const scenes = await call('GET', `/api/lines/${lineId}/ontology/scenes`, undefined, { token: session });
  check('line ontology scenes endpoint responds (ontology reuse surface)', scenes.status === 200, `http=${scenes.status} ${j(scenes.json?.data).slice(0, 80)}`);
  if (mockRunId) {
    const search = await call('POST', `/api/knowledge/runs/${mockRunId}/search`, { query: '纵拉 温度' }, { token: session });
    check('knowledge run-scoped search answers a typed error for a non-knowledge run (no crash)',
      [400, 404, 409].includes(search.status) && Boolean(search.json?.code), `http=${search.status} code=${search.json?.code}`);
  }
}

try {
  if (MODE === 'api' || MODE === 'all') await runApi();
  if (MODE === 'watch' || MODE === 'all') await runWatch();
  if (MODE === 'knowledge' || MODE === 'all') await runKnowledge();
} catch (err) {
  check(`acceptance(${MODE}) aborted: ${err.message}`, false, err.stack?.split('\n').slice(0, 4).join(' | '));
}
const passed = checks.filter((c) => c.ok).length;
const failed = checks.length - passed;
const result = { started_mode: MODE, finished_at: new Date().toISOString(), base: BASE, passed, failed, checks };
writeFileSync(join(OUT, `result-${MODE}-${Date.now()}.json`), JSON.stringify(result, null, 2));
console.log(`\nacceptance(${MODE}): ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);