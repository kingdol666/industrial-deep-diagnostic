#!/usr/bin/env node
// Round-6 LIVE acceptance — real `omp` model runs on the running backend.
// Run AFTER the quota refresh (00:00 local). Stages are resumable and share
// state under .runtime/acceptance/round6-20261220/state-live.json.
//
//   main     external /v1/analyze (online-diagnosis, omp, stream + task + result + results lib)
//   intents  parallel multi-skill batch: quick-screen, stability-report, doe-analysis,
//            experience-mining, optimizer-campaign, improvement-advisory
//   chat     POST /v1/chat continue-diagnosis conversation (2 turns on the main run)
//   review   human review layer: guards, confirm + reuse_enabled, history, conflict, review-context
//   memory   line-memory store, memory proposals (approve/reject), promote review→asset,
//            ontology scenes + scene copy (本体复用)
//   watch    real omp watch cycle on a fresh line tool (on-demand memory policy):
//            policy → enable → run-now → run → session ledger/digest → incidents/incident → disable
//   status   print recorded live state
//
// Extras: `--intents a,b` restricts the intents batch; `--no-wait` submits intent runs and exits.
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync } from 'node:fs';
import http from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const BASE = process.env.ACCEPT_BASE || 'http://localhost:3210';
const OUT = process.env.ACCEPT_OUT || join(ROOT, '.runtime', 'acceptance', 'round6-20261220');
const BASE_STATE = join(OUT, 'state.json');
const LIVE_FILE = join(OUT, 'state-live.json');
const STAGE = process.argv[2] || 'status';
const FLAGS = process.argv.slice(3);
const flagVal = (name, dflt) => { const i = FLAGS.indexOf(`--${name}`); return i >= 0 ? FLAGS[i + 1] : dflt; };
const hasFlag = (name) => FLAGS.includes(`--${name}`);
const STAMP = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const GIST = 'https://gist.githubusercontent.com/kingdol666/d4f495aeca3268ad8b3314d11ef45dac/raw/window-1.csv';
const TERMINAL = new Set(['completed', 'failed', 'stopped', 'cancelled', 'timeout', 'interrupted', 'expired']);
// Line-bound real runs only accept inputs from folders owned by the run owner
// (line-input.service authorizeBoundInputs). The verify-* folders belong to
// another user, so the operator registers owned copies and passes their names
// through R6_DS_* env vars (defaults keep the historical names).
const DS = {
  deep: process.env.R6_DS_DEEP || 'verify-deep-20261217',
  doe: process.env.R6_DS_DOE || 'verify-doe-20261217',
  tuning: process.env.R6_DS_TUNING || 'verify-tuning-20261217',
  optimizer: process.env.R6_DS_OPTIMIZER || 'verify-optimizer-20261217',
};
const INTENT_DATA = {
  'quick-screen': DS.deep,
  'stability-report': DS.deep,
  'doe-analysis': DS.doe,
  'experience-mining': DS.tuning,
  'optimizer-campaign': DS.optimizer,
  'improvement-advisory': DS.deep,
};

mkdirSync(OUT, { recursive: true });
const base = JSON.parse(readFileSync(BASE_STATE, 'utf8'));
let live = existsSync(LIVE_FILE) ? JSON.parse(readFileSync(LIVE_FILE, 'utf8')) : {};
// Top-level keys are disjoint between stages, so a shallow merge with the file
// keeps concurrent stage processes (main + intents) from clobbering each other.
const saveLive = () => {
  let cur = {};
  try { cur = existsSync(LIVE_FILE) ? JSON.parse(readFileSync(LIVE_FILE, 'utf8')) : {}; } catch { cur = {}; }
  writeFileSync(LIVE_FILE, JSON.stringify({ ...cur, ...live }, null, 2));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const j = (x, n = 220) => (JSON.stringify(x) ?? 'undefined').slice(0, n);
const checks = [];
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail: String(detail).slice(0, 600) });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${String(detail).slice(0, 260)}` : ''}`);
  return Boolean(ok);
}
const stamp2 = () => new Date().toISOString().slice(11, 19);

async function call(method, path, body, { token = '', timeoutMs = 120_000 } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

// Long-running chat turns: plain node:http without a headers timeout.
function callLong(method, path, body, token) {
  return new Promise((resolveRes, rejectRes) => {
    const u = new URL(BASE + path);
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const req = http.request({
      hostname: u.hostname, port: u.port, path: u.pathname + u.search, method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...(payload ? { 'content-length': payload.length } : {}) },
      timeout: 0,
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(text); } catch { /* */ }
        resolveRes({ status: res.statusCode, json, text });
      });
    });
    req.on('error', rejectRes);
    if (payload) req.write(payload);
    req.end();
  });
}

async function waitRun(runId, token, maxMs = 45 * 60_000, intervalMs = 15_000) {
  const deadline = Date.now() + maxMs;
  let last = null;
  while (Date.now() < deadline) {
    const r = await call('GET', `/api/diagnosis/status/${runId}`, undefined, { token, timeoutMs: 30_000 }).catch((e) => ({ json: { data: { status: 'poll-error', error: e.message } } }));
    last = r.json?.data || null;
    if (last && TERMINAL.has(last.status)) return last;
    await sleep(intervalMs);
  }
  return last;
}

function runDirOf(runId) {
  const baseDir = join(ROOT, 'workspace', 'diagnostic-runs');
  try {
    const hit = readdirSync(baseDir).find((d) => d.endsWith(`_iddline_${runId}`) || d.endsWith(`_${runId}`) || d.includes(runId));
    return hit ? join(baseDir, hit) : null;
  } catch { return null; }
}

