// Per-line online schedules — durable due-row claims + the same execution path
// as a console/API run.
//
// The scheduler never invents an analysis: it pulls a configured source,
// validates/normalizes it (data-source.service), then creates + triggers a
// normal diagnosis run owned by the schedule owner. A DB lease prevents two
// workers from executing the same schedule.
import { randomUUID } from 'node:crypto';
import { db } from '../db/database.mjs';
import { config } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import { requireLineAction, listLines } from './production-line.service.mjs';
import { listDataSources, pullDataSource } from './data-source.service.mjs';
import { ANALYSIS_INTENTS } from '../engine/claude-client.mjs';
import { createDiagnosisRun, triggerDiagnosis } from './diagnosis.service.mjs';
import { attachRun } from './line-api-registry.mjs';
import { buildWatchQuestion } from './watch-prompt.mjs';
import { publishServerEvent } from '../transport/event-bus.mjs';
import { compactBeforeCycle, snapshotDigestForRun } from './watch-session.service.mjs';

const SOURCE_ID = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const PARAM_KEY = /^[A-Za-z0-9_.-]{1,40}$/;
const HARNESSES = new Set(['claude', 'omp', 'codex', 'opencode', 'goose', 'mock']);
const DEFAULT_POLICY = Object.freeze({ mode: 'on_demand', own_line: true, references: [] });
const DEFAULT_TICK_MS = 15_000;
const LEASE_SECONDS = 90;
const MIN_CADENCE = 30;
const MAX_CADENCE = 7 * 24 * 60 * 60;

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const nowIso = (date = new Date()) => date.toISOString();

const byId = db.prepare('SELECT * FROM data_schedules WHERE schedule_id = ?');
const byLine = db.prepare('SELECT * FROM data_schedules WHERE line_id = ? ORDER BY created_at DESC');
const dueRows = db.prepare(`SELECT * FROM data_schedules
  WHERE enabled = 1 AND (next_run_at IS NULL OR next_run_at <= ?)
    AND (lease_until IS NULL OR lease_until < ?)
  ORDER BY next_run_at ASC LIMIT 5`);
// Scoped claim (test seam + future per-line worker sharding): only rows of one
// line are leased, so a test ticking fast never consumes another line's work.
const dueRowsForLine = db.prepare(`SELECT * FROM data_schedules
  WHERE line_id = ? AND enabled = 1 AND (next_run_at IS NULL OR next_run_at <= ?)
    AND (lease_until IS NULL OR lease_until < ?)
  ORDER BY next_run_at ASC LIMIT 5`);
const insertRun = db.prepare(`INSERT INTO data_schedule_runs (schedule_id, run_id, status, started_at, finished_at, error)
  VALUES (@schedule_id, @run_id, @status, @started_at, @finished_at, @error)`);
const listRunsStmt = db.prepare('SELECT * FROM data_schedule_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT 50');

function view(row) {
  if (!row) return null;
  return {
    schedule_id: row.schedule_id,
    line_id: row.line_id,
    source_id: row.source_id,
    intent: row.intent,
    harness: row.harness,
    cadence_seconds: row.cadence_seconds,
    params: JSON.parse(row.params_json || '{}'),
    knowledge_policy: JSON.parse(row.knowledge_policy_json || '{}'),
    question: row.question ?? null,
    report_language: row.report_language,
    timeout_minutes: row.timeout_minutes ?? null,
    enabled: row.enabled === 1,
    next_run_at: row.next_run_at,
    last_run_id: row.last_run_id,
    last_status: row.last_status,
    last_error: row.last_error,
    owner_user_id: row.owner_user_id,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function lineRow(lineId) {
  return db.prepare('SELECT line_id, name FROM production_lines WHERE line_id = ?').get(lineId) || null;
}

function requireSave(actor, lineId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'manage');
  return lineRow(lineId);
}

function requireRead(actor, lineId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'read');
}

