// Watch policies — one per production line (watchdog plan PR2).
//
// A policy is the operator-facing contract for unattended watch: cadence, the
// user-authored task brief (templated, rendered by the watch runner in PR3),
// routing/threshold overrides, quiet hours, escalation rules and the值班会话
// digest budgets. Enabling a policy materialises a `data_schedules` row with
// kind='watch' — the scheduler's lease/backoff machinery is reused unchanged.
//
// Contract guarantees:
//   - Only the line's manage members can read/write/enable.
//   - A watch schedule never exists without a policy (disable leaves the row,
//     the runner just stops being due).
//   - run-now answers 501 WATCH_NOT_READY until the watch runner lands (PR3);
//     the contract is frozen now so external callers can integrate early.
import { randomUUID } from 'node:crypto';
import { db } from '../db/database.mjs';
import logger from '../utils/logger.mjs';
import { requireLineAction, listLines } from './production-line.service.mjs';
import { listDataSources } from './data-source.service.mjs';
import { ANALYSIS_INTENTS } from '../engine/claude-client.mjs';
import { supportsMemoryTools } from './knowledge-runtime.service.mjs';
import { runScheduleNow } from './schedule.service.mjs';
import { config } from '../../../../config/loader.mjs';

/**
 * Run budget (minutes) for a watch-cycle online-diagnosis run. The budget used
 * to be a hard-coded 15 min, which cut a productive qwen-flash watch run at
 * 921 s just before report.md (round-6 acceptance 2026-12-20; the same intent
 * finished in ~26 min as a manual run). Configurable via
 * diagnosis.watch_timeout_minutes, default 45.
 */
function watchTimeoutMinutes() {
  const n = Number(config.diagnosis?.watch_timeout_minutes);
  return Number.isFinite(n) && n > 0 ? n : 45;
}

const HARNESSES = new Set(['claude', 'omp', 'codex', 'opencode', 'goose', 'mock']);
const INTENTS = new Set(Object.keys(ANALYSIS_INTENTS));
const WATCH_INTENT = 'online-diagnosis';

/** Template variables a task brief may use; unknown names survive verbatim. */
export const WATCH_TEMPLATE_VARS = Object.freeze([
  'line_name', 'window_from', 'window_to', 'window_rows', 'session_digest', 'date',
]);
const TEMPLATE_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const nowIso = () => new Date().toISOString();

let stmts = null;
function S() {
  if (stmts) return stmts;
  stmts = {
    get: db.prepare('SELECT * FROM watch_policies WHERE line_id = ?'),
    watchSchedule: db.prepare("SELECT * FROM data_schedules WHERE line_id = ? AND kind = 'watch' ORDER BY created_at DESC LIMIT 1"),
  };
  return stmts;
}

// ── field validators (each fails with a field-scoped message) ──────────────

function text(value, field, max) {
  if (typeof value !== 'string') fail(400, 'WATCH_POLICY_INVALID', `${field} 必须是字符串`);
  const trimmed = value.trim();
  if (!trimmed) fail(400, 'WATCH_POLICY_INVALID', `${field} 不能为空`);
  if (trimmed.length > max) fail(400, 'WATCH_POLICY_INVALID', `${field} 不能超过 ${max} 字符`);
  return trimmed;
}

function intRange(value, field, min, max, fallback) {
  if (value === undefined || value === null) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    fail(400, 'WATCH_POLICY_INVALID', `${field} 须为 ${min}–${max} 的整数`);
  }
  return n;
}

function plainObject(value, field, { maxKeys = 40 } = {}) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) fail(400, 'WATCH_POLICY_INVALID', `${field} 必须是对象`);
  const keys = Object.keys(value);
  if (keys.length > maxKeys) fail(400, 'WATCH_POLICY_INVALID', `${field} 最多 ${maxKeys} 个键`);
  return value;
}

function thresholdOverrides(value) {
  const obj = plainObject(value, 'threshold_overrides');
  if (!obj) return null;
  for (const [rule, overrides] of Object.entries(obj)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{1,60}$/.test(rule)) {
      fail(400, 'WATCH_POLICY_INVALID', `threshold_overrides.${rule} 规则名无效`);
    }
    if (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides)) {
      fail(400, 'WATCH_POLICY_INVALID', `threshold_overrides.${rule} 必须是对象`);
    }
    for (const [key, val] of Object.entries(overrides)) {
      if (typeof val !== 'number' || !Number.isFinite(val)) {
        fail(400, 'WATCH_POLICY_INVALID', `threshold_overrides.${rule}.${key} 必须是数字`);
      }
    }
  }
  return obj;
}

function routeOverrides(value) {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length > 10) {
    fail(400, 'WATCH_POLICY_INVALID', 'route_overrides 必须是最多 10 条的数组');
  }
  return value.map((entry, i) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      fail(400, 'WATCH_POLICY_INVALID', `route_overrides[${i}] 必须是对象`);
    }
    const allowed = ['match', 'intent', 'priority'];
    if (Object.keys(entry).some((k) => !allowed.includes(k))) {
      fail(400, 'WATCH_POLICY_INVALID', `route_overrides[${i}] 只允许 match/intent/priority`);
    }
    if (!INTENTS.has(entry.intent)) {
      fail(400, 'WATCH_POLICY_INVALID', `route_overrides[${i}].intent 不在支持的分析意图内`);
    }
    const match = entry.match;
    if (match !== undefined) {
      if (!match || typeof match !== 'object' || Array.isArray(match)) {
        fail(400, 'WATCH_POLICY_INVALID', `route_overrides[${i}].match 必须是对象`);
      }
      const mAllowed = ['rule_name', 'check_type', 'severity_min', 'parameter'];
      if (Object.keys(match).some((k) => !mAllowed.includes(k))) {
        fail(400, 'WATCH_POLICY_INVALID', `route_overrides[${i}].match 只允许 rule_name/check_type/severity_min/parameter`);
      }
      if (match.severity_min !== undefined && !['warn', 'high'].includes(match.severity_min)) {
        fail(400, 'WATCH_POLICY_INVALID', `route_overrides[${i}].match.severity_min 须为 warn|high`);
      }
    }
    const priority = entry.priority === undefined ? 50 : intRange(entry.priority, `route_overrides[${i}].priority`, 0, 100, 50);
    return { match: match ?? {}, intent: entry.intent, priority };
  });
}

function quietHours(value) {
  const obj = plainObject(value, 'quiet_hours', { maxKeys: 2 });
  if (!obj) return null;
  const time = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!time.test(String(obj.start || '')) || !time.test(String(obj.end || ''))) {
    fail(400, 'WATCH_POLICY_INVALID', 'quiet_hours 须为 {start:"HH:MM",end:"HH:MM"}');
  }
  if (Object.keys(obj).some((k) => !['start', 'end'].includes(k))) {
    fail(400, 'WATCH_POLICY_INVALID', 'quiet_hours 只允许 start/end');
  }
  return { start: obj.start, end: obj.end };
}

function escalation(value) {
  // Watchdog ships escalation ON by default (2nd high window → advisory);
  // explicit `escalate_to: null` disables it, omitted keeps the default.
  const obj = plainObject(value === undefined || value === null ? {} : value, 'escalation', { maxKeys: 3 });
  if (Object.keys(obj).some((k) => !['same_signature_window_h', 'max_dispatches', 'escalate_to'].includes(k))) {
    fail(400, 'WATCH_POLICY_INVALID', 'escalation 只允许 same_signature_window_h/max_dispatches/escalate_to');
  }
  const windowH = intRange(obj.same_signature_window_h, 'escalation.same_signature_window_h', 1, 168, 24);
  const maxDispatches = intRange(obj.max_dispatches, 'escalation.max_dispatches', 1, 10, 1);
  let escalateTo;
  if (!Object.hasOwn(obj, 'escalate_to')) escalateTo = 'improvement-advisory';
  else if (obj.escalate_to === null) escalateTo = null;
  else if (INTENTS.has(obj.escalate_to)) escalateTo = obj.escalate_to;
  else fail(400, 'WATCH_POLICY_INVALID', 'escalation.escalate_to 不在支持的分析意图内');
  return { same_signature_window_h: windowH, max_dispatches: maxDispatches, escalate_to: escalateTo };
}

/** Unknown template variables are preserved verbatim and surfaced as hints. */
export function templateHints(brief) {
  const hints = [];
  if (typeof brief !== 'string') return hints;
  for (const match of brief.matchAll(TEMPLATE_RE)) {
    if (!WATCH_TEMPLATE_VARS.includes(match[1]) && !hints.includes(match[1])) {
      hints.push(match[1]);
    }
  }
  return hints;
}

/**
 * Resolve the line's bound source when the policy does not name one.
 * A watch source must be a time-window source that is enabled, and its default
 * window must cover the cadence — a longer cadence would leave gaps unwatched.
 */
function resolveWatchSource(lineId, explicitSourceId, { cadenceMinutes = null } = {}) {
  const sources = listDataSources();
  let source;
  if (explicitSourceId) {
    source = sources.find((entry) => entry.source_id === explicitSourceId);
    if (!source) fail(404, 'DATA_SOURCE_UNKNOWN', `未配置数据源: ${explicitSourceId}`);
    if (source.default_line_id !== lineId) {
      fail(409, 'DATA_SOURCE_LINE_MISMATCH', '数据源不属于该产线');
    }
  } else {
    const bound = sources.filter((entry) => entry.default_line_id === lineId);
    if (!bound.length) fail(400, 'WATCH_SOURCE_UNBOUND', '该产线没有绑定命名数据源，请先配置 default_line_id');
    if (bound.length > 1) {
      fail(409, 'WATCH_SOURCE_AMBIGUOUS', `该产线绑定了多个数据源（${bound.map((s) => s.source_id).join(', ')}），请在策略中显式指定 source_id`);
    }
    [source] = bound;
  }
  if (source.enabled === false) fail(409, 'DATA_SOURCE_DISABLED', `数据源已停用: ${source.source_id}`);
  if (source.response_mode === 'file' || (source.profile && source.profile !== 'window')) {
    fail(409, 'WATCH_SOURCE_NOT_WINDOW', '值守只支持时间窗口型数据源；数据表 / 原文件工具请用于调度或手动作业');
  }
  const defaultHours = Number(source.time_range?.default_hours);
  if (cadenceMinutes && Number.isFinite(defaultHours) && cadenceMinutes > defaultHours * 60) {
    fail(409, 'WATCH_CADENCE_TOO_LARGE',
      `值守周期（${cadenceMinutes} 分钟）大于数据源默认窗口（${defaultHours} 小时），会漏看数据；请调大工具的 default_hours 或缩短周期`);
  }
  return source;
}

function view(row) {
  if (!row) return null;
  return {
    line_id: row.line_id,
    source_id: row.source_id ?? null,
    harness: row.harness ?? null,
    enabled: row.enabled === 1,
    cadence_minutes: row.cadence_minutes,
    window_rows: row.window_rows,
    task_brief: row.task_brief,
    threshold_overrides: row.threshold_overrides_json ? JSON.parse(row.threshold_overrides_json) : null,
    route_overrides: row.route_overrides_json ? JSON.parse(row.route_overrides_json) : null,
    quiet_hours: row.quiet_hours_json ? JSON.parse(row.quiet_hours_json) : null,
    escalation: row.escalation_json ? JSON.parse(row.escalation_json) : null,
    auto_resolve_windows: row.auto_resolve_windows,
    session_digest_max_chars: row.session_digest_max_chars,
    session_tail_entries: row.session_tail_entries,
    notify_channel_id: row.notify_channel_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    updated_by: row.updated_by ?? null,
    validation_hints: templateHints(row.task_brief).map((name) => ({
      field: 'task_brief',
      level: 'warn',
      message: `未知模板变量 {{${name}}}，将原样保留`,
    })),
  };
}

export function getWatchPolicy(actor, lineId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'read');
  return view(S().get.get(lineId));
}

// Accept the camelCase aliases the external contract advertises.
const BODY_ALIASES = Object.freeze({
  sourceId: 'source_id', taskBrief: 'task_brief', cadenceMinutes: 'cadence_minutes',
  windowRows: 'window_rows', thresholdOverrides: 'threshold_overrides',
  routeOverrides: 'route_overrides', quietHours: 'quiet_hours',
  autoResolveWindows: 'auto_resolve_windows', sessionDigestMaxChars: 'session_digest_max_chars',
  sessionTailEntries: 'session_tail_entries', notifyChannelId: 'notify_channel_id',
});
function normalizeBody(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = { ...raw };
  for (const [camel, snake] of Object.entries(BODY_ALIASES)) {
    if (Object.hasOwn(out, camel) && !Object.hasOwn(out, snake)) {
      out[snake] = out[camel];
      delete out[camel];
    }
  }
  return out;
}

export const upsertWatchPolicy = db.transaction((actor, lineId, body = {}) => {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'manage');
  const existing = S().get.get(lineId);
  const src = normalizeBody(body);
  const pick = (key, fallback) => (Object.hasOwn(src, key) ? src[key] : fallback);

  const sourceId = pick('source_id', existing?.source_id ?? null);
  const cadenceMinutes = intRange(pick('cadence_minutes', existing?.cadence_minutes ?? 15), 'cadence_minutes', 5, 10080, 15);
  if (sourceId !== null && sourceId !== undefined) resolveWatchSource(lineId, sourceId, { cadenceMinutes }); // shape + line binding + window fit
  const harness = pick('harness', existing?.harness ?? null);
  if (harness !== null && harness !== undefined && !HARNESSES.has(harness)) {
    fail(400, 'WATCH_POLICY_INVALID', 'harness 不受支持');
  }
  const taskBrief = text(pick('task_brief', existing?.task_brief), 'task_brief', 2000);
  const now = nowIso();
  const row = {
    line_id: lineId,
    source_id: sourceId ?? null,
    harness: harness ?? null,
    cadence_minutes: cadenceMinutes,
    window_rows: intRange(pick('window_rows', existing?.window_rows ?? 240), 'window_rows', 50, 20000, 240),
    task_brief: taskBrief,
    threshold_overrides_json: JSON.stringify(thresholdOverrides(pick('threshold_overrides', existing?.threshold_overrides_json ? JSON.parse(existing.threshold_overrides_json) : null))),
    route_overrides_json: JSON.stringify(routeOverrides(pick('route_overrides', existing?.route_overrides_json ? JSON.parse(existing.route_overrides_json) : null))),
    quiet_hours_json: JSON.stringify(quietHours(pick('quiet_hours', existing?.quiet_hours_json ? JSON.parse(existing.quiet_hours_json) : null))),
    escalation_json: JSON.stringify(escalation(pick('escalation', existing?.escalation_json ? JSON.parse(existing.escalation_json) : null))),
    auto_resolve_windows: intRange(pick('auto_resolve_windows', existing?.auto_resolve_windows ?? 3), 'auto_resolve_windows', 1, 50, 3),
    session_digest_max_chars: intRange(pick('session_digest_max_chars', existing?.session_digest_max_chars ?? 1600), 'session_digest_max_chars', 400, 8000, 1600),
    session_tail_entries: intRange(pick('session_tail_entries', existing?.session_tail_entries ?? 8), 'session_tail_entries', 1, 50, 8),
    notify_channel_id: pick('notify_channel_id', existing?.notify_channel_id ?? null) ?? null,
    created_at: existing?.created_at ?? now,
    updated_at: now,
    updated_by: actor.id,
  };
  if (row.notify_channel_id !== null && (typeof row.notify_channel_id !== 'string' || row.notify_channel_id.length > 120)) {
    fail(400, 'WATCH_POLICY_INVALID', 'notify_channel_id 无效');
  }
  db.prepare(`INSERT INTO watch_policies
    (line_id, source_id, harness, enabled, cadence_minutes, window_rows, task_brief,
     threshold_overrides_json, route_overrides_json, quiet_hours_json, escalation_json,
     auto_resolve_windows, session_digest_max_chars, session_tail_entries, notify_channel_id,
     created_at, updated_at, updated_by)
    VALUES (@line_id, @source_id, @harness, @enabled, @cadence_minutes, @window_rows, @task_brief,
     @threshold_overrides_json, @route_overrides_json, @quiet_hours_json, @escalation_json,
     @auto_resolve_windows, @session_digest_max_chars, @session_tail_entries, @notify_channel_id,
     @created_at, @updated_at, @updated_by)
    ON CONFLICT(line_id) DO UPDATE SET
      source_id=excluded.source_id, harness=excluded.harness, cadence_minutes=excluded.cadence_minutes,
      window_rows=excluded.window_rows, task_brief=excluded.task_brief,
      threshold_overrides_json=excluded.threshold_overrides_json, route_overrides_json=excluded.route_overrides_json,
      quiet_hours_json=excluded.quiet_hours_json, escalation_json=excluded.escalation_json,
      auto_resolve_windows=excluded.auto_resolve_windows,
      session_digest_max_chars=excluded.session_digest_max_chars,
      session_tail_entries=excluded.session_tail_entries, notify_channel_id=excluded.notify_channel_id,
      updated_at=excluded.updated_at, updated_by=excluded.updated_by`).run({ ...row, enabled: existing?.enabled ?? 0 });

  // A live watch schedule follows cadence changes immediately.
  const schedule = S().watchSchedule.get(lineId);
  if (schedule) {
    db.prepare(`UPDATE data_schedules SET source_id=?, cadence_seconds=?, harness=?, updated_at=? WHERE schedule_id=?`)
      .run(row.source_id ?? schedule.source_id, row.cadence_minutes * 60, row.harness ?? schedule.harness, now, schedule.schedule_id);
  }
  logger.info(`Watch policy saved: line=${lineId} cadence=${row.cadence_minutes}m enabled=${existing?.enabled === 1}`, { context: 'Watch' });
  return view(S().get.get(lineId));
}).immediate;

/** Materialise/refresh the kind='watch' schedule for this line. */
function ensureWatchSchedule(actor, policyRow) {
  // Re-checked at arm time: the tool may have changed since the policy was saved.
  const source = resolveWatchSource(policyRow.line_id, policyRow.source_id, { cadenceMinutes: policyRow.cadence_minutes });
  const schedule = S().watchSchedule.get(policyRow.line_id);
  const now = nowIso();
  // Watch used to hardcode mode:'on_demand', which the schedule API itself
  // refuses without a trusted runtime — every cycle then died at createRun and
  // the schedule auto-disabled after 3 strikes. Materialise what the runtime
  // AND the chosen harness can actually honour: mock/one-shot engines have no
  // on-demand memory adapter, so they must run with memory disabled instead of
  // failing every cycle.
  const harness = policyRow.harness || 'omp';
  const trustedRuntime = process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME === '1';
  const memoryEnabled = trustedRuntime && supportsMemoryTools(harness);
  const knowledgePolicy = JSON.stringify({ mode: memoryEnabled ? 'on_demand' : 'disabled', own_line: true, references: [] });
  if (schedule) {
    db.prepare(`UPDATE data_schedules SET source_id=?, intent=?, harness=?, cadence_seconds=?,
      knowledge_policy_json=?, timeout_minutes=?, enabled=1, next_run_at=?, lease_until=NULL, last_error=NULL, updated_at=? WHERE schedule_id=?`)
      .run(source.source_id, WATCH_INTENT, harness,
        policyRow.cadence_minutes * 60, knowledgePolicy, watchTimeoutMinutes(), now, now, schedule.schedule_id);
    return db.prepare('SELECT * FROM data_schedules WHERE schedule_id=?').get(schedule.schedule_id);
  }
  const scheduleId = randomUUID();
  db.prepare(`INSERT INTO data_schedules
    (schedule_id, line_id, source_id, intent, harness, cadence_seconds, params_json,
     knowledge_policy_json, question, report_language, timeout_minutes, enabled,
     next_run_at, owner_user_id, created_at, updated_at, kind)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, NULL, 'zh', ?, 1, ?, ?, ?, ?, 'watch')`)
    .run(scheduleId, policyRow.line_id, source.source_id, WATCH_INTENT, harness,
      policyRow.cadence_minutes * 60, knowledgePolicy, watchTimeoutMinutes(),
      now, actor.id, now, now);
  logger.info(`Watch schedule created: ${scheduleId} line=${policyRow.line_id} source=${source.source_id} harness=${harness} memory=${memoryEnabled ? 'on_demand' : 'disabled'}`, { context: 'Watch' });
  return db.prepare('SELECT * FROM data_schedules WHERE schedule_id=?').get(scheduleId);
}

export const enableWatch = db.transaction((actor, lineId) => {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'manage');
  const row = S().get.get(lineId);
  if (!row) fail(400, 'WATCH_POLICY_MISSING', '请先保存值守策略（含任务描述）再启用');
  const hints = templateHints(row.task_brief);
  if (!row.task_brief || !row.task_brief.trim()) fail(400, 'WATCH_POLICY_INVALID', 'task_brief 不能为空');
  const schedule = ensureWatchSchedule(actor, row);
  db.prepare('UPDATE watch_policies SET enabled=1, source_id=?, updated_at=?, updated_by=? WHERE line_id=?')
    .run(row.source_id ?? schedule.source_id, nowIso(), actor.id, lineId);
  const warnings = hints.map((name) => `未知模板变量 {{${name}}} 将原样保留`);
  if (process.env.IDD_TRUSTED_KNOWLEDGE_RUNTIME !== '1') {
    warnings.push('未配置受信运行时（IDD_TRUSTED_KNOWLEDGE_RUNTIME=1）：值守作业将以「关闭记忆」运行，仍会定时拉取、快筛与派单');
  }
  return {
    policy: view(S().get.get(lineId)),
    schedule: { schedule_id: schedule.schedule_id, next_run_at: schedule.next_run_at, cadence_seconds: schedule.cadence_seconds },
    ...(warnings.length ? { warnings } : {}),
  };
}).immediate;