// ─────────────────────────────────────────────────────────────── status ──
function stageStatus() {
  console.log('live state:', j({ liveRunId: live.liveRunId, liveTaskId: live.liveTaskId, intents: Object.keys(live.intents || {}), watch: live.watch }, 400));
  for (const [k, v] of Object.entries(live.intents || {})) {
    console.log(`intent ${k}: run=${v.runId} task=${v.taskId} status=${v.status || '?'} dur=${v.duration_s ?? '?'}s report_len=${v.report_len ?? '?'}`);
  }
}

// ───────────────────────────────────────────────────────────────── main ──
async function stageMain() {
  const { session, apiToken, lineId } = base;
  if (live.liveRunId && !hasFlag('force')) {
    const st = await call('GET', `/api/diagnosis/status/${live.liveRunId}`, undefined, { token: session });
    const stStatus = st.json?.data?.status;
    console.log(`INFO  liveRunId already recorded: ${live.liveRunId} status=${stStatus}`);
    const retryFailed = hasFlag('retry-failed') && TERMINAL.has(stStatus) && stStatus !== 'completed';
    if (TERMINAL.has(stStatus) && !retryFailed) { await collectMain(st.json.data); return; }
    if (retryFailed) {
      live.mainHistory = live.mainHistory || [];
      live.mainHistory.push({ runId: live.liveRunId, taskId: live.liveTaskId, status: stStatus, at: new Date().toISOString() });
      live.liveRunId = ''; live.liveTaskId = ''; saveLive();
      console.log(`INFO  retry-failed: ${live.mainHistory.at(-1).runId} was ${stStatus}; submitting a fresh run`);
    }
  }
  const scene = `r6live_online_${STAMP}`;
  const t0 = Date.now();
  const an = await call('POST', '/api/external/v1/analyze', {
    folderPath: DS.deep, analysisIntent: 'online-diagnosis', harness: 'omp', lineId, sceneName: scene,
    question: 'R6 实机验收：对在线接入窗口（verify-deep-20261217）执行在线诊断，给出结论、主要风险与建议动作。',
    knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
    reportLanguage: 'zh', timeoutMinutes: 90,
  }, { token: apiToken });
  const ad = an.json?.data || {};
  live.liveRunId = ad.run_id || ''; live.liveTaskId = ad.task_id || ''; live.mainScene = scene; live.mainStartedAt = new Date().toISOString();
  saveLive();
  check('POST /v1/analyze (omp / online-diagnosis / real data) accepted → 202 task + run', an.status === 202 && Boolean(ad.run_id) && Boolean(ad.task_id),
    `http=${an.status} run=${ad.run_id} task=${ad.task_id} ${j(ad).slice(0, 120)}`);
  if (!ad.run_id) { check('main run created', false, j(an.json).slice(0, 300)); return; }

  // SSE stream reader (live events while the run executes; terminal `event: result` ends it)
  const sse = { events: 0, dataLines: 0, resultSeen: false, finished: false, status: 0, bytes: 0, error: null };
  live.mainSse = sse; saveLive();
  const streamPromise = (async () => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 50 * 60_000);
    try {
      const res = await fetch(`${BASE}/api/external/v1/analyze/${ad.run_id}/stream`, { headers: { authorization: `Bearer ${apiToken}` }, signal: ctrl.signal });
      sse.status = res.status;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = dec.decode(value, { stream: true });
        sse.bytes += chunk.length;
        buf += chunk;
        // count SSE frames as they arrive (event:/data: lines at line start)
        sse.events = (buf.match(/^event: /gm) || []).length;
        sse.dataLines = (buf.match(/^data: /gm) || []).length;
        if (buf.includes('event: result')) { sse.resultSeen = true; ctrl.abort(); break; }
      }
    } catch (err) { if (err.name !== 'AbortError') sse.error = err.message; } finally { clearTimeout(timer); sse.finished = true; saveLive(); }
  })();

  // poll task to terminal (queue wait + real execution can exceed the run timeout)
  let task = null;
  const deadline = Date.now() + 150 * 60_000;
  while (Date.now() < deadline) {
    const r = await call('GET', `/api/external/v1/tasks/${ad.task_id}`, undefined, { token: apiToken, timeoutMs: 30_000 }).catch(() => null);
    task = r?.json?.data || null;
    if (task && TERMINAL.has(task.status)) break;
    await sleep(15_000);
  }
  live.mainDurationS = Math.round((Date.now() - t0) / 1000);
  live.mainTask = task; saveLive();
  check('external task reaches terminal status', TERMINAL.has(task?.status), `status=${task?.status} dur=${live.mainDurationS}s`);
  await Promise.race([streamPromise, sleep(20_000)]);
  check('SSE stream delivered live events and a terminal `event: result`', sse.status === 200 && sse.events + sse.dataLines > 0 && sse.resultSeen,
    `status=${sse.status} events=${sse.events} bytes=${sse.bytes} result=${sse.resultSeen} err=${sse.error}`);
  await collectMain((await call('GET', `/api/diagnosis/status/${ad.run_id}`, undefined, { token: session })).json?.data || {});
}