function sourceForLine(sourceId, lineId) {
  if (typeof sourceId !== 'string' || !SOURCE_ID.test(sourceId)) {
    fail(400, 'SCHEDULE_SOURCE_INVALID', 'sourceId 无效');
  }
  const source = listDataSources().find((entry) => entry.source_id === sourceId);
  if (!source) fail(404, 'DATA_SOURCE_UNKNOWN', `未配置数据源: ${sourceId}`);
  if (!source.default_line_id) {
    fail(409, 'DATA_SOURCE_LINE_UNBOUND', '调度数据源必须绑定 default_line_id 到目标产线');
  }
  if (source.default_line_id !== lineId) {
    fail(409, 'DATA_SOURCE_LINE_MISMATCH', '数据源不属于该产线');
  }
  return source;
}

function cadence(value) {
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < MIN_CADENCE || seconds > MAX_CADENCE) {
    fail(400, 'SCHEDULE_CADENCE_INVALID', `cadence_seconds 须为 ${MIN_CADENCE}–${MAX_CADENCE} 的整数`);
  }
  return seconds;
}

function flatParams(value) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) fail(400, 'SCHEDULE_PARAMS_INVALID', 'params 必须是扁平对象');
  if (Object.keys(value).length > 20) fail(400, 'SCHEDULE_PARAMS_INVALID', 'params 最多 20 个键');
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (!PARAM_KEY.test(key)) fail(400, 'SCHEDULE_PARAMS_INVALID', `无效参数: ${key}`);
    if (typeof val === 'string') out[key] = val.slice(0, 500);
    else if (typeof val === 'number' && Number.isFinite(val)) out[key] = val;
    else if (typeof val === 'boolean') out[key] = val;
    else fail(400, 'SCHEDULE_PARAMS_INVALID', `参数 ${key} 必须是字符串/数字/布尔`);
  }
  return out;
}

// `shared` uses the same shape as production-line.normalizeKnowledgeBinding:
// { enabled, kinds?: ['experience'|'memory_excerpt'], limit?: 1..10 }. It lets
// a scheduled run retrieve published shared-partition experience on demand
// (previously only console/API runs could opt in; schedules silently dropped it).
function policyShared(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)
      || typeof value.enabled !== 'boolean'
      || Object.keys(value).some((key) => !['enabled', 'kinds', 'limit'].includes(key))) {
    fail(400, 'SCHEDULE_POLICY_INVALID', 'knowledgePolicy.shared 需要 enabled（可选 kinds/limit）');
  }
  const kinds = value.kinds === undefined ? ['experience', 'memory_excerpt'] : value.kinds;
  if (!Array.isArray(kinds) || kinds.length === 0 || kinds.length > 2
      || kinds.some((kind) => !['experience', 'memory_excerpt'].includes(kind))) {
    fail(400, 'SCHEDULE_POLICY_INVALID', 'knowledgePolicy.shared.kinds 仅支持 experience/memory_excerpt');
  }
  const limit = value.limit === undefined ? 5 : Number(value.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 10) {
    fail(400, 'SCHEDULE_POLICY_INVALID', 'knowledgePolicy.shared.limit 须为 1–10 的整数');
  }
  return { enabled: value.enabled, kinds: [...new Set(kinds)], limit };
}

function policy(value) {
  if (value === undefined || value === null) value = { ...DEFAULT_POLICY, references: [] };
  if (typeof value !== 'object' || Array.isArray(value)
      || !['on_demand', 'disabled'].includes(value.mode)
      || typeof value.own_line !== 'boolean') {
    fail(400, 'SCHEDULE_POLICY_INVALID', 'knowledgePolicy 需要 mode/own_line');
  }
  if (value.mode === 'on_demand' && process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME !== '1') {
    fail(409, 'SCHEDULE_KNOWLEDGE_UNTRUSTED',
      '按需记忆调度需要受信运行时（IDD_TRUSTED_KNOWLEDGE_RUNTIME=1）；请改用 disabled 或配置受信单租户环境');
  }
  const shared = policyShared(value.shared);
  return {
    mode: value.mode, own_line: value.own_line, references: [],
    ...(shared ? { shared } : {}),
  };
}

