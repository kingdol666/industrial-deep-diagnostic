// Diagnosis Routes — Thin HTTP handlers, delegates business logic to diagnosis service
//
// Tenancy (P0-6): every run-scoped endpoint passes `req.user` as the viewer.
// A run the caller may not see is answered exactly like a missing one (404) —
// the services return null/false for that case, so no error path can leak the
// existence of another user's run.

import { Router } from 'express';
import {
  validateDataPath, createDiagnosisRun, listRuns, getRunStatus,
  stopDiagnosis, sendChatMessage, continueDiagnosis, answerQuestion,
  submitRunHil, getRunPendingHil,
  triggerDiagnosis, startStream, subscribeSSE,
  getSessionContent, getRunRealtimeSnapshot, triggerEnhancement,
  assertRunHarnessUsable, getDiagTaskView,
} from '../services/diagnosis.service.mjs';
import { sessionMap } from '../services/session-integrity.service.mjs';
import { getRunReviewContext } from '../services/line-memory.service.mjs';
import { prepullForRun, prepullManyForRun, runSourceSpecsFromBody, lineDefaultSourceIds } from '../services/data-source.service.mjs';
import { attachRun } from '../services/line-api-registry.mjs';
import { isLineApiError } from '../services/line-api/errors.mjs';
import { stmts } from '../db/database.mjs';
import { userRateLimit } from '../services/tenancy.mjs';
import { config } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';

const router = Router();

// 诊断启动/执行限流（P0-6）：config.security.start_rate_limit（默认 10 次/分钟/用户）。
// 与 /start 共享同一预算的是 /execute 与 /tasks —— 三者都创建一个真实运行，
// 只限其中一个等于没限。AUTH_ENABLED=0 下自动让行（见 tenancy.userRateLimit）。
const startLimitCfg = config.security?.start_rate_limit || {};
const startRateLimit = userRateLimit({
  windowMs: Number(startLimitCfg.window_ms ?? startLimitCfg.windowMs ?? 60_000),
  max: Number(startLimitCfg.max ?? 10),
});

/**
 * Uniform error shape. 4xx keep their user-facing message + code (validation,
 * DATA_NOT_FOUND, PATH_TRAVERSAL, …). 5xx answer a GENERIC message with a
 * stable code and log the real error server-side — an internal stack/message
 * must not reach the client (B4 leak class).
 */
function sendError(res, err, { fallbackCode = 'DIAGNOSIS_INTERNAL_ERROR', status: fallbackStatus = 500 } = {}) {
  const status = err?.status || fallbackStatus;
  if (status >= 500) {
    logger.error(`[diagnosis] ${err?.stack || err?.message || err}`, { context: 'Diagnosis' });
    return res.status(status).json({
      success: false,
      code: err?.code || fallbackCode,
      error: '诊断服务内部错误，请查看后端日志后重试',
    });
  }
  return res.status(status).json({
    success: false,
    ...(err?.code ? { code: err.code } : {}),
    error: err?.message || '请求无效',
  });
}

router.get('/review-context/:runId', (req, res) => {
  try {
    res.json({ success: true, data: getRunReviewContext(req.params.runId, req.user) });
  } catch (err) {
    sendError(res, err);
  }
});

/**
 * Resolve a start request's data input. An online source (`sourceId`) is
 * pulled first — a named source, never a URL — through the same engine the
 * external /v1/analyze uses; the run then starts on what landed.
 */