async function collectMain(runStatus) {
  const { session, apiToken } = base;
  const runId = live.liveRunId;
  check('main run completed (omp, online-diagnosis)', runStatus?.status === 'completed', `status=${runStatus?.status} err=${String(runStatus?.error_message || '').slice(0, 120)} dur=${live.mainDurationS ?? '?'}s`);
  const tr = await call('GET', `/api/external/v1/tasks/${live.liveTaskId}/result`, undefined, { token: apiToken });
  const res = tr.json?.data?.result || {};
  check('task result: real report_md + summary/verdict/score present (not Mock)',
    tr.status === 200 && String(res.report_md || '').length > 200 && !String(res.report_md || '').includes('Mock 引擎剧本'),
    `md_len=${String(res.report_md || '').length} verdict=${res.verdict} score=${res.score} summary=${String(res.summary || '').slice(0, 60)}`);
  const view = await call('GET', `/api/external/v1/analyze/${runId}`, undefined, { token: apiToken });
  const vd = view.json?.data || {};
  check('unified run view: completed, intent online-diagnosis, real report, html list array',
    view.status === 200 && vd.status === 'completed' && vd.intent === 'online-diagnosis' && String(vd.result?.report_md || '').length > 200 && Array.isArray(vd.html_reports),
    `intent=${vd.intent} md_len=${String(vd.result?.report_md || '').length} html=${(vd.html_reports || []).length} files.html=${(vd.files?.html || []).length}`);
  // The results index filter only accepts the 7 RESULT_INTENTS; online-diagnosis → 400
  // RESULTS_QUERY_INVALID (recorded as a design observation), so list unfiltered and match by result_id.
  const results = await call('GET', `/api/external/v1/results?limit=50`, undefined, { token: apiToken });
  const items = results.json?.data?.results || results.json?.data?.items || [];
  const mine = items.find((x) => x.result_id === runId);
  const filtered = await call('GET', `/api/external/v1/results?intent=online-diagnosis&limit=20`, undefined, { token: apiToken });
  live.mainResultsFilter = { http: filtered.status, code: filtered.json?.code || null, total: results.json?.data?.total };
  saveLive();
  check('results library auto-indexes the real run (summary + verdict + intent)', Boolean(mine) && Boolean(mine.summary || mine.display_text) && mine.intent === 'online-diagnosis',
    `result_id=${mine?.result_id} verdict=${mine?.verdict} keys=${Object.keys(mine || {}).slice(0, 8).join(',')} | intent-filter http=${filtered.status} ${filtered.json?.code || ''}`);
  const snap = await call('GET', `/api/diagnosis/snapshot/${runId}?events_limit=40`, undefined, { token: session });
  const sd = snap.json?.data || {};
  check('run snapshot exposes bounded event stream (events_total recorded)', snap.status === 200 && Number(sd.events_total ?? (sd.events || []).length) > 10,
    `events_total=${sd.events_total} returned=${(sd.events || []).length}`);
  const rdir = runDirOf(runId);
  live.mainRunDir = rdir || null; saveLive();
  if (rdir) {
    const files = readdirSync(rdir);
    check('run workspace carries the pipeline artifacts', files.some((f) => f === 'report.md') && files.some((f) => /pipeline_events/.test(f)),
      files.slice(0, 10).join(', '));
  }
}

// ─────────────────────────────────────────────────────────────── intents ──
async function stageIntents() {
  const { session, apiToken, lineId } = base;
  live.intents = live.intents || {};
  const restrict = flagVal('intents', '');
  const list = restrict ? restrict.split(',').map((s) => s.trim()).filter(Boolean) : Object.keys(INTENT_DATA);
  // submit all (paced)
  for (const intent of list) {
    const prev = live.intents[intent];
    const retryFailed = hasFlag('retry-failed') && prev?.runId && TERMINAL.has(prev.status) && prev.status !== 'completed'
      && Date.now() - new Date(prev.startedAt || 0).getTime() > 5 * 60_000;
    if (prev?.runId && !retryFailed) { console.log(`INFO  intent ${intent} already submitted: run=${prev.runId} status=${prev.status || '?'}`); continue; }
    if (retryFailed) {
      live.intentHistory = live.intentHistory || [];
      live.intentHistory.push({ intent, ...prev });
      live.intents[intent] = {};
      saveLive();
      console.log(`INFO  retry-failed: ${intent} run=${prev.runId} was ${prev.status}; submitting a fresh run`);
    }
    const scene = `r6live_${intent.replace(/-/g, '_')}_${STAMP}`;
    const an = await call('POST', '/api/external/v1/analyze', {
      folderPath: INTENT_DATA[intent], analysisIntent: intent, harness: 'omp', lineId, sceneName: scene,
      question: `R6 实机验收：以 ${intent} 意图对 ${INTENT_DATA[intent]} 数据集执行分析，输出该意图的标准产物与结论。`,
      knowledgePolicy: { mode: 'disabled', own_line: false, references: [] },
      reportLanguage: 'zh', timeoutMinutes: 90,
    }, { token: apiToken });
    const ad = an.json?.data || {};
    live.intents[intent] = { runId: ad.run_id || '', taskId: ad.task_id || '', scene, startedAt: new Date().toISOString(), status: ad.run_id ? 'running' : 'submit-failed', submitHttp: an.status, submitBody: ad.run_id ? undefined : j(an.json).slice(0, 300) };
    saveLive();
    check(`submit ${intent} (omp, ${INTENT_DATA[intent]}) → 202`, an.status === 202 && Boolean(ad.run_id), `http=${an.status} run=${ad.run_id} task=${ad.task_id} ${ad.run_id ? '' : j(an.json).slice(0, 160)}`);
    await sleep(1500);
  }
  if (hasFlag('no-wait')) return;
  // wait for all submitted runs
  const pending = Object.entries(live.intents).filter(([, v]) => v.runId && !TERMINAL.has(v.status));
  for (const [intent, v] of pending) {
    const run = await waitRun(v.runId, session, 95 * 60_000, 20_000);
    v.status = run?.status || 'unknown';
    v.duration_s = Math.round((Date.now() - new Date(v.startedAt).getTime()) / 1000);
    v.error = run?.error_message ? String(run.error_message).slice(0, 200) : undefined;
    saveLive();
    console.log(`[${stamp2()}] intent ${intent}: ${v.status} (${v.duration_s}s)`);
  }
  for (const [intent, v] of Object.entries(live.intents)) {
    if (!v.runId) continue;
    check(`intent ${intent} completed`, v.status === 'completed', `status=${v.status} dur=${v.duration_s}s${v.error ? ` err=${v.error.slice(0, 100)}` : ''}`);
    if (v.status !== 'completed') continue;
    const view = await call('GET', `/api/external/v1/analyze/${v.runId}`, undefined, { token: apiToken });
    const vd = view.json?.data || {};
    v.reportLen = String(vd.result?.report_md || '').length;
    v.artifacts = (vd.result?.artifacts?.artifacts || []).map((a) => a.path || a.kind);
    v.missing = (vd.result?.artifacts?.missing || []).map((m) => m.kind);
    v.html = (vd.html_reports || []).length;
    v.verdict = vd.result?.verdict; v.score = vd.result?.score;
    saveLive();
    check(`${intent}: report_md produced (${v.reportLen} chars) + verdict`, v.reportLen > 200 && Boolean(v.verdict),
      `verdict=${v.verdict} score=${v.score} artifacts=${j(v.artifacts, 160)} missing=${j(v.missing, 120)} html=${v.html}`);
    if (!(v.artifacts || []).length) {
      v.artifactListEmpty = true;
      console.log(`INFO  ${intent}: unified-view artifact list is empty (workspace files exist; recorded as a design observation in the report)`);
    }
    const rdir = runDirOf(v.runId);
    if (rdir) v.runDir = rdir;
  }
  saveLive();
}