function intent(value) {
  if (!Object.hasOwn(ANALYSIS_INTENTS, value)) fail(400, 'SCHEDULE_INTENT_INVALID', `未知分析意图: ${value}`);
  return value;
}

export function listSchedules(actor, { lineId } = {}) {
  if (lineId) {
    requireRead(actor, lineId);
    return byLine.all(lineId).map(view);
  }
  const lines = listLines(actor).map((line) => line.line_id);
  if (lines.length === 0) return [];
  const placeholders = lines.map(() => '?').join(',');
  return db.prepare(`SELECT * FROM data_schedules WHERE line_id IN (${placeholders}) ORDER BY created_at DESC`)
    .all(...lines).map(view);
}

export function getSchedule(actor, scheduleId) {
  const row = byId.get(String(scheduleId || ''));
  if (!row) fail(404, 'SCHEDULE_NOT_FOUND', '调度不存在');
  requireRead(actor, row.line_id);
  return view(row);
}

export const createSchedule = db.transaction((actor, body = {}) => {
  const line = requireSave(actor, body.lineId);
  const source = sourceForLine(body.sourceId, line.line_id);
  const seconds = cadence(body.cadence_seconds ?? body.cadenceSeconds);
  const params = flatParams(body.params);
  // A declared parameter without a default must be supplied once here: the
  // scheduler has no one to ask at tick time.
  const windowParams = new Set(source.time_range ? [source.time_range.start_param, source.time_range.end_param] : []);
  const missing = (source.param_specs || [])
    .filter((param) => param.required && param.default === undefined && !windowParams.has(param.name))
    .map((param) => param.name)
    .filter((name) => !Object.hasOwn(params, name));
  if (missing.length) {
    fail(400, 'SCHEDULE_PARAMS_REQUIRED', `数据源有必填参数未提供: ${missing.join(', ')}（请在 params 中给出）`);
  }
  const scheduleId = randomUUID();
  const now = new Date();
  db.prepare(`INSERT INTO data_schedules
    (schedule_id, line_id, source_id, intent, harness, cadence_seconds, params_json,
     knowledge_policy_json, question, report_language, timeout_minutes, enabled,
     next_run_at, owner_user_id, created_at, updated_at)
    VALUES (@schedule_id, @line_id, @source_id, @intent, @harness, @cadence_seconds, @params_json,
     @knowledge_policy_json, @question, @report_language, @timeout_minutes, 1,
     @next_run_at, @owner_user_id, @created_at, @created_at)`)
    .run({
      schedule_id: scheduleId,
      line_id: line.line_id,
      source_id: source.source_id,
      intent: intent(body.intent || source.default_intent || 'quick-screen'),
      harness: HARNESSES.has(body.harness) ? body.harness : 'omp',
      cadence_seconds: seconds,
      params_json: JSON.stringify(params),
      knowledge_policy_json: JSON.stringify(policy(body.knowledgePolicy)),
      question: typeof body.question === 'string' ? body.question.slice(0, 2000) : null,
      report_language: body.reportLanguage === 'en' ? 'en' : 'zh',
      timeout_minutes: Number(body.timeoutMinutes) > 0 ? Number(body.timeoutMinutes) : 15,
      next_run_at: body.startNow === true ? nowIso(now) : nowIso(new Date(now.getTime() + seconds * 1000)),
      owner_user_id: actor.id,
      created_at: nowIso(now),
    });
  logger.info(`Schedule created: ${scheduleId} line=${line.line_id} source=${source.source_id} every ${seconds}s`, { context: 'Scheduler' });
  return view(byId.get(scheduleId));
}).immediate;

