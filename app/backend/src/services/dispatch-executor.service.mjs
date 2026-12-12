// Dispatch executor (watchdog plan PR7): perform `pending` routing decisions.
//
// Execution reuses the ONE run creation path (createDiagnosisRun) — a dispatched
// run is a normal run owned by the line owner, with:
//   - intent = decision.intent (from the routing table / overrides)
//   - data    = the watch run's window (same data the alert was computed on)
//   - question= incident summary + match trace reason + unattended discipline
//   - context = incident_context.json snapshotted next to the run
// Concurrency is capped (watch_max_active_dispatches) so an alert storm cannot
// drown the machine; a capped decision is recorded as `skipped` and can be
// replayed. Every outcome is a decision status change + session entry + event.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from '../db/database.mjs';
import { config, PROJECT_ROOT } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import { requireLineAction } from './production-line.service.mjs';
import { createDiagnosisRun, triggerDiagnosis } from './diagnosis.service.mjs';
import { buildIncidentContext, incidentView, decisionView, markIncidentAnalyzing, markIncidentAdvised } from './dispatch.service.mjs';
import { appendEntry } from './watch-session.service.mjs';
import { publishServerEvent } from '../transport/event-bus.mjs';
import { WATCH_NO_ASK_DISCIPLINE } from './watch-prompt.mjs';

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const nowIso = () => new Date().toISOString();
const ACTIVE_RUN_STATES = ['pending', 'queued', 'running', 'awaiting_input'];

let stmts = null;
function S() {
  if (stmts) return stmts;
  stmts = {
    decision: db.prepare('SELECT * FROM dispatch_decisions WHERE decision_id = ?'),
    pendingForRun: db.prepare("SELECT * FROM dispatch_decisions WHERE run_id = ? AND status = 'pending' ORDER BY created_at ASC"),
    latestForIncident: db.prepare('SELECT * FROM dispatch_decisions WHERE incident_id = ? ORDER BY created_at DESC LIMIT 1'),
    claim: db.prepare("UPDATE dispatch_decisions SET status='dispatching', updated_at=? WHERE decision_id=? AND status='pending'"),
    markDispatched: db.prepare("UPDATE dispatch_decisions SET status='dispatched', dispatched_run_id=?, updated_at=? WHERE decision_id=?"),
    markFailed: db.prepare("UPDATE dispatch_decisions SET status='failed', reason=?, updated_at=? WHERE decision_id=?"),
    markSkipped: db.prepare("UPDATE dispatch_decisions SET status='skipped', reason=?, updated_at=? WHERE decision_id=?"),
    incident: db.prepare('SELECT * FROM incidents WHERE incident_id = ?'),
    watchRun: db.prepare('SELECT run_id, data_path, workspace_path, knowledge_policy_json, report_language, line_id FROM diagnostic_runs WHERE run_id = ?'),
    runByScene: db.prepare('SELECT run_id, line_id, status, analysis_intent, workspace_path, error_message FROM diagnostic_runs WHERE run_id = ?'),
    activeDispatches: db.prepare(`SELECT COUNT(*) AS n FROM diagnostic_runs
      WHERE scene_name LIKE 'dispatch_%' AND status IN (${ACTIVE_RUN_STATES.map(() => '?').join(',')})`),
    dispatchedByRun: db.prepare('SELECT * FROM dispatch_decisions WHERE dispatched_run_id = ? LIMIT 1'),
    insertReplay: db.prepare(`INSERT INTO dispatch_decisions
      (decision_id, incident_id, run_id, line_id, intent, harness, status, reason,
       match_trace_json, window_end, idempotency_key, created_at, updated_at)
      VALUES (@decision_id, @incident_id, @run_id, @line_id, @intent, @harness, 'pending', @reason,
       @match_trace, @window_end, @idempotency_key, @now, @now)`),
  };
  return stmts;
}

function dispatchSceneName(lineId, intent) {
  return `dispatch_${String(intent).replace(/[^a-z0-9]/gi, '')}_${String(lineId).replace(/[^a-z0-9]/gi, '')}`;
}

/** The prompt a dispatched run receives: incident facts, not a fresh hunt. */
export function buildDispatchQuestion({ incident, decision, watchRun, context = null }) {
  const lines = [];
  lines.push('【派单复诊任务】请针对下列事故（incident）做定向分析，不要重复与事故无关的全量排查。');
  lines.push(`- 事故：${incident.incident_id}（${incident.title}，严重度 ${incident.severity_peak}）`);
  lines.push(`- 状态：${incident.status}；首次 ${incident.first_seen_at}；最近 ${incident.last_seen_at}；累计 ${incident.windows_detected} 窗检出`);
  lines.push(`- 派单理由：${decision.reason}`);
  lines.push(`- 路由意图：${decision.intent}（规则轨迹见 incident_context.json）`);
  if (watchRun?.data_path) lines.push(`- 数据窗口：${watchRun.data_path}（与告警同一窗口）`);
  lines.push('- 协议：按 .claude/skills/industrial-watch-dispatch/SKILL.md 协议 D 执行（定向复诊，不重跑无关分析）');
  if (context) {
    // The backend cannot know the run directory before the agent creates it,
    // so the authoritative context travels INLINE. The agent must persist this
    // exact JSON to 00_input/context/incident_context.json verbatim before
    // analysis — never re-author or "improve" it.
    lines.push('- 权威事故上下文（incident-context/1.0）如下；开始分析前请把该 JSON **原样**写入运行目录 00_input/context/incident_context.json（不要改写字段或数值）：');
    lines.push('```json');
    lines.push(JSON.stringify(context, null, 2));
    lines.push('```');
  } else {
    lines.push('- 必读：运行目录 00_input/context/incident_context.json（签名、历史决策、关联 run）');
  }
  lines.push('- 报告需逐条回应：①事故是否复现；②与既往经验一致/矛盾；③可执行处方或“需更多数据”。');
  return `${lines.join('\n')}\n\n${WATCH_NO_ASK_DISCIPLINE}`;
}

function writeIncidentContextForRun(runId, context) {
  try {
    const row = db.prepare('SELECT workspace_path FROM diagnostic_runs WHERE run_id = ?').get(runId);
    const ws = row?.workspace_path;
    if (!ws || !String(ws).startsWith('workspace') || !context) return null;
    const dir = join(PROJECT_ROOT, ws, '00_input', 'context');
    mkdirSync(dir, { recursive: true });
    const target = join(dir, 'incident_context.json');
    writeFileSync(target, `${JSON.stringify(context, null, 2)}\n`, { mode: 0o600 });
    return target;
  } catch (err) {
    logger.warn(`incident_context write failed for ${runId}: ${err.message}`, { context: 'Dispatch' });
    return null;
  }
}

function recordDecisionEvent(decision, status, extra = {}) {
  try {
    const incident = S().incident.get(decision.incident_id);
    appendEntry({
      lineId: decision.line_id,
      kind: 'dispatch',
      title: `${decision.intent} -> ${status}`,
      refs: {
        run_id: decision.run_id, incident_id: decision.incident_id, decision_id: decision.decision_id,
        ...(extra.dispatched_run_id ? { dispatched_run_id: extra.dispatched_run_id } : {}),
      },
      content: {
        decision_id: decision.decision_id,
        incident_id: decision.incident_id,
        intent: decision.intent,
        status,
        reason: extra.reason ?? decision.reason,
        ...(extra.dispatched_run_id ? { dispatched_run_id: extra.dispatched_run_id } : {}),
      },
      text: `派单 ${decision.decision_id}（${decision.intent}）-> ${status}${extra.reason ? `：${extra.reason}` : ''}`,
    });
    if (incident) {
      publishServerEvent('dispatch_update', {
        line_id: decision.line_id, decision_id: decision.decision_id,
        incident_id: decision.incident_id, status,
        ...(extra.dispatched_run_id ? { dispatched_run_id: extra.dispatched_run_id } : {}),
      });
    }
  } catch (err) {
    logger.warn(`Dispatch session entry failed for ${decision.decision_id}: ${err.message}`, { context: 'Dispatch' });
  }
}

/** Dispatch run budget: deep-diagnosis routinely exceeds the old 30 min cap. */
function dispatchTimeoutMinutes() {
  const n = Number(config.diagnosis?.dispatch_timeout_minutes);
  return Number.isFinite(n) && n > 0 ? n : 60;
}

function maxActiveDispatches() {
  const n = Number(config.diagnosis?.watch_max_active_dispatches);
  return Number.isFinite(n) && n >= 0 ? n : 2;
}

function activeDispatchCount() {
  return S().activeDispatches.get(...ACTIVE_RUN_STATES).n;
}

/**
 * Execute ONE pending decision through the unified run path.
 * @returns {{decision_id:string,status:string,dispatched_run_id?:string,reason?:string}|null}
 */
export async function executeDecision(decisionId, deps = {}) {
  const decision = S().decision.get(String(decisionId || ''));
  if (!decision) return null;
  if (decision.status !== 'pending') return { decision_id: decision.decision_id, status: decision.status, reason: 'not_pending' };
  const incident = S().incident.get(decision.incident_id);
  if (!incident) {
    S().markFailed.run('事故不存在', nowIso(), decision.decision_id);
    return { decision_id: decision.decision_id, status: 'failed', reason: 'incident_missing' };
  }

  // Execution cap: alert storms must not saturate the machine.
  const cap = maxActiveDispatches();
  if (activeDispatchCount() >= cap) {
    S().markSkipped.run(`执行上限 ${cap} 个活动派单（稍后可重放）`, nowIso(), decision.decision_id);
    recordDecisionEvent(decision, 'skipped', { reason: 'execution_cap' });
    return { decision_id: decision.decision_id, status: 'skipped', reason: 'execution_cap' };
  }

  // Claim with compare-and-set: exactly one executor wins.
  if (S().claim.run(nowIso(), decision.decision_id).changes !== 1) {
    return { decision_id: decision.decision_id, status: 'dispatching', reason: 'claimed_elsewhere' };
  }

  const watchRun = S().watchRun.get(decision.run_id);
  const createRun = deps.createRun || createDiagnosisRun;
  const trigger = deps.trigger || triggerDiagnosis;
  try {
    const context = buildIncidentContext(decision.incident_id);
    const question = buildDispatchQuestion({ incident: incidentView(incident), decision: decisionView(decision), watchRun, context });
    const knowledgePolicy = watchRun?.knowledge_policy_json
      ? JSON.parse(watchRun.knowledge_policy_json)
      : { mode: 'on_demand', own_line: true, references: [] };
    const created = createRun({
      dataPath: watchRun?.data_path,
      sceneName: dispatchSceneName(decision.line_id, decision.intent),
      analysisIntent: decision.intent,
      harness: decision.harness,
      lineId: decision.line_id,
      knowledgePolicy,
      userQuestion: question,
      reportLanguage: watchRun?.report_language || 'zh',
      timeoutMinutes: dispatchTimeoutMinutes(),
      executeImmediately: true,
      userId: incidentOwnerId(decision.line_id),
      ownerUserId: incidentOwnerUser(decision.line_id),
    });
    writeIncidentContextForRun(created.runId, context);
    S().markDispatched.run(created.runId, nowIso(), decision.decision_id);
    markIncidentAnalyzing(decision.incident_id, created.runId);
    recordDecisionEvent(decision, 'dispatched', { dispatched_run_id: created.runId });
    trigger(created.runId, incidentOwnerUser(decision.line_id));
    logger.info(`Dispatch executed: ${decision.decision_id} → run ${created.runId} (${decision.intent})`, { context: 'Dispatch' });
    return { decision_id: decision.decision_id, status: 'dispatched', dispatched_run_id: created.runId };
  } catch (err) {
    // Keep the failed attempt auditable; a replay creates a NEW decision.
    S().markFailed.run(String(err.message || err).slice(0, 500), nowIso(), decision.decision_id);
    recordDecisionEvent(decision, 'failed', { reason: String(err.message || err).slice(0, 200) });
    logger.warn(`Dispatch failed: ${decision.decision_id} — ${err.message}`, { context: 'Dispatch' });
    return { decision_id: decision.decision_id, status: 'failed', reason: String(err.message || err).slice(0, 200) };
  }
}

function incidentOwnerId(lineId) {
  const row = db.prepare('SELECT created_by_user_id FROM production_lines WHERE line_id = ?').get(lineId);
  return row?.created_by_user_id ?? null;
}

function incidentOwnerUser(lineId) {
  const row = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(incidentOwnerId(lineId));
  return row ?? { id: incidentOwnerId(lineId), username: 'line-owner', role: 'user' };
}

/** Execute every pending decision produced by one watch run. */
export async function executePendingForRun(runId, deps = {}) {
  const results = [];
  for (const decision of S().pendingForRun.all(String(runId || ''))) {
    results.push(await executeDecision(decision.decision_id, deps));
  }
  return { run_id: runId, executed: results };
}

/**
 * Completion hook for dispatched runs (called best-effort from the diagnosis
 * chokepoint). Completed → incident advised; failed → decision failed (replay
 * available via dispatch-now).
 */
export async function handleDispatchRunCompletion(runId) {
  const run = S().runByScene.get(String(runId || ''));
  if (!run || !String(run.analysis_intent || '').length) return null;
  const decision = S().dispatchedByRun.get(run.run_id);
  if (!decision) return null;
  if (run.status === 'completed') {
    let advisoryTitle = null;
    try {
      if (run.workspace_path) {
        const report = join(PROJECT_ROOT, run.workspace_path, 'report.md');
        if (existsSync(report)) {
          advisoryTitle = readFileSync(report, 'utf-8').split('\n').map((l) => l.trim()).filter(Boolean)
            .find((l) => !l.startsWith('#'))?.slice(0, 120) ?? null;
        }
      }
    } catch { /* title is cosmetic */ }
    markIncidentAdvised(decision.incident_id, { runId: run.run_id, advisoryTitle });
    recordDecisionEvent(decision, 'dispatched', { dispatched_run_id: run.run_id });
    return { decision_id: decision.decision_id, status: 'dispatched', incident: 'advised' };
  }
  if (['failed', 'interrupted', 'stopped'].includes(run.status)) {
    S().markFailed.run(`派单运行终态 ${run.status}: ${String(run.error_message || '').slice(0, 300)}`, nowIso(), decision.decision_id);
    recordDecisionEvent(decision, 'failed', { reason: `派单运行终态 ${run.status}` });
    // The incident must not keep pretending a run is analysing: return it to
    // 'open' so the board shows "needs replay", and log the transition.
    const incident = S().incident.get(decision.incident_id);
    if (incident && incident.status === 'analyzing') {
      try {
        const { markIncidentOpenForReplay } = await import('./dispatch.service.mjs');
        markIncidentOpenForReplay(decision.incident_id, { runId: run.run_id, reason: `派单运行终态 ${run.status}` });
      } catch (e) {
        logger.warn(`Incident reopen-for-replay failed for ${decision.incident_id}: ${e.message}`, { context: 'Dispatch' });
      }
    }
    return { decision_id: decision.decision_id, status: 'failed' };
  }
  return null;
}

/** Manual replay: a NEW decision (fresh window_end) for the incident. */
export async function replayIncidentDispatch(actor, incidentId, deps = {}) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  const incident = S().incident.get(String(incidentId || ''));
  if (!incident) fail(404, 'INCIDENT_NOT_FOUND', '事故不存在');
  requireLineAction(actor, incident.line_id, 'manage');
  const latest = S().latestForIncident.get(incident.incident_id);
  if (!latest) fail(409, 'INCIDENT_NO_DECISION', '该事故尚无派单决策可重放');
  const now = nowIso();
  const decisionId = `DSP-${now.slice(0, 10).replace(/-/g, '')}-${Math.random().toString(36).slice(2, 6)}`;
  S().insertReplay.run({
    decision_id: decisionId,
    incident_id: latest.incident_id,
    run_id: latest.run_id,
    line_id: latest.line_id,
    intent: latest.intent,
    harness: latest.harness,
    reason: `人工重放：${latest.reason}`.slice(0, 500),
    match_trace: latest.match_trace_json,
    window_end: now,
    idempotency_key: `replay:${decisionId}`,
    now,
  });
  recordDecisionEvent(S().decision.get(decisionId), 'pending', { reason: '人工重放' });
  return executeDecision(decisionId, deps);
}