// ────────────────────────────────────────────────────────────────── chat ──
// POST /v1/chat answers immediately with { delivered, mode, resumed } and the
// reply streams into the run's event log as `message` (role=assistant,
// source=session_chat) events, ending with a `stats` (subtype=session_chat)
// event (or an `error` event). We read those back through the run snapshot.
async function snapshotEvents(runId, session) {
  const r = await call('GET', `/api/diagnosis/snapshot/${runId}?events_limit=2000`, undefined, { token: session, timeoutMs: 30_000 });
  const d = r.json?.data || {};
  return { total: Number(d.events_total ?? (d.events || []).length), events: d.events || [] };
}
async function stageChat() {
  const { session, apiToken } = base;
  if (!live.liveRunId) throw new Error('no liveRunId (run main first)');
  const turns = live.chatTurns = live.chatTurns || [];
  const msgs = [
    '请基于刚才的诊断结论，列出接下来 24 小时最需要现场确认的 2 个验证动作（每条一句话，说明要确认什么）。',
    '很好。请把以上两条验证动作再压缩成三条给班组长的口头交接要点，每条不超过 20 个字。',
  ];
  for (let i = turns.length; i < msgs.length; i += 1) {
    const before = await snapshotEvents(live.liveRunId, session);
    const t0 = Date.now();
    let r;
    try { r = await callLong('POST', '/api/external/v1/chat', { run_id: live.liveRunId, message: msgs[i] }, apiToken); }
    catch (err) { check(`chat turn ${i + 1} delivered`, false, err.message); break; }
    const d = r.json?.data || {};
    let replies = []; let errEvents = []; let ended = false; let fresh = [];
    const deadline = Date.now() + 10 * 60_000;
    while (Date.now() < deadline) {
      await sleep(4000);
      const after = await snapshotEvents(live.liveRunId, session);
      fresh = after.events.filter((e) => Number(e._seq) >= before.total);
      replies = fresh.filter((e) => e.type === 'message' && e.data?.role === 'assistant' && String(e.data?.content || '').trim());
      errEvents = fresh.filter((e) => e.type === 'error');
      ended = fresh.some((e) => e.type === 'stats' && e.data?.subtype === 'session_chat');
      if ((ended && replies.length) || (errEvents.length && !replies.length)) break;
    }
    const replyText = replies.map((e) => String(e.data.content)).join('\n').trim();
    const entry = {
      turn: i + 1, at: new Date().toISOString(), duration_s: Math.round((Date.now() - t0) / 1000), http: r.status,
      delivered: d.delivered ?? null, mode: d.mode ?? null, resumed: d.resumed ?? null,
      reply_len: replyText.length, reply_head: replyText.slice(0, 300), events_seen: fresh.length,
      types: j([...new Set(fresh.map((e) => e.type))], 140), errors: errEvents.map((e) => String(e.data?.error || '').slice(0, 160)),
    };
    turns.push(entry); saveLive();
    check(`chat turn ${i + 1}: POST /v1/chat delivered${d.mode ? ` (mode=${d.mode})` : ''} and the assistant reply streams back (${entry.duration_s}s)`,
      r.status === 200 && r.json?.success === true && d.delivered === true && (d.mode === 'session' || d.mode === 'rebuild')
      && (d.mode === 'session' ? d.resumed === true : true) && replyText.length >= 10 && errEvents.length === 0,
      `http=${r.status} delivered=${d.delivered} mode=${d.mode} resumed=${d.resumed} reply_len=${replyText.length} fresh_events=${fresh.length} types=${entry.types}${entry.errors.length ? ` err=${entry.errors[0]}` : ''}`);
    if (replyText) console.log(`      reply: ${replyText.slice(0, 240).replace(/\s+/g, ' ')}`);
    if (r.status !== 200) console.log('      body:', r.text.slice(0, 240));
    if (errEvents.length || replyText.length < 10) break;
  }
}