export const updateSchedule = db.transaction((actor, scheduleId, patch = {}) => {
  const row = byId.get(String(scheduleId || ''));
  if (!row) fail(404, 'SCHEDULE_NOT_FOUND', '调度不存在');
  requireSave(actor, row.line_id);
  const next = {
    cadence_seconds: patch.cadence_seconds ?? patch.cadenceSeconds ?? row.cadence_seconds,
    params_json: patch.params === undefined ? row.params_json : JSON.stringify(flatParams(patch.params)),
    knowledge_policy_json: patch.knowledgePolicy === undefined
      ? row.knowledge_policy_json : JSON.stringify(policy(patch.knowledgePolicy)),
    question: patch.question === undefined ? row.question : (typeof patch.question === 'string' ? patch.question.slice(0, 2000) : null),
    report_language: patch.reportLanguage === undefined ? row.report_language : (patch.reportLanguage === 'en' ? 'en' : 'zh'),
    timeout_minutes: patch.timeoutMinutes === undefined ? row.timeout_minutes : (Number(patch.timeoutMinutes) > 0 ? Number(patch.timeoutMinutes) : null),
    intent: patch.intent === undefined ? row.intent : intent(patch.intent),
    harness: patch.harness === undefined ? row.harness : (HARNESSES.has(patch.harness) ? patch.harness : fail(400, 'SCHEDULE_HARNESS_INVALID', 'harness 不受支持')),
  };
  next.cadence_seconds = cadence(next.cadence_seconds);
  db.prepare(`UPDATE data_schedules SET cadence_seconds=@cadence_seconds, params_json=@params_json,
    knowledge_policy_json=@knowledge_policy_json, question=@question, report_language=@report_language,
    timeout_minutes=@timeout_minutes, intent=@intent, harness=@harness, updated_at=@updated_at
    WHERE schedule_id=@schedule_id`).run({
    ...next, schedule_id: row.schedule_id, updated_at: nowIso(),
  });
  return view(byId.get(row.schedule_id));
}).immediate;

export const setScheduleEnabled = db.transaction((actor, scheduleId, enabled) => {
  const row = byId.get(String(scheduleId || ''));
  if (!row) fail(404, 'SCHEDULE_NOT_FOUND', '调度不存在');
  requireSave(actor, row.line_id);
  const now = new Date();
  db.prepare('UPDATE data_schedules SET enabled=?, next_run_at=?, lease_until=NULL, updated_at=? WHERE schedule_id=?')
    .run(enabled ? 1 : 0, enabled ? nowIso(now) : row.next_run_at, nowIso(now), row.schedule_id);
  return view(byId.get(row.schedule_id));
}).immediate;

export const deleteSchedule = db.transaction((actor, scheduleId) => {
  const row = byId.get(String(scheduleId || ''));
  if (!row) fail(404, 'SCHEDULE_NOT_FOUND', '调度不存在');
  requireSave(actor, row.line_id);
  db.prepare('DELETE FROM data_schedule_runs WHERE schedule_id = ?').run(row.schedule_id);
  db.prepare('DELETE FROM data_schedules WHERE schedule_id = ?').run(row.schedule_id);
  return { schedule_id: row.schedule_id, deleted: true };
}).immediate;

export function listScheduleRuns(actor, scheduleId) {
  const row = byId.get(String(scheduleId || ''));
  if (!row) fail(404, 'SCHEDULE_NOT_FOUND', '调度不存在');
  requireRead(actor, row.line_id);
  return listRunsStmt.all(row.schedule_id);
}

function claimDue(now, lineId = null) {
  return db.transaction(() => {
    const due = lineId ? dueRowsForLine.all(lineId, now, now) : dueRows.all(now, now);
    const lease = new Date(Date.parse(now) + LEASE_SECONDS * 1000).toISOString();
    for (const row of due) {
      db.prepare('UPDATE data_schedules SET lease_until=?, updated_at=? WHERE schedule_id=?')
        .run(lease, now, row.schedule_id);
    }
    return due;
  }).immediate();
}