async function resolveRunInput(req) {
  const body = req.body || {};
  const { dataPath, folderPath, dataPaths } = body;
  let specs = runSourceSpecsFromBody(body);
  const hasExplicitData = Boolean(dataPath || folderPath || (Array.isArray(dataPaths) && dataPaths.length > 0));
  let implicitDefault = false;
  // No explicit data/source in the request: the line's bound default API tools
  // are the input. Callers still control per-task toggles by passing an explicit
  // sourceId/sourceIds/sources subset; local data always wins.
  if (specs.length === 0 && !hasExplicitData && body.lineId) {
    const defaults = lineDefaultSourceIds({ user: req.user, lineId: body.lineId });
    if (defaults.length > 0) {
      specs = defaults.map((sourceId) => ({
        sourceId,
        params: body.sourceParams,
        range: body.sourceRange,
        filename: body.sourceFilename,
      }));
      implicitDefault = true;
    }
  }
  const defaultSourceIds = implicitDefault ? specs.map((spec) => spec.sourceId) : [];
  if (specs.length === 0) {
    return { dataPath, folderPath, dataPaths, pulled: null, pulls: [], multiSource: false, implicitDefault: false, defaultSourceIds };
  }
  if (specs.length === 1) {
    const spec = specs[0];
    const pre = await prepullForRun({
      user: req.user, sourceId: spec.sourceId, params: spec.params, range: spec.range,
      ...(spec.filename ? { filename: spec.filename } : {}),
    });
    return {
      pulled: pre.pulled, pulls: [pre.pulled], multiSource: false, implicitDefault, defaultSourceIds,
      dataPaths: undefined,
      dataPath: pre.dataPath ?? undefined,
      // A landed dataset is a folder: the CSV travels with its report_context.
      folderPath: pre.dataPath ? undefined : (pre.folderPath ?? folderPath),
    };
  }
  const pre = await prepullManyForRun({ user: req.user, sources: specs, lineId: body.lineId ?? null });
  return {
    pulled: null, pulls: pre.pulls, multiSource: true, implicitDefault, defaultSourceIds,
    dataPaths: undefined, dataPath: undefined, folderPath: pre.folderPath,
  };
}

/** Marks responses whose input was resolved from the line's bound default APIs. */
function sourceDefaultFields(implicitDefault, defaultSourceIds) {
  if (!implicitDefault) return {};
  return { source_default: true, source_default_ids: defaultSourceIds || [] };
}

/** Backfill the created run id onto every pre-pull audit row. */
function linkPullAudit(pulls, runId) {
  for (const pull of pulls || []) {
    if (pull?.call_id) {
      try { attachRun(pull.call_id, runId); } catch { /* audit backfill is best effort */ }
    }
  }
}

function sourcePullFields(pulls) {
  if (!pulls?.length) return {};
  return {
    source_pull: pullSummary(pulls[0]),
    ...(pulls.length > 1 ? { source_pulls: pulls.map(pullSummary) } : {}),
  };
}

async function validateRunInput({ dataPath, folderPath, dataPaths }) {
  if (dataPaths && Array.isArray(dataPaths) && dataPaths.length > 0) {
    for (const dp of dataPaths) {
      await validateDataPath(dp);
    }
  } else if (folderPath) {
    await validateDataPath(folderPath);
  } else if (dataPath) {
    await validateDataPath(dataPath);
  }
}

/** A refused pull is a typed engine failure: safe message + how to correct it. */
function sendStartError(res, err, fallbackCode) {
  if (isLineApiError(err)) {
    return res.status(err.status).json({
      success: false, code: err.code, error: err.message, retryable: err.retryable, hint: err.hint,
      ...(err.details ? { details: err.details } : {}),
    });
  }
  return sendError(res, err, { fallbackCode });
}

/** What the caller needs to know about a pre-pull (never the request that made it). */
function pullSummary(pulled) {
  return {
    tool_id: pulled.tool_id ?? pulled.source_id ?? null,
    data_path: pulled.data_path ?? null,
    folder: pulled.folder ?? null,
    format: pulled.format ?? 'csv',
    rows: pulled.rows ?? pulled.validation?.rows ?? null,
    bytes: pulled.bytes ?? null,
    time_range: pulled.time_range ?? null,
    warnings: pulled.warnings ?? [],
  };
}

// Start a new diagnosis
router.post('/start', startRateLimit, async (req, res) => {
  try {
    // 执行前强校验 — unknown → 400 / not installed → 409, before any run state exists
    await assertRunHarnessUsable(req.body?.harness);

    const { dataPath, folderPath, dataPaths, pulled, pulls, multiSource, implicitDefault, defaultSourceIds } = await resolveRunInput(req);
    await validateRunInput({ dataPath, folderPath, dataPaths });

    // Both ownership columns: user_id drives the run-management filters
    // (listRunsForUser/requireRun), owner_user_id drives tenancy (canView).
    const { sourceId, sourceIds, sources, sourceParams, sourceRange, sourceFilename, ...runParams } = req.body || {};
    // Multi-source stability analysis defaults to the gated time-axis merge so
    // extra sources are not silently ignored by single-primary selection.
    const preprocessingMode = runParams.preprocessingMode
      ?? (multiSource && runParams.analysisIntent === 'stability-report' ? 'integrate_merge' : undefined);
    const result = createDiagnosisRun({
      ...runParams, ...(preprocessingMode ? { preprocessingMode } : {}),
      dataPath, folderPath, dataPaths, executeImmediately: false,
      userId: req.user?.id ?? null, ownerUserId: req.user,
    });
    linkPullAudit(pulls, result.runId);
    res.json({
      success: true,
      data: {
        ...result,
        ...sourcePullFields(pulls),
        ...sourceDefaultFields(implicitDefault, defaultSourceIds),
      },
    });
  } catch (err) {
    sendStartError(res, err, 'DIAGNOSIS_START_FAILED');
  }
});

// List all diagnosis runs (own runs; every run for an admin)
router.get('/list', (req, res) => {
  try {
    const runs = listRuns(req.user);
    res.json({ success: true, data: runs });
  } catch (err) {
    sendError(res, err, { fallbackCode: 'DIAGNOSIS_LIST_FAILED' });
  }
});

router.get('/session/:runId', async (req, res) => {
  try {
    const { runId } = req.params;
    const data = await getSessionContent(runId, req.user);
    res.json({ success: true, data });
  } catch (err) {
    sendError(res, err, { fallbackCode: 'DIAGNOSIS_SESSION_FAILED' });
  }
});

// SSE stream endpoint
router.get('/stream/:runId', async (req, res) => {
  const { runId } = req.params;
  const streamInfo = startStream(runId, req.user);

  if (!streamInfo) {
    return res.status(404).json({ success: false, error: 'Run not found' });
  }

  // Already finished — send completion and end
  if (streamInfo.isFinished) {
    const { currentStatus, run } = streamInfo;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(`event: complete\ndata: ${JSON.stringify({
      status: currentStatus, reportPath: run.report_path,
      score: run.score, verdict: run.judge_verdict,
    })}\n\n`);
    res.end();
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const sendSSE = (event, data) => {
    if (res.destroyed) return;
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  const unsub = subscribeSSE(runId, (event, data) => {
    if (res.destroyed) return;
    if (event === 'stream_end') {
      if (!res.destroyed) res.end();
    } else {
      sendSSE(event, data);
    }
  });

  req.on('close', () => {
    unsub();
    if (!res.destroyed) res.end();
  });

  // Start diagnosis if still pending (use triggerDiagnosis for guard checks)
  if (streamInfo.currentStatus === 'pending') {
    try {
      triggerDiagnosis(runId, req.user);
    } catch (err) {
      sendSSE('error', { runId, error: err.message });
      res.end();
    }
  }
});

// Stop a running diagnosis
router.post('/stop/:runId', (req, res) => {
  const { runId } = req.params;
  // Ownership first: a foreign (or unknown) run must not reveal whether a
  // process exists for it.
  if (!getRunStatus(runId, req.user)) {
    return res.status(404).json({ success: false, error: 'Run not found' });
  }
  try {
    const result = stopDiagnosis(runId, req.user);
    res.json({ success: true, data: result });
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      code: err.code || 'DIAGNOSIS_STOP_ERROR',
      error: err.message,
    });
  }
});

// Trigger execution for an already-created pending run
router.post('/execute/:runId', startRateLimit, async (req, res) => {
  try {
    const result = triggerDiagnosis(req.params.runId, req.user);
    res.json({ success: true, data: result });
  } catch (err) {
    sendError(res, err, { fallbackCode: 'DIAGNOSIS_EXECUTE_FAILED' });
  }
});

// Send a chat message to the running engine process.
// The run's harness is fixed at creation: this endpoint never accepts a harness
// override, because resuming a session on a different engine would look up a
// session id that engine never created (plan v2 B0.4).
router.post('/chat/:runId', async (req, res) => {
  const { runId } = req.params;
  const { message, maxTurns } = req.body;

  if (!message || typeof message !== 'string') {
    return res.status(400).json({ success: false, error: 'message is required' });
  }

  try {
    const sent = await sendChatMessage(runId, message, req.user, { maxTurns });
    if (!sent) {
      // 404 now means exactly one thing: the run does not exist (or is not
      // visible to this caller). A run that exists but cannot resume/rebuild
      // throws 409 with a code.
      return res.status(404).json({
        success: false,
        code: 'RUN_NOT_FOUND',
        error: `Run not found: ${runId}`,
      });
    }
    res.json({
      success: true,
      data: {
        runId,
        mode: sent.mode,
        resumed: sent.mode === 'session',
        reason: sent.reason ?? null,
      },
    });
  } catch (err) {
    const status = err.status || 500;
    res.status(status).json({
      success: false,
      code: err.code || 'CHAT_ERROR',
      error: err.message,
      harness: err.harness ?? null,
      run_id: err.runId ?? runId,
    });
  }
});

// Session mapping audit (plan v2 B0.3): shows which harness session a run is
// bound to, whether it is resumable, and whether a missing id can be reconciled.
// Tenancy-scoped like every sibling — the session binding is run data.
router.get('/session-map/:runId', (req, res) => {
  try {
    const run = getRunStatus(req.params.runId, req.user);
    if (!run) return res.status(404).json({ success: false, error: 'Run not found' });
    res.json({ success: true, data: sessionMap(run) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, code: err.code || 'DIAGNOSIS_ERROR', error: err.message });
  }
});

// Continue / retry a failed or stopped run
router.post('/continue/:runId', async (req, res) => {
  try {
    const { followUpMessage } = req.body || {};
    const result = continueDiagnosis(req.params.runId, followUpMessage, { viewer: req.user });
    res.json({ success: true, data: result });
  } catch (err) {
    sendError(res, err, { fallbackCode: 'DIAGNOSIS_CONTINUE_FAILED' });
  }
});

// Submit answer to AskUserQuestion
router.post('/answer/:runId', (req, res) => {
  const { runId } = req.params;
  const { questionId, toolUseId, answers } = req.body;

  if (!toolUseId || !answers) {
    return res.status(400).json({ success: false, error: 'toolUseId and answers are required' });
  }

  const answered = answerQuestion(runId, questionId, toolUseId, answers, req.user);
  if (!answered) {
    return res.status(404).json({ success: false, error: 'Process not found or already ended' });
  }

  res.json({ success: true, data: { runId, questionId, answered: true } });
});

// Unified native HIL response (OMP extension_ui_request ask/form/confirm/select/
// input/editor, Claude AskUserQuestion / canUseTool approval, ACP/Codex/OpenCode
// permission requests). Body: { hilId?, response: {...} } or the response fields
// directly; { cancelled: true } cancels the pending native prompt.
router.post('/hil/:runId', (req, res) => {
  const { runId } = req.params;
  const answered = submitRunHil(runId, req.body || {}, req.user);
  if (!answered) {
    return res.status(404).json({ success: false, code: 'HIL_NOT_FOUND', error: 'No pending HIL request for this run' });
  }
  res.json({ success: true, data: { runId, hilId: answered.hilId, status: answered.status, answered: true } });
});

router.get('/hil/:runId', (req, res) => {
  const run = getRunStatus(req.params.runId, req.user);
  if (!run) return res.status(404).json({ success: false, error: 'Run not found' });
  res.json({ success: true, data: { runId: req.params.runId, pendingHil: getRunPendingHil(req.params.runId, req.user) } });
});

// Get run status
router.get('/status/:runId', (req, res) => {
  const run = getRunStatus(req.params.runId, req.user);
  if (!run) return res.status(404).json({ success: false, error: 'Run not found' });
  res.json({ success: true, data: run });
});