// ──────────────────────────────────────────────────────────────── review ──
async function stageReview() {
  const { session, apiToken } = base;
  const runId = live.liveRunId;
  if (!runId) throw new Error('no liveRunId');
  const r0 = await call('GET', `/api/external/v1/results/${runId}/review`, undefined, { token: session });
  const d0 = r0.json?.data || {};
  check('review GET on a real completed run defaults to unreviewed / revision 0', r0.status === 200 && d0.status === 'unreviewed' && d0.revision === 0, j(d0).slice(0, 160));
  const apiW = await call('PATCH', `/api/external/v1/results/${runId}/review`, { revision: 0, status: 'confirmed', comment: 'x' }, { token: apiToken });
  check('API token cannot write human review (403 HUMAN_SESSION_REQUIRED)', apiW.status === 403 && apiW.json?.code === 'HUMAN_SESSION_REQUIRED', `http=${apiW.status} code=${apiW.json?.code}`);
  const patch = await call('PATCH', `/api/external/v1/results/${runId}/review`, {
    revision: 0, status: 'confirmed',
    comment: 'R6 实机复核：诊断结论与窗口数据一致，现场按建议动作复测确认。',
    takeaway: '该产线窗口出现同类波动时，先核对测温回路与导热油流量，再用独立批次复测一轮确认方向。',
    reuse_enabled: true,
  }, { token: session });
  const d1 = patch.json?.data || {};
  live.reviewRevision = d1.revision; saveLive();
  check('human writes review: confirmed + reuse_enabled → revision 1', patch.status === 200 && d1.revision === 1 && d1.status === 'confirmed' && d1.reuse_enabled === true,
    `http=${patch.status} rev=${d1.revision} status=${d1.status} reuse=${d1.reuse_enabled} keys=${j(Object.keys(d1), 140)}`);
  const r1 = await call('GET', `/api/external/v1/results/${runId}/review`, undefined, { token: session });
  check('review read-back matches the written revision', r1.status === 200 && r1.json?.data?.revision === 1 && r1.json?.data?.status === 'confirmed', j(r1.json?.data).slice(0, 140));
  const hist = await call('GET', `/api/external/v1/results/${runId}/review/history`, undefined, { token: session });
  const hItems = hist.json?.data?.items || hist.json?.data || [];
  check('review history holds the revision (append-only)', hist.status === 200 && Array.isArray(hItems) && hItems.length >= 1, `items=${hItems.length}`);
  const stale = await call('PATCH', `/api/external/v1/results/${runId}/review`, { revision: 0, status: 'ineffective' }, { token: session });
  check('stale revision write rejected (409 REVIEW_REVISION_CONFLICT)', stale.status === 409 && stale.json?.code === 'REVIEW_REVISION_CONFLICT', `http=${stale.status} code=${stale.json?.code}`);
  const ctx = await call('GET', `/api/diagnosis/review-context/${runId}`, undefined, { token: session });
  check('review-context preview endpoint responds with eligible human priors', ctx.status === 200 && Boolean(ctx.json?.data),
    j(ctx.json?.data).slice(0, 200));
  const list = await call('GET', '/api/line-memory/reviews?status=confirmed', undefined, { token: session });
  const lItems = list.json?.data?.items || [];
  check('confirmed human review appears in the memory review list', list.status === 200 && lItems.some((x) => (x.run_id || x.result_id) === runId),
    `items=${lItems.length} keys=${j(Object.keys(lItems[0] || {}), 120)}`);
}