// ── Watchdog execution (watchdog plan PR3) ─────────────────────────────────
// A kind='watch' schedule pulls INCREMENTALLY for its line, renders the
// policy's task brief plus the unattended discipline into the run question,
// and skips the analysis when the source returns an already-seen window
// (duplicate) — an unattended loop must not burn budget on identical data.

const watchPolicyByLine = db.prepare('SELECT * FROM watch_policies WHERE line_id = ?');

function watchSceneName(lineId) {
  return `watch_${String(lineId).replace(/[^a-z0-9]/gi, '')}`;
}

async function executeWatchSchedule(row, deps) {
  const owner = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(row.owner_user_id);
  const line = lineRow(row.line_id);
  if (!owner || !line) throw Object.assign(new Error('调度归属用户或产线不存在'), { code: 'SCHEDULE_OWNER_MISSING' });
  const policyRow = watchPolicyByLine.get(row.line_id);
  if (!policyRow || policyRow.enabled !== 1) {
    throw Object.assign(new Error('值守策略未启用'), { code: 'WATCH_POLICY_DISABLED', status: 409 });
  }
  const startedAt = nowIso();
  // Step 0 (plan PR4): compress the 值班会话 BEFORE this cycle and inject the
  // digest into the run question. Compaction failures never block the cycle.
  let digest = null;
  try {
    digest = compactBeforeCycle(row.line_id);
  } catch (err) {
    logger.warn(`Watch session compaction failed for line ${row.line_id}: ${err.message}`, { context: 'Watch' });
  }
  const pulled = await deps.pull({
    user: owner,
    sourceId: row.source_id,
    params: JSON.parse(row.params_json || '{}'),
    incremental: true,
    lineId: row.line_id,
    purpose: 'watch',
  });
  const window = pulled.incremental?.window ?? {
    from: pulled.validation?.start ?? null,
    to: pulled.validation?.end ?? null,
  };
  const next = new Date(Date.parse(startedAt) + row.cadence_seconds * 1000).toISOString();

  // An empty window (the line produced nothing new) and an already-seen window
  // are both skips: no analysis budget is spent on data that cannot show change.
  const reason = pulled.incremental?.empty ? 'empty_window'
    : (pulled.incremental?.duplicate ? 'duplicate_window' : null);
  if (reason) {
    return skipWatchCycle({ row, reason, window, next, startedAt });
  }

  const question = buildWatchQuestion({
    taskBrief: policyRow.task_brief,
    lineName: line.name,
    window: { ...window, rows: pulled.validation?.rows ?? null },
    date: startedAt.slice(0, 10),
    sessionDigest: digest?.text,
  });
  const created = deps.createRun({
    dataPath: pulled.data_path,
    sceneName: watchSceneName(row.line_id),
    analysisIntent: 'online-diagnosis',
    harness: row.harness,
    lineId: row.line_id,
    knowledgePolicy: JSON.parse(row.knowledge_policy_json || '{}'),
    userQuestion: question,
    reportLanguage: row.report_language,
    timeoutMinutes: row.timeout_minutes || undefined,
    executeImmediately: true,
    userId: owner.id,
    ownerUserId: owner,
  });
  // Audit trail: attach the created run to the pull row + snapshot the digest.
  try { attachRun(pulled.call_id, created.runId); } catch { /* best effort */ }
  try { snapshotDigestForRun(created.runId, digest?.digest ?? null); } catch { /* best effort */ }
  deps.trigger(created.runId, owner);
  insertRun.run({
    schedule_id: row.schedule_id, run_id: created.runId, status: 'started',
    started_at: startedAt, finished_at: null, error: null,
  });
  db.prepare(`UPDATE data_schedules SET lease_until=NULL, next_run_at=?, last_run_id=?,
    last_status='started', last_error=NULL, updated_at=? WHERE schedule_id=?`)
    .run(next, created.runId, startedAt, row.schedule_id);
  logger.info(`Watch fired: ${row.schedule_id} → run ${created.runId} (${window.from}..${window.to})`, { context: 'Watch' });
  publishServerEvent('watch_cycle', {
    line_id: row.line_id, schedule_id: row.schedule_id, run_id: created.runId,
    status: 'started', window,
  });
  return { schedule_id: row.schedule_id, run_id: created.runId, status: 'started', window, next_run_at: next };
}

/** Record a watch cycle that produced no run (duplicate / empty window) and wait for the next cadence. */
function skipWatchCycle({ row, reason, window, next, startedAt }) {
  insertRun.run({
    schedule_id: row.schedule_id, run_id: null, status: 'skipped',
    started_at: startedAt, finished_at: startedAt, error: reason,
  });
  db.prepare(`UPDATE data_schedules SET lease_until=NULL, next_run_at=?, last_status='skipped',
    last_error=?, updated_at=? WHERE schedule_id=?`)
    .run(next, reason, startedAt, row.schedule_id);
  logger.info(`Watch skipped (${reason}): ${row.schedule_id} ${window.from}..${window.to}`, { context: 'Watch' });
  publishServerEvent('watch_cycle', {
    line_id: row.line_id, schedule_id: row.schedule_id, run_id: null,
    status: 'skipped', reason, window,
  });
  return { schedule_id: row.schedule_id, status: 'skipped', reason, window, next_run_at: next };
}

/** Consecutive watch failures (skipped windows are neutral) → auto-pause. */
function maybeAutoPauseWatch(row) {
  if (row.kind !== 'watch') return false;
  const rows = db.prepare(`SELECT status FROM data_schedule_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT 5`).all(row.schedule_id);
  let consecutive = 0;
  for (const r of rows) {
    if (r.status === 'failed') consecutive += 1;
    else if (r.status === 'skipped') continue;
    else break;
  }
  if (consecutive < 3) return false;
  const now = nowIso();
  db.prepare(`UPDATE data_schedules SET enabled=0, lease_until=NULL, last_status='auto_paused', updated_at=? WHERE schedule_id=?`)
    .run(now, row.schedule_id);
  db.prepare('UPDATE watch_policies SET enabled=0, updated_at=? WHERE line_id=?').run(now, row.line_id);
  logger.warn(`Watch auto-paused after ${consecutive} consecutive failures: ${row.schedule_id} (line=${row.line_id})`, { context: 'Watch' });
  publishServerEvent('watch_health', {
    line_id: row.line_id, schedule_id: row.schedule_id, status: 'auto_paused',
    consecutive_failures: consecutive,
  });
  return true;
}

/**
 * Reconcile a schedule's run row with the run's TERMINAL state (watchdog
 * hotfix 2026-12-12): the scheduler marks 'started' at dispatch time, but the
 * child run finishes later. Without this, `last_status` stays 'started'
 * forever and provider failures can never trip the consecutive-failure
 * auto-pause. Called best-effort from the diagnosis completion chokepoint.
 */
export function reconcileRunOutcome(runId, { status, error = null } = {}) {
  const row = db.prepare('SELECT * FROM data_schedule_runs WHERE run_id = ? ORDER BY id DESC LIMIT 1').get(String(runId || ''));
  if (!row) return null;
  const sched = byId.get(row.schedule_id);
  if (!sched) return null;
  const now = nowIso();
  const ok = status === 'completed';
  const message = ok ? null : String(error || status || 'failed').slice(0, 500);
  db.prepare('UPDATE data_schedule_runs SET status=?, finished_at=?, error=? WHERE id=?')
    .run(ok ? 'completed' : 'failed', now, message, row.id);
  db.prepare(`UPDATE data_schedules SET last_status=?, last_error=?, updated_at=? WHERE schedule_id=?`)
    .run(ok ? 'completed' : 'failed', message, now, row.schedule_id);
  const autoPaused = ok ? false : maybeAutoPauseWatch(sched);
  return { schedule_id: row.schedule_id, status: ok ? 'completed' : 'failed', auto_paused: autoPaused };
}