export const disableWatch = db.transaction((actor, lineId) => {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'manage');
  const schedule = S().watchSchedule.get(lineId);
  if (schedule) {
    db.prepare('UPDATE data_schedules SET enabled=0, lease_until=NULL, updated_at=? WHERE schedule_id=?')
      .run(nowIso(), schedule.schedule_id);
  }
  db.prepare('UPDATE watch_policies SET enabled=0, updated_at=?, updated_by=? WHERE line_id=?')
    .run(nowIso(), actor.id, lineId);
  return { policy: view(S().get.get(lineId)), schedule: schedule ? { schedule_id: schedule.schedule_id, enabled: false } : null };
}).immediate;

/**
 * All lines the actor can see + watchdog status (diagnose overview strip).
 * One query per line is fine at fleet sizes; incidents are aggregated in SQL.
 */
export function watchSummary(actor) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  const lines = listLines(actor);
  return {
    items: lines.map((line) => {
      const policy = view(S().get.get(line.line_id));
      const schedule = S().watchSchedule.get(line.line_id);
      const counts = db.prepare(`SELECT
          SUM(CASE WHEN status IN ('open','analyzing') THEN 1 ELSE 0 END) AS active,
          SUM(CASE WHEN status = 'advised' THEN 1 ELSE 0 END) AS advised
        FROM incidents WHERE line_id = ?`).get(line.line_id);
      return {
        line_id: line.line_id,
        name: line.name,
        enabled: Boolean(policy?.enabled),
        armed: Boolean(schedule && schedule.enabled === 1),
        auto_paused: Boolean(schedule && schedule.last_status === 'auto_paused'),
        next_run_at: schedule?.next_run_at ?? null,
        incidents: { active: Number(counts?.active) || 0, advised: Number(counts?.advised) || 0 },
      };
    }),
  };
}

/**
 * Consecutive empty windows at the tail of the watch run log (duplicate skips
 * in between do not break the streak). Three or more usually means the line
 * API is answering with headers only — stale or mis-scoped data, not quiet.
 */
function consecutiveEmptyWindows(scheduleId) {
  if (!scheduleId) return 0;
  const rows = db.prepare('SELECT status, error FROM data_schedule_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT 50')
    .all(scheduleId);
  let count = 0;
  for (const row of rows) {
    if (row.status === 'skipped' && row.error === 'empty_window') count += 1;
    else if (row.status === 'skipped') continue;
    else break;
  }
  return count;
}

export function watchOverview(actor, lineId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'read');
  const policy = view(S().get.get(lineId));
  const schedule = S().watchSchedule.get(lineId);
  const emptyWindows = consecutiveEmptyWindows(schedule?.schedule_id);
  return {
    line_id: lineId,
    policy,
    schedule: schedule ? {
      schedule_id: schedule.schedule_id,
      enabled: schedule.enabled === 1,
      cadence_seconds: schedule.cadence_seconds,
      next_run_at: schedule.next_run_at,
      last_run_id: schedule.last_run_id ?? null,
      last_status: schedule.last_status ?? null,
      last_error: schedule.last_error ?? null,
    } : null,
    health: {
      armed: Boolean(schedule && schedule.enabled === 1),
      auto_paused: Boolean(policy && policy.enabled && !(schedule && schedule.enabled === 1)),
      empty_windows: emptyWindows,
      data_stale: emptyWindows >= 3,
    },
  };
}

/**
 * Immediate watch cycle (PR3 opens the frozen PR2 contract): runs the line's
 * kind='watch' schedule through the same dispatcher the ticker uses.
 * `overrides` is the test seam (fake pull/createRun/trigger).
 */
export async function watchRunNow(actor, lineId, overrides = {}) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'manage');
  const schedule = S().watchSchedule.get(lineId);
  if (!schedule) fail(400, 'WATCH_NOT_ARMED', '值守调度尚未创建，请先启用策略');
  return runScheduleNow(actor, schedule.schedule_id, overrides);
}