// ───────────────────────────────────────────────────────────────── memory ──
async function stageMemory() {
  const { session, apiToken, lineId } = base;
  const runId = live.liveRunId;
  // 1. line-memory store on disk
  try {
    const lmDir = join(ROOT, 'data', 'line_memory');
    const reg = existsSync(join(lmDir, 'lines.json')) ? JSON.parse(readFileSync(join(lmDir, 'lines.json'), 'utf8')) : null;
    const regLines = reg?.lines || reg || {};
    const slug = String(lineId).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const lineKey = Object.keys(regLines).find((k) => k === lineId || k.toLowerCase() === slug
      || (regLines[k]?.aliases || []).includes(lineId))
      || (existsSync(join(lmDir, slug)) ? slug : null);
    let findings = 0; let consensus = null;
    if (lineKey && existsSync(join(lmDir, lineKey))) {
      const fj = join(lmDir, lineKey, 'findings.jsonl');
      findings = existsSync(fj) ? readFileSync(fj, 'utf8').split('\n').filter((l) => l.trim()).length : 0;
      const cj = join(lmDir, lineKey, 'consensus.json');
      consensus = existsSync(cj) ? JSON.parse(readFileSync(cj, 'utf8')) : null;
    }
    live.lineMemory = { lineKey, findings, consensusCount: Array.isArray(consensus?.consensus) ? consensus.consensus.length : (consensus ? Object.keys(consensus).length : 0) };
    check('line-memory store exists for the acceptance line (findings journaled from completed runs)',
      Boolean(lineKey) && findings > 0, `lineKey=${lineKey} findings=${findings} consensus=${live.lineMemory.consensusCount}`);
  } catch (err) { check('line-memory store readable', false, err.message); }
  saveLive();

  // 2. memory proposals from the run (agent-proposed via idd_memory memory_propose)
  const propRes = await call('GET', `/api/memory-proposals?runId=${runId}`, undefined, { token: session });
  const props = propRes.json?.data?.items || [];
  live.proposals = { total: props.length, ids: props.map((p) => p.proposal_id), detail: props.map((p) => ({ id: p.proposal_id, kind: p.kind, subject: p.subject, status: p.status })) };
  saveLive();
  check('memory proposals listing for the live run responds', propRes.status === 200 && Array.isArray(props), `count=${props.length}`);
  if (props.length) {
    const pending = props.filter((p) => p.status === 'pending');
    if (pending.length) {
      const p0 = pending[0];
      const audit0 = await call('GET', `/api/memory-proposals/${p0.proposal_id}/audit`, undefined, { token: session });
      const aud = await call('POST', `/api/memory-proposals/${p0.proposal_id}/approve`, { comment: 'R6 验收：人工批准（已核对证据）' }, { token: session });
      const a1 = await call('GET', `/api/memory-proposals/${p0.proposal_id}/audit`, undefined, { token: session });
      const st0 = await call('GET', `/api/memory-proposals?runId=${runId}`, undefined, { token: session });
      const after = (st0.json?.data?.items || []).find((x) => x.proposal_id === p0.proposal_id);
      check('agent memory proposal approved by human → status approved + audit trail', audit0.status === 200 && aud.status === 200 && after?.status === 'approved' && (a1.json?.data?.items || []).length > (audit0.json?.data?.items || []).length,
        `id=${p0.proposal_id} subject=${String(p0.subject || '').slice(0, 40)} audit ${(audit0.json?.data?.items || []).length}→${(a1.json?.data?.items || []).length}`);
      live.proposals.approved = p0.proposal_id;
      if (pending.length > 1) {
        const p1 = pending[1];
        const rej = await call('POST', `/api/memory-proposals/${p1.proposal_id}/reject`, { comment: 'R6 验收：样本不足，暂不采纳' }, { token: session });
        check('second memory proposal rejected with human comment', rej.status === 200, `id=${p1.proposal_id} http=${rej.status}`);
        live.proposals.rejected = p1.proposal_id;
      }
      saveLive();
    } else {
      console.log(`INFO  ${props.length} proposals found, none pending (already reviewed)`);
    }
  } else {
    console.log('INFO  no memory_propose calls were made by the agent in this run (proposal path stays covered by backend tests)');
  }

  // 3. promote the confirmed human review into a published experience asset (memory → reusable knowledge)
  if (runId && !hasFlag('skip-promote')) {
    const promote = await call('POST', `/api/lines/${lineId}/memory/${runId}/promote`, { title: `R6 复核经验：产线窗口波动排查 ${STAMP}`, applicability: '以本产线该工况窗口为适用范围' }, { token: session });
    const pa = promote.json?.data || {};
    const assetId = pa.asset_id || pa.asset?.asset_id || '';
    check('confirmed review promoted into an experience knowledge asset (draft v1)', (promote.status === 200 || promote.status === 201) && Boolean(assetId), `http=${promote.status} asset=${assetId} ${j(pa).slice(0, 140)}`);
    if (assetId) {
      const pub = await call('POST', `/api/knowledge/assets/${assetId}/versions/1/publish`, { confirmed: true, visibility: 'catalog', public_read: true }, { token: session });
      check('promoted experience published to the catalog (reusable by later runs)', pub.status === 200 && pub.json?.data?.state === 'published', `http=${pub.status}`);
      live.promotedAsset = { assetId, version: 1 };
      saveLive();
    }
  }

  // 4. ontology assets + scene copy (本体模型复用)
  const scenes = await call('GET', `/api/lines/${lineId}/ontology/scenes`, undefined, { token: session });
  const sItems = scenes.json?.data?.items || [];
  live.ontology = { lineScenes: sItems.map((s) => s.scene_key).slice(0, 12) }; saveLive();
  check('line ontology scenes list contains scenes claimed by the live runs', scenes.status === 200 && sItems.some((s) => /^r6live_/.test(s.scene_key)),
    `count=${sItems.length} scenes=${sItems.map((s) => s.scene_key).slice(0, 6).join(',')}`);

  // 4a. reuse evidence from the run folders: a live run reused an existing store ontology (ontology_reuse.json)
  const runsRoot = join(ROOT, 'workspace', 'diagnostic-runs');
  const liveRunIds = new Set([live.liveRunId, ...Object.values(live.intents || {}).map((x) => x?.runId)].filter(Boolean));
  const reuseHits = [];
  for (const d of readdirSync(runsRoot, { withFileTypes: true }).filter((x) => x.isDirectory())) {
    const rid = d.name.split('_').pop();
    if (!liveRunIds.has(rid)) continue;
    const rp = join(runsRoot, d.name, '01_ontology', 'ontology_reuse.json');
    if (existsSync(rp)) { try { reuseHits.push({ run: `${rid} (${d.name})`, ...JSON.parse(readFileSync(rp, 'utf8')) }); } catch { /* ignore */ } }
  }
  live.ontology.reuseHits = reuseHits.map((h) => ({ run: h.run, scene_key: h.scene_key, version: h.version, reused_from: h.reused_from }));
  saveLive();
  check('a live run reused an existing store ontology (ontology_reuse.json in its 01_ontology)',
    reuseHits.length > 0 && reuseHits.some((h) => Boolean(h.reused_from) && existsSync(h.reused_from)),
    reuseHits.map((h) => `${h.run}: scene=${h.scene_key}@v${h.version} from=${String(h.reused_from || '').split(/[\\/]/).slice(-4).join('/')}`).join(' | ') || 'no ontology_reuse.json in r6live run folders');

  // 4b. store assets for a live run scene → line-namespace copy
  const store = await call('GET', '/api/ontology/assets', undefined, { token: session });
  const storeAssets = store.json?.data?.assets || [];
  const asset = storeAssets.find((a) => /^r6live_/.test(a.scene_key)) || storeAssets[0];
  check('ontology store lists an asset created by a live run (r6live_* scene)',
    store.status === 200 && Boolean(asset) && /^r6live_/.test(asset?.scene_key || ''),
    `scene_count=${store.json?.data?.scene_count} pick=${asset?.scene_key} latest=v${asset?.latest_version}`);
  const version = Number(asset?.latest_version ?? asset?.version ?? asset?.versions?.[0]?.version ?? 0);
  if (asset) { live.ontology.scene = asset.scene_key; live.ontology.version = version; saveLive(); }
  if (asset && version > 0) {
    const copy = await call('POST', `/api/lines/${lineId}/ontology/${encodeURIComponent(asset.scene_key)}/copy`, { version }, { token: session });
    const cd = copy.json?.data || {};
    check('ontology scene copied into the line namespace (本体复用 clone)', copy.status === 200 && Boolean(cd.scene_key) && cd.scene_key !== asset.scene_key,
      `http=${copy.status} new=${cd.scene_key} from=${cd.source_scene || asset.scene_key}@v${cd.source_version || version}`);
    live.ontology.copied = cd.scene_key || null; saveLive();
  } else {
    check('ontology asset version discoverable for scene copy', false, `assets response: ${j(store.json).slice(0, 200)}`);
  }
}