// Get run realtime snapshot from DB event stream + current status.
// `?events_limit=N` (100..10000, default 2000) bounds the event payload;
// the response reports events_total / events_truncated.
router.get('/snapshot/:runId', (req, res) => {
  const snapshot = getRunRealtimeSnapshot(req.params.runId, {
    viewer: req.user,
    eventsLimit: req.query.events_limit,
  });
  if (!snapshot) return res.status(404).json({ success: false, error: 'Run not found' });
  res.json({ success: true, data: snapshot });
});

// POST /api/diagnosis/enhance/:runId — one-click deep enhancement (E0-E8) for a completed run
router.post('/enhance/:runId', async (req, res) => {
  try {
    const result = await triggerEnhancement(req.params.runId, req.user);
    res.json({ success: true, data: result });
  } catch (err) {
    sendError(res, err, { fallbackCode: 'DIAGNOSIS_ENHANCE_FAILED' });
  }
});

// ── 异步任务 API(AgentWorkShop diag-bridge 任务管理面)─────────────────
// POST /tasks:接收即返 task_id——诊断放入任务管理(run 记录 + 引擎子进程后台
// 线程执行),调用方绝不阻塞;GET /tasks/:taskId 查询状态,完成后 result 携带
// 诊断总结与报告 md 绝对路径,供外部(如 kb_agent)接续入库。

// Start a diagnosis as a managed async task: acknowledge immediately.
router.post('/tasks', startRateLimit, async (req, res) => {
  try {
    await assertRunHarnessUsable(req.body?.harness);
    const { dataPath, folderPath, dataPaths, pulled, pulls, multiSource, implicitDefault, defaultSourceIds } = await resolveRunInput(req);
    await validateRunInput({ dataPath, folderPath, dataPaths });
    const { sourceId, sourceIds, sources, sourceParams, sourceRange, sourceFilename, ...runParams } = req.body || {};
    const preprocessingMode = runParams.preprocessingMode
      ?? (multiSource && runParams.analysisIntent === 'stability-report' ? 'integrate_merge' : undefined);
    const created = createDiagnosisRun({
      ...runParams, ...(preprocessingMode ? { preprocessingMode } : {}),
      dataPath, folderPath, dataPaths, executeImmediately: true,
      userId: req.user?.id ?? null, ownerUserId: req.user,
    });
    const taskId = created.runId ?? created.id ?? '';
    if (!taskId) {
      return res.status(500).json({ success: false, code: 'TASK_CREATE_FAILED', error: 'createDiagnosisRun 未返回 runId' });
    }
    linkPullAudit(pulls, taskId);
    // 如实回执：triggerDiagnosis 返回真实准入结果 —— 容量已满时 run 进入
    // 'queued'，ack 必须说 queued（旧实现硬编码 'running'，调用方会以为诊断
    // 已在执行）。拉起异常时同样以 run 行状态为准，不编造。
    let admission;
    try {
      admission = triggerDiagnosis(taskId, req.user);
    } catch (execErr) {
      // 拉起失败:run 已标记 failed,GET /tasks/:id 会如实呈现错误
      console.warn(`[diagnosis] task execute failed: ${execErr.message}`);
      admission = { status: getRunStatus(taskId, req.user)?.status ?? 'failed' };
    }
    res.json({
      success: true,
      data: {
        task_id: taskId,
        status: admission.status ?? 'running',
        poll: 'GET /api/diagnosis/tasks/' + taskId,
        ...sourcePullFields(pulls),
        ...sourceDefaultFields(implicitDefault, defaultSourceIds),
      },
    });
  } catch (err) {
    sendStartError(res, err, 'DIAGNOSIS_TASK_FAILED');
  }
});

// Task view: status + result(诊断总结 + report md 绝对路径,完成后可得)
router.get('/tasks/:taskId', (req, res) => {
  const view = getDiagTaskView(req.params.taskId, req.user);
  if (!view) return res.status(404).json({ success: false, error: 'Task not found' });
  res.json({ success: true, data: view });
});

export default router;