async function executeSchedule(row, deps) {
  if (row.kind === 'watch') return executeWatchSchedule(row, deps);
  const owner = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(row.owner_user_id);
  const line = lineRow(row.line_id);
  if (!owner || !line) throw Object.assign(new Error('调度归属用户或产线不存在'), { code: 'SCHEDULE_OWNER_MISSING' });
  const startedAt = nowIso();
  const pulled = await deps.pull({
    user: owner,
    sourceId: row.source_id,
    params: JSON.parse(row.params_json || '{}'),
    purpose: 'schedule',
    // Contract tools land each window in its own folder (legacy sources ignore
    // this), so the run's input is exactly this dataset plus its sidecars.
    target: { kind: 'bundle' },
  });
  const created = deps.createRun({
    // A pre-pulled bundle is analysed as a folder (report_context travels with
    // the CSV); the shared cache folder of a legacy source would mix windows.
    ...(pulled.landing === 'bundle'
      ? { folderPath: String(pulled.data_path || '').replace(/\\/g, '/').split('/').slice(0, -1).join('/') }
      : { dataPath: pulled.data_path }),
    sceneName: `online_${row.line_id.replace(/[^a-z0-9]/gi, '')}`,
    analysisIntent: row.intent,
    harness: row.harness,
    lineId: row.line_id,
    knowledgePolicy: JSON.parse(row.knowledge_policy_json || '{}'),
    userQuestion: row.question || undefined,
    reportLanguage: row.report_language,
    timeoutMinutes: row.timeout_minutes || undefined,
    executeImmediately: true,
    userId: owner.id,
    ownerUserId: owner,
  });
  try { attachRun(pulled.call_id, created.runId); } catch { /* best effort */ }
  deps.trigger(created.runId, owner);
  insertRun.run({
    schedule_id: row.schedule_id, run_id: created.runId, status: 'started',
    started_at: startedAt, finished_at: null, error: null,
  });
  const next = new Date(Date.parse(startedAt) + row.cadence_seconds * 1000).toISOString();
  db.prepare(`UPDATE data_schedules SET lease_until=NULL, next_run_at=?, last_run_id=?,
    last_status='started', last_error=NULL, updated_at=? WHERE schedule_id=?`)
    .run(next, created.runId, startedAt, row.schedule_id);
  logger.info(`Schedule fired: ${row.schedule_id} → run ${created.runId}`, { context: 'Scheduler' });
  return { schedule_id: row.schedule_id, run_id: created.runId, status: 'started', next_run_at: next };
}

async function recordFailure(row, err, deps) {
  const now = nowIso();
  const backoff = Math.min(Math.max(row.cadence_seconds, 300) * 2, 3600);
  const next = new Date(Date.now() + backoff * 1000).toISOString();
  const message = String(err?.message || err).slice(0, 500);
  insertRun.run({
    schedule_id: row.schedule_id, run_id: null, status: 'failed',
    started_at: now, finished_at: now, error: message,
  });
  db.prepare(`UPDATE data_schedules SET lease_until=NULL, next_run_at=?, last_status='failed',
    last_error=?, updated_at=? WHERE schedule_id=?`).run(next, message, now, row.schedule_id);
  logger.warn(`Schedule failed: ${row.schedule_id} — ${message}`, { context: 'Scheduler' });
  // Unattended loops must fail closed: 3 consecutive failures disarm.
  const autoPaused = maybeAutoPauseWatch(row);
  return { schedule_id: row.schedule_id, status: 'failed', error: message, next_run_at: next, ...(autoPaused ? { auto_paused: true } : {}) };
}

let lastTickAt = null;
let lastTickError = null;
let timer = null;
let ticking = false;

export async function tickSchedules(now = nowIso(), overrides = {}) {
  if (ticking) return { skipped: 'busy' };
  ticking = true;
  const deps = {
    pull: overrides.pull || pullDataSource,
    createRun: overrides.createRun || createDiagnosisRun,
    trigger: overrides.trigger || triggerDiagnosis,
  };
  lastTickAt = now;
  lastTickError = null;
  const results = [];
  try {
    for (const row of claimDue(now, overrides.lineId ?? null)) {
      try {
        results.push(await executeSchedule(row, deps));
      } catch (err) {
        results.push(await recordFailure(row, err, deps));
      }
    }
    return { now, fired: results.length, results };
  } catch (err) {
    lastTickError = String(err.message || err);
    throw err;
  } finally {
    ticking = false;
  }
}

export async function runScheduleNow(actor, scheduleId, overrides = {}) {
  const row = byId.get(String(scheduleId || ''));
  if (!row) fail(404, 'SCHEDULE_NOT_FOUND', '调度不存在');
  requireSave(actor, row.line_id);
  const deps = {
    pull: overrides.pull || pullDataSource,
    createRun: overrides.createRun || createDiagnosisRun,
    trigger: overrides.trigger || triggerDiagnosis,
  };
  try {
    return await executeSchedule(row, deps);
  } catch (err) {
    // Same bookkeeping as the ticker path: a manual cycle that fails at the
    // pull/create step must still land in the schedule history (last_error,
    // data_schedule_runs row, consecutive-failure auto-pause) — otherwise the
    // operator only sees a generic HTTP error and the row keeps its old status.
    await recordFailure(row, err, deps);
    throw err;
  }
}

export function schedulerHealth() {
  const now = nowIso();
  const due = db.prepare(`SELECT COUNT(*) AS n FROM data_schedules
    WHERE enabled=1 AND (next_run_at IS NULL OR next_run_at <= ?)`).get(now)?.n ?? 0;
  const enabled = db.prepare('SELECT COUNT(*) AS n FROM data_schedules WHERE enabled=1').get()?.n ?? 0;
  const failed = db.prepare(`SELECT COUNT(*) AS n FROM data_schedule_runs
    WHERE status='failed' AND started_at >= datetime('now','-1 day')`).get()?.n ?? 0;
  // Watch dimension: armed vs auto-paused (PR3 fail-closed visibility).
  const watchArmed = db.prepare("SELECT COUNT(*) AS n FROM data_schedules WHERE kind='watch' AND enabled=1").get()?.n ?? 0;
  const watchPaused = db.prepare("SELECT COUNT(*) AS n FROM data_schedules WHERE kind='watch' AND last_status='auto_paused'").get()?.n ?? 0;
  return {
    status: lastTickError ? 'warn' : 'ok', enabled, due, failed_24h: failed,
    last_tick_at: lastTickAt, last_error: lastTickError,
    watch: { armed: watchArmed, auto_paused: watchPaused },
  };
}

export function startScheduler() {
  if (timer) return;
  const configured = Number(config.diagnosis?.schedule_tick_ms);
  if (configured === 0) {
    logger.info('Scheduler worker disabled (diagnosis.schedule_tick_ms=0); run-now remains available', { context: 'Scheduler' });
    return;
  }
  const tickMs = configured > 0 ? configured : DEFAULT_TICK_MS;
  timer = setInterval(() => {
    tickSchedules().catch((err) => logger.warn(`Scheduler tick failed: ${err.message}`, { context: 'Scheduler' }));
  }, tickMs);
  timer.unref?.();
  logger.info(`Scheduler started (tick=${tickMs}ms)`, { context: 'Scheduler' });
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