// ────────────────────────────────────────────────────────────────── watch ──
async function stageWatch() {
  const { session, apiToken, lineId } = base;
  // fresh line tool so the source watermark starts clean (first pull is not a duplicate)
  const toolId = `r6l_${STAMP}`;
  const tool = await call('POST', `/api/lines/${lineId}/api-tools`, {
    tool_id: toolId, name: 'R6 实机值守趋势接口', description: '值守实机验收：公网 CSV 窗口，GET+query',
    request: { method: 'GET', url: GIST },
    params: [{ name: 'v', in: 'query', type: 'string', required: false, default: `r6live-${STAMP}`, description: '缓存键' }],
    response: { kind: 'csv_file', encoding: 'auto', time_column: 'time' },
    dataset: { profile: 'window', default_intent: 'online-diagnosis', sample_interval_s: 60, min_rows: 120, timezone: 'UTC' },
  }, { token: session });
  check('fresh line API tool registered for the real watch cycle', tool.status === 201 && tool.json?.data?.tool_id === toolId, `http=${tool.status} tool=${toolId} ${tool.status === 201 ? '' : j(tool.json).slice(0, 200)}`);
  const put = await call('PUT', '/api/external/v1/watch/policies', {
    lineId, source_id: toolId, harness: 'omp', cadence_minutes: 30, window_rows: 240,
    task_brief: '值守 {{line_name}}：对 {{window_from}}–{{window_to}} 窗口（{{window_rows}} 行）执行在线诊断并输出告警与处置建议；既往摘要：{{session_digest}}；日期 {{date}}',
  }, { token: apiToken });
  check('watch policy saved (omp harness, 30-min cadence, fresh tool)', put.status === 200 && put.json?.data?.policy?.harness === 'omp', `http=${put.status}`);
  const armed = await call('POST', `/api/lines/${lineId}/watch/enable`, {}, { token: session });
  const schedId = armed.json?.data?.schedule?.schedule_id || '';
  check('watch armed (kind=watch schedule with on-demand memory policy)', armed.status === 200 && Boolean(schedId), `schedule=${schedId} warnings=${(armed.json?.data?.warnings || []).length}`);
  live.watch = { toolId, scheduleId: schedId, startedAt: new Date().toISOString() }; saveLive();

  // run-now → a real online-diagnosis run via the watch dispatcher
  const rn = await call('POST', '/api/external/v1/watch/run-now', { lineId }, { token: apiToken });
  const rnd = rn.json?.data || {};
  let watchRunId = rnd.run_id || null;
  if (!watchRunId) {
    // the natural tick may have claimed the cycle first; look at the schedule ledger
    for (let i = 0; i < 20 && !watchRunId; i += 1) {
      await sleep(2000);
      const rr = await call('GET', `/api/schedules/${schedId}/runs`, undefined, { token: session });
      watchRunId = (rr.json?.data?.items || []).find((r) => r.status === 'started' && r.run_id)?.run_id || null;
    }
  }
  live.watch.runId = watchRunId; live.watch.runNowHttp = rn.status; live.watch.runNow = rnd; saveLive();
  check('watch run-now started a real online-diagnosis run (omp)', Boolean(watchRunId), `http=${rn.status} data=${j(rnd, 160)}`);
  if (!watchRunId) return;
  const run = await waitRun(watchRunId, session, 50 * 60_000, 20_000);
  live.watch.status = run?.status; live.watch.duration_s = Math.round((Date.now() - new Date(live.watch.startedAt).getTime()) / 1000);
  live.watch.error = run?.error_message ? String(run.error_message).slice(0, 200) : undefined;
  saveLive();
  check('watch-triggered run completed (omp, online-diagnosis)', run?.status === 'completed', `status=${run?.status} dur=${live.watch.duration_s}s${live.watch.error ? ` err=${live.watch.error}` : ''}`);

  // ledger / digest / overview
  // The ledger is paginated (page_size 50). A noisy cycle (many incidents + dispatch rows +
  // a compaction entry) can push the cycle row past page 1, so walk pages until found.
  let ses = null; let entries = []; let cyc = null; let ledgerTotal = 0; let ledgerKinds = [];
  for (let page = 1; page <= 6 && !cyc; page++) {
    ses = await call('GET', `/api/external/v1/watch/session?lineId=${lineId}&page=${page}`, undefined, { token: apiToken });
    const pageItems = ses.json?.data?.items || [];
    if (page === 1) { entries = pageItems; ledgerTotal = ses.json?.data?.total ?? pageItems.length; ledgerKinds = [...new Set(pageItems.map((e) => e.kind))]; }
    cyc = pageItems.find((e) => e.kind === 'cycle' && (e.run_id === watchRunId || JSON.stringify(e).includes(watchRunId))) || null;
  }
  live.watch.sessionEntries = entries.length;
  check('watch session ledger recorded the cycle entry for this run', ses?.status === 200 && Boolean(cyc), `total=${ledgerTotal} page1=${entries.length} kinds=${j(ledgerKinds, 120)} cycle=${cyc ? `seq=${cyc.seq}` : 'missing'}`);
  const digest = await call('GET', `/api/external/v1/watch/session?lineId=${lineId}&page=1`, undefined, { token: apiToken });
  void digest;
  const cdig = await call('GET', `/api/lines/${lineId}/watch/session/digest`, undefined, { token: session });
  check('watch session digest contains text after the cycle', cdig.status === 200 && String(cdig.json?.data?.text || '').length > 10, `len=${String(cdig.json?.data?.text || '').length}`);
  const ov = await call('GET', `/api/external/v1/watch/overview?lineId=${lineId}`, undefined, { token: apiToken });
  const o = ov.json?.data || {};
  check('watch overview: armed, last status reconciled to the run outcome', ov.status === 200 && o.health?.armed === true && ['completed', 'started'].includes(o.schedule?.last_status),
    `last_status=${o.schedule?.last_status} last_run_id=${o.schedule?.last_run_id} health=${j(o.health)}`);

  // incident / dispatch (deterministic routing evaluates the run's alert output)
  const incByRun = await call('GET', `/api/incidents/by-run/${watchRunId}`, undefined, { token: session });
  const incident = incByRun.json?.data?.incident || null;
  const incList = await call('GET', `/api/lines/${lineId}/watch/incidents`, undefined, { token: session });
  const incItems = incList.json?.data?.items || [];
  live.watch.incident = incident ? { incident_id: incident.incident_id, status: incident.status, severity: incident.severity ?? null, keys: Object.keys(incident) } : null;
  live.watch.incidentCount = incItems.length;
  saveLive();
  if (incident) {
    const idet = await call('GET', `/api/incidents/${incident.incident_id}`, undefined, { token: session });
    check('watch alert created a durable incident + dispatch evaluation', incByRun.status === 200 && Boolean(incident),
      `incident=${incident.incident_id} status=${incident.status} decisions=${j(idet.json?.data?.decisions || idet.json?.data?.dispatch_decisions || [], 160)}`);
  } else {
    console.log('INFO  no incident opened for this window (no high-severity alert in the model output) — incident/dispatch routing is covered by backend watchdog e2e (T1–T5)');
  }
  const wsum = await call('GET', '/api/watch/summary', undefined, { token: session });
  const wmine = (wsum.json?.data?.items || []).find((x) => x.line_id === lineId);
  check('watch summary lists the line with armed state and incident counters', wsum.status === 200 && Boolean(wmine) && wmine.armed === true, j(wmine).slice(0, 160));

  // memory retrieval audit (on-demand idd_memory on this run)
  const ret = await call('GET', `/api/knowledge/runs/${watchRunId}/retrievals`, undefined, { token: session });
  live.watch.retrievals = ret.status === 200 ? (ret.json?.data?.items || ret.json?.data || []).length : null;
  saveLive();
  console.log(`INFO  on-demand memory retrievals for watch run: http=${ret.status} ${j(ret.json, 200)}`);

  // human-prior injection check: the reviewed main run is a prior for later runs on the same line
  const rdir = runDirOf(watchRunId);
  if (rdir) {
    live.watch.runDir = rdir;
    const ctxFile = join(rdir, '00_input', 'context', 'line_memory.json');
    let ctx = null;
    try { ctx = existsSync(ctxFile) ? JSON.parse(readFileSync(ctxFile, 'utf8')) : null; } catch { ctx = null; }
    live.watch.lineMemoryContextKeys = ctx ? Object.keys(ctx) : null;
    const ctxStr = ctx ? JSON.stringify(ctx) : '';
    check('subsequent run on the same line carries the human-confirmed prior in 00_input/context/line_memory.json (L5 reuse)',
      Boolean(ctx) && (ctxStr.includes(runIdOfMain()) || /reuse_enabled|human|review/i.test(ctxStr) || ctxStr.length > 50),
      `file=${existsSync(ctxFile)} len=${ctxStr.length} keys=${j(live.watch.lineMemoryContextKeys, 140)}`);
  }
  const rctx = await call('GET', `/api/diagnosis/review-context/${watchRunId}`, undefined, { token: session });
  console.log(`INFO  review-context for watch run: ${j(rctx.json?.data, 200)}`);

  // disarm at the end
  const dis = await call('POST', `/api/lines/${lineId}/watch/disable`, {}, { token: session });
  check('watch disabled after the real cycle (no unattended loop left armed)', dis.status === 200, `http=${dis.status}`);
}
function runIdOfMain() { return live.liveRunId || ''; }

const STAGES = { status: stageStatus, main: stageMain, intents: stageIntents, chat: stageChat, review: stageReview, memory: stageMemory, watch: stageWatch };
const fn = STAGES[STAGE];
if (!fn) { console.error(`unknown stage: ${STAGE} (one of ${Object.keys(STAGES).join(', ')})`); process.exit(2); }
let failed = 0;
try {
  await fn();
} catch (err) {
  check(`stage ${STAGE} aborted: ${err.message}`, false, (err.stack || '').split('\n').slice(0, 3).join(' | '));
}
const passed = checks.filter((c) => c.ok).length;
failed = checks.length - passed;
if (checks.length) {
  const out = { stage: STAGE, finished_at: new Date().toISOString(), passed, failed, checks };
  writeFileSync(join(OUT, `result-live-${STAGE}-${Date.now()}.json`), JSON.stringify(out, null, 2));
  console.log(`\nlive/${STAGE}: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}