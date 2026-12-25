// External Routes — v1 integration surface for outside applications.
//
// Stable namespace: /api/external/v1/*
//   GET  /capabilities                → modes (analysis intents) + harness list
//   GET  /v1/data/sources             → list configured line data sources (metadata only)
//   POST /v1/data/pull                → fetch a configured source into a managed CSV
//   POST /v1/analyze                  → launch an analysis (mode + harness + folder)
//   GET  /v1/analyze/:runId           → unified status/result view
//   GET  /v1/analyze/:runId/stream    → SSE live events, ends with `result`
//   POST /v1/chat                     → send a dialogue message into a live run
//   POST /v1/analyze/:runId/stop      → stop a running analysis
//
// Auth: inherited from the global authGuard — session JWT or `idd_` API token.
// Everything delegates to the same services the web console uses; this layer
// only shapes an integration-friendly contract.
//
// Tenancy (P0-6): every run-scoped endpoint binds to the TOKEN's user — a token
// of user B must not see or act on user A's run. Foreign and missing runs both
// answer 404 (no existence leak); only a visible-but-unavailable run keeps the
// historical 409.

import { Router } from 'express';
import humanReviewRouter from './human-review.routes.mjs';
import { config } from '../../../../config/loader.mjs';

import { listHarnesses } from '../harness/registry.mjs';
import { userRateLimit } from '../services/tenancy.mjs';
import {
  assertRunHarnessUsable, validateDataPath, createDiagnosisRun,
  triggerDiagnosis, stopDiagnosis, subscribeSSE, startStream, getRunStatus, canViewRun,
  submitRunHil, getRunPendingHil,
} from '../services/diagnosis.service.mjs';
import {
  buildExternalResult, chatWithRun, findIntent, listIntents,
  createTask, refreshTask, getTaskEntry, listTaskEntries, getTaskByRun,
} from '../services/external.service.mjs';
import { resolveOwnerId } from '../services/tenancy.mjs';
import { getWatchPolicy, upsertWatchPolicy, watchOverview, watchRunNow } from '../services/watch-policy.service.mjs';
import { listWatchSession } from '../services/watch-session.service.mjs';
import { ANALYSIS_INTENTS } from '../engine/claude-client.mjs';
import { supportedIntentsFor } from '../services/intent-capability.service.mjs';
import { engineSupportsSessionChat } from '../services/session-integrity.service.mjs';
import { supportsMemoryTools } from '../services/knowledge-runtime.service.mjs';
import { listDataSources, pullDataSource, prepullForRun, prepullManyForRun, runSourceSpecsFromBody, lineDefaultSourceIds } from '../services/data-source.service.mjs';
import { attachRun } from '../services/line-api-registry.mjs';
import * as lineApiRegistry from '../services/line-api-registry.mjs';
import { describeTool } from '../services/line-api/contract.mjs';
import {
  listResults, getResultDetail, updateResult,
  listResultCategories, createResultCategory, renameResultCategory,
  deleteResultCategory, listResultsByCategory,
} from '../services/results-library.service.mjs';
import logger from '../utils/logger.mjs';

const router = Router();

// POST /v1/analyze creates a REAL run — same budget as the console's
// start/execute/tasks trio (mirrors diagnosis.routes.startRateLimit).
const startLimitCfg = config.security?.start_rate_limit || {};
const analyzeRateLimit = userRateLimit({
  windowMs: Number(startLimitCfg.window_ms ?? startLimitCfg.windowMs ?? 60_000),
  max: Number(startLimitCfg.max ?? 10),
});
// Pulling a line export is cheaper than launching a run but still hits an
// upstream system; give it its own budget so batches of pulls cannot starve
// analysis starts (and vice versa).
const pullLimitCfg = config.security?.data_pull_rate_limit || {};
const dataPullRateLimit = userRateLimit({
  windowMs: Number(pullLimitCfg.window_ms ?? pullLimitCfg.windowMs ?? 60_000),
  max: Number(pullLimitCfg.max ?? 30),
});
const TERMINAL = new Set(['completed', 'failed', 'stopped', 'interrupted', 'expired', 'awaiting_input']);

// 500 responses are generic (code only); the real error goes to the log (B4).
function sendError(res, err, fallbackCode) {
  const status = err?.status || 500;
  if (status >= 500) {
    logger.error(`[external] ${err?.stack || err?.message || err}`, { context: 'External' });
    return res.status(status).json({ success: false, code: err?.code || fallbackCode, error: '集成接口内部错误，请查看后端日志后重试' });
  }
  return res.status(status).json({
    success: false,
    code: err?.code || fallbackCode,
    error: err?.message || '请求无效',
  });
}

// ── GET /v1/capabilities — mode + harness discovery ────────────────────────
// ── GET /v1/data/sources — what this deployment can pull (no URLs/secrets) ──
// Line-bound sources are filtered by the caller's line membership (the pull
// itself re-checks `run` on the line).
router.get('/v1/data/sources', (req, res) => {
  res.json({ success: true, data: { sources: listDataSources({ user: req.user }) } });
});

// ── GET /v1/data/tools — registered line-API tools the caller may use ──────
router.get('/v1/data/tools', (req, res) => {
  try {
    const visible = new Set(listDataSources({ user: req.user }).filter((entry) => entry.has_contract).map((entry) => entry.source_id));
    const tools = lineApiRegistry.allTools()
      .filter((tool) => visible.has(tool.tool_id))
      .map((tool) => ({ ...describeTool(tool), managed: tool.managed, enabled: tool.enabled !== false }));
    res.json({ success: true, data: { tools } });
  } catch (err) {
    sendError(res, err, 'EXTERNAL_DATA_TOOLS_ERROR');
  }
});

// ── POST /v1/data/pull — configured line API → managed CSV ──
// The caller names a source; it can never supply a URL. The staged path is a
// normal data/ path, so the next call is /v1/analyze with data_path, lineId and
// knowledgePolicy (ontology + memory reuse are the same services as the console).
router.post('/v1/data/pull', dataPullRateLimit, async (req, res) => {
  try {
    const body = req.body || {};
    const data = await pullDataSource({
      user: req.user,
      sourceId: body.sourceId ?? body.source_id,
      params: body.params,
      filename: body.filename,
      // Optional window for contract tools: { hours } or { start, end }.
      range: body.range ?? body.sourceRange,
      // Incremental mode (watchdog PR1): pull only rows newer than the line's
      // watermark. The watermark key needs a line — explicit or the source's
      // configured default_line_id; neither → 400 DATA_SOURCE_LINE_REQUIRED.
      incremental: body.incremental === true || body.incremental === 'true',
      lineId: body.lineId ?? body.line_id ?? null,
      purpose: body.incremental ? 'watch' : 'api',
    });
    res.status(201).json({ success: true, data });
  } catch (err) {
    sendError(res, err, 'EXTERNAL_DATA_PULL_ERROR');
  }
});

// ── Watch policies (watchdog plan PR2; executor lands in PR3) ───────────────
// Contract frozen now: external callers can configure/read policies and ask
// for an immediate cycle. Enabling materialises the kind='watch' schedule the
// scheduler already ticks — no second scheduler.
router.put('/v1/watch/policies', async (req, res) => {
  try {
    const body = req.body || {};
    const lineId = body.lineId ?? body.line_id;
    const { lineId: _ignored, ...policy } = body;
    res.json({ success: true, data: { policy: upsertWatchPolicy(req.user, lineId, policy) } });
  } catch (err) {
    sendError(res, err, 'EXTERNAL_WATCH_POLICY_ERROR');
  }
});

router.get('/v1/watch/policies', async (req, res) => {
  try {
    const lineId = req.query.lineId ?? req.query.line_id;
    res.json({ success: true, data: { policy: getWatchPolicy(req.user, lineId) } });
  } catch (err) {
    sendError(res, err, 'EXTERNAL_WATCH_POLICY_ERROR');
  }
});

router.get('/v1/watch/overview', async (req, res) => {
  try {
    const lineId = req.query.lineId ?? req.query.line_id;
    res.json({ success: true, data: watchOverview(req.user, lineId) });
  } catch (err) {
    sendError(res, err, 'EXTERNAL_WATCH_OVERVIEW_ERROR');
  }
});

router.get('/v1/watch/session', async (req, res) => {
  try {
    const lineId = req.query.lineId ?? req.query.line_id;
    res.json({ success: true, data: listWatchSession(req.user, lineId, {
      page: req.query.page, pageSize: req.query.page_size ?? req.query.pageSize, kind: req.query.kind,
    }) });
  } catch (err) {
    sendError(res, err, 'EXTERNAL_WATCH_SESSION_ERROR');
  }
});

router.post('/v1/watch/run-now', async (req, res) => {
  try {
    const body = req.body || {};
    const lineId = body.lineId ?? body.line_id;
    // Runs the line's kind='watch' schedule through the same dispatcher the
    // ticker uses (PR3): incremental pull + task-brief question + no-ask rule.
    const data = await watchRunNow(req.user, lineId);
    res.status(202).json({ success: true, data });
  } catch (err) {
    sendError(res, err, 'EXTERNAL_WATCH_RUN_ERROR');
  }
});

router.get('/v1/capabilities', async (req, res) => {
  try {
    const intents = listIntents();
    let harnesses = [];
    try {
      harnesses = (listHarnesses() || []).map((h) => ({
        id: h.id,
        label: h.label ?? h.name ?? h.id,
        runs_capable: Array.isArray(h.capabilities) && h.capabilities.includes('runs'),
        // Honest capability surface: exact engine support, not a guess.
        session_resume: engineSupportsSessionChat(h.id),
        memory_tools: supportsMemoryTools(h.id),
        shared_knowledge_execution: false,
        supported_intents: supportedIntentsFor(h.id),
      }));
    } catch { /* harness listing is advisory for callers */ }
    res.json({
      success: true,
      data: {
        intents,
        results_index: true,
        results_endpoints: [
          'GET /api/external/v1/results',
          'GET /api/external/v1/results/:resultId',
          'PATCH /api/external/v1/results/:resultId',
        ],
        watch: {
          policy_fields: ['lineId', 'source_id', 'harness', 'cadence_minutes', 'window_rows',
            'task_brief', 'threshold_overrides', 'route_overrides', 'quiet_hours', 'escalation',
            'auto_resolve_windows', 'session_digest_max_chars', 'session_tail_entries', 'notify_channel_id'],
          template_vars: ['line_name', 'window_from', 'window_to', 'window_rows', 'session_digest', 'date'],
          endpoints: [
            'PUT /api/external/v1/watch/policies',
            'GET /api/external/v1/watch/policies?lineId=',
            'GET /api/external/v1/watch/overview?lineId=',
            'GET /api/external/v1/watch/session?lineId=&page=',
            'POST /api/external/v1/watch/run-now',
          ],
          events: ['incident_update', 'dispatch_update', 'watch_cycle', 'watch_health'],
        },
        harnesses,
      },
    });
  } catch (err) {
    sendError(res, err, 'EXTERNAL_CAPABILITIES_ERROR');
  }
});

// ── POST /v1/analyze — launch an analysis on a selected harness ────────────
// Body: {
//   folderPath (required), analysisIntent (default deep-diagnosis),
//   harness (default claude — must be omp / claude / mock / …), sceneName?,
//   question? (→ objective + user_question), reportLanguage? (default zh),
//   wait?: bool (block until terminal; cap wait_timeout_minutes, default 30)
// }
router.post('/v1/analyze', analyzeRateLimit, async (req, res) => {
  try {
    const body = req.body || {};
    const harness = body.harness || 'claude';
    let sourceSpecs = runSourceSpecsFromBody(body);
    const hasExplicitData = Boolean(body.folderPath || body.dataPath || (Array.isArray(body.dataPaths) && body.dataPaths.length > 0));
    let implicitDefault = false;
    if (sourceSpecs.length === 0 && !hasExplicitData && body.lineId) {
      const defaults = lineDefaultSourceIds({ user: req.user, lineId: body.lineId });
      if (defaults.length > 0) {
        sourceSpecs = defaults.map((sourceId) => ({
          sourceId, params: body.sourceParams, range: body.sourceRange, filename: undefined,
        }));
        implicitDefault = true;
      }
    }
    const defaultSourceIds = implicitDefault ? sourceSpecs.map((spec) => spec.sourceId) : [];
    const sourceDefaultFields = implicitDefault ? { source_default: true, source_default_ids: defaultSourceIds } : {};
    const intent = body.analysisIntent
      ? findIntent(body.analysisIntent)
      : (sourceSpecs.length ? 'online-diagnosis' : 'deep-diagnosis');
    if (body.analysisIntent && !intent) {
      return res.status(400).json({
        success: false, code: 'EXTERNAL_INTENT_UNKNOWN',
        error: `unknown analysisIntent: ${body.analysisIntent}`,
        supported: Object.keys(ANALYSIS_INTENTS),
      });
    }
    await assertRunHarnessUsable(harness);
    // Server-side pre-pull: named sources (never URLs) are fetched into the
    // managed ingest bundle and analyzed as a folder (data + report_context).
    let pulledSource = null;
    let pulls = [];
    if (sourceSpecs.length === 1) {
      const s = sourceSpecs[0];
      const pre = await prepullForRun({
        user: req.user, sourceId: s.sourceId, params: s.params, range: s.range,
        ...(s.filename ? { filename: s.filename } : {}),
      });
      pulledSource = pre.pulled;
      pulls = [pre.pulled];
      if (pre.dataPath) {
        // An original file (xlsx / zip …) is a single input, not a folder.
        body.dataPath = pre.dataPath;
        body.folderPath = undefined;
      } else {
        // Analyze the dataset folder so report_context.json travels with the CSV.
        body.folderPath = pre.folderPath ?? body.folderPath;
      }
    } else if (sourceSpecs.length > 1) {
      const pre = await prepullManyForRun({ user: req.user, sources: sourceSpecs, lineId: body.lineId ?? null });
      pulls = pre.pulls;
      body.folderPath = pre.folderPath;
      body.dataPath = undefined;
      body.dataPaths = undefined;
    }
    if (!pulledSource && !pulls.length && !body.folderPath && !body.dataPath && !(Array.isArray(body.dataPaths) && body.dataPaths.length)) {
      return res.status(400).json({
        success: false, code: 'EXTERNAL_DATA_REQUIRED',
        error: 'folderPath (or dataPath/dataPaths, sourceId/sourceIds, or a lineId with enabled line-bound API tools) is required',
      });
    }
    if (!pulledSource && !pulls.length) {
      // dataPaths wins over folderPath/dataPath in createDiagnosisRun, so it must
      // be validated too — the internal route already does (diagnosis.routes.mjs).
      if (Array.isArray(body.dataPaths)) {
        for (const dp of body.dataPaths) await validateDataPath(dp);
      }
      if (body.folderPath) await validateDataPath(body.folderPath);
      if (body.dataPath) await validateDataPath(body.dataPath);
    }

    const preprocessingMode = body.preprocessingMode
      ?? (sourceSpecs.length > 1 && intent === 'stability-report' ? 'integrate_merge' : undefined);
    const created = createDiagnosisRun({
      folderPath: body.folderPath,
      dataPath: body.dataPath,
      dataPaths: body.dataPaths,
      sceneName: body.sceneName,
      harness,
      analysisIntent: intent,
      // The run's identity is a service-owned line UUID, never a display alias.
      // Version references and dataset references are persisted independently.
      lineId: body.lineId,
      knowledgePolicy: body.knowledgePolicy,
      datasetRefs: body.datasetRefs,
      executeImmediately: true,
      // DOE ontology-first policy (contracts §7.3). Omitted fields fall back to
      // mode=auto/data_stage=collected; `off` is refused unless the dev override
      // is explicitly set (an external caller can never silently skip the gate).
      ontologyMode: body.ontologyMode,
      ontologyScene: body.ontologyScene,
      ontologySource: body.ontologySource,
      ontologyDataStage: body.ontologyDataStage,
      ontologyDevOverride: body.ontologyDevOverride,
      preprocessingMode,
      reportLanguage: body.reportLanguage || 'zh',
      userQuestion: body.question || '',
      maxTurns: body.maxTurns,
      // Deep-diagnosis on multi-MB tables can exceed the 120min engine default;
      // docs §3.1 promise this field — wire it through (it was silently dropped).
      timeoutMinutes: body.timeoutMinutes,
      // The run belongs to the API token's user (tenancy + run-management filter).
      userId: req.user?.id ?? null,
      ownerUserId: req.user,
    });
    const runId = created.runId;
    for (const p of pulls) {
      if (p?.call_id) {
        try { attachRun(p.call_id, runId); } catch { /* audit backfill is best effort */ }
      }
    }
    // Non-wait callers track THIS id through the task manager: the entry owns
    // progress polling and, once terminal, the stored unified result incl.
    // report file paths (md + every html artifact).
    const task = createTask(runId, {
      intent, harness, scene: body.sceneName ?? null, objective: body.question ?? null,
    });
    try {
      triggerDiagnosis(runId, req.user);
    } catch (execErr) {
      // launch failure leaves the run marked failed — the result view reports it
      console.warn(`[external] analyze launch failed: ${execErr.message}`);
    }

    const wait = body.wait === true;
    const capMs = Math.max(1, Number(body.wait_timeout_minutes) || 30) * 60 * 1000;
    if (wait) {
      const deadline = Date.now() + capMs;
      let cur = await refreshTask(task.task_id, req.user);
      while (cur && !TERMINAL.has(cur.status) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 2000));
        cur = await refreshTask(task.task_id, req.user);
      }
      if (cur && TERMINAL.has(cur.status)) {
        return res.json({ success: true, data: { ...cur, ...sourceDefaultFields } });
      }
      return res.status(202).json({
        success: true,
        data: { ...(cur || task), wait: 'timeout_still_running', ...sourceDefaultFields },
      });
    }

    res.status(202).json({
      success: true,
      data: {
        task_id: task.task_id,
        run_id: runId,
        status: task.status,
        links: task.links,
        ...(pulls.length ? { source_pull: { tool_id: pulls[0].tool_id ?? pulls[0].source_id ?? null, rows: pulls[0].rows ?? null }, source_pulls: pulls.map((p) => ({ tool_id: p.tool_id ?? p.source_id ?? null, rows: p.rows ?? null, call_id: p.call_id ?? null })) } : {}),
        ...sourceDefaultFields,
      },
    });
  } catch (err) {
    sendError(res, err, 'EXTERNAL_ANALYZE_ERROR');
  }
});

// ── GET /v1/tasks — list tasks tracked by this backend instance ────────────
// Scoped to the token's user: tasks for runs the caller may not see are absent.
router.get('/v1/tasks', (req, res) => {
  res.json({ success: true, data: listTaskEntries(req.user) });
});

// ── Results library (2026-10-25): summary index → id → detail, for agents ──
// Index cards carry display_text = description || summary; `brief=true` is the
// token-saving mode (no key_numbers, display_text capped at 160 chars).
router.get('/v1/results', (req, res) => {
  try {
    const data = listResults(req.user, req.query);
    res.json({ success: true, data: data });
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      code: err.code || 'RESULTS_QUERY_INVALID',
      error: err.message,
    });
  }
});

// ── Results-library categories — same service as the console mount ────────
// Created for agent integrations: manage categories and read a category's
// every description without crossing into the /history console domain.
// ROUTE ORDER: these must precede /v1/results/:resultId, or "categories"
// is captured as a result id.
router.get('/v1/results/categories', (req, res) => {
  res.json({ success: true, data: listResultCategories(req.user) });
});

router.post('/v1/results/categories', (req, res) => {
  try {
    res.status(201).json({ success: true, data: createResultCategory(req.body?.name, req.user) });
  } catch (err) {
    res.status(err.status || 500).json({
      success: false, code: err.code || 'CATEGORY_ERROR', error: err.message,
    });
  }
});

router.patch('/v1/results/categories/:id', (req, res) => {
  try {
    res.json({ success: true, data: renameResultCategory(req.params.id, req.body?.name, req.user) });
  } catch (err) {
    res.status(err.status || 500).json({
      success: false, code: err.code || 'CATEGORY_ERROR', error: err.message,
    });
  }
});

router.delete('/v1/results/categories/:id', (req, res) => {
  try {
    res.json({ success: true, data: deleteResultCategory(req.params.id, req.user) });
  } catch (err) {
    res.status(err.status || 500).json({
      success: false, code: err.code || 'CATEGORY_ERROR', error: err.message,
    });
  }
});

// The category-centric description view: every result of one category.
router.get('/v1/results/categories/:id/results', (req, res) => {
  try {
    const view = listResultsByCategory(req.params.id, req.user, {
      limit: req.query.limit,
      offset: req.query.offset,
    });
    res.json({ success: true, data: view });
  } catch (err) {
    res.status(err.status || 500).json({
      success: false, code: err.code || 'RESULTS_ERROR', error: err.message,
    });
  }
});

// Detail: summary_json (auditable key numbers + sources), metadata (report /
// artifacts / fingerprint), report_md full text (include_md=false to skip).
router.use('/v1/results', humanReviewRouter);

router.get('/v1/results/:resultId', (req, res) => {
  try {
    const includeMd = req.query.include_md !== 'false' && req.query.include_md !== '0';
    const detail = getResultDetail(req.params.resultId, { user: req.user, includeMd });
    res.json({ success: true, data: detail });
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      code: err.code || 'RESULTS_ERROR',
      error: err.message,
    });
  }
});

// Editable: description / tags / title / category_id. summary is read-only.
router.patch('/v1/results/:resultId', (req, res) => {
  try {
    const detail = updateResult(req.params.resultId, req.body || {}, req.user);
    res.json({ success: true, data: detail });
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      code: err.code || 'RESULTS_ERROR',
      error: err.message,
    });
  }
});

// ── GET /v1/tasks/:taskId — live progress view (poll this) ─────────────────
router.get('/v1/tasks/:taskId', async (req, res) => {
  let entry = await refreshTask(req.params.taskId, req.user);
  if (!entry) {
    // fall back to run-based lookup when the caller only knows the run id
    const byRun = getTaskByRun(req.params.taskId);
    if (byRun) entry = await refreshTask(byRun.task_id, req.user);
  }
  if (!entry) return res.status(404).json({ success: false, error: 'Task not found' });
  const pendingHil = entry.run_id ? getRunPendingHil(entry.run_id, req.user) : null;
  res.json({ success: true, data: pendingHil ? { ...entry, pending_hil: pendingHil } : entry });
});

// ── GET /v1/tasks/:taskId/result — the stored analysis result ──────────────
// Returns the manager's stored result (stable across calls): summary/score/
// verdict/report.md plus concrete md/html file paths. 409 while still running.
router.get('/v1/tasks/:taskId/result', async (req, res) => {
  const entry = await refreshTask(req.params.taskId, req.user);
  if (!entry) return res.status(404).json({ success: false, error: 'Task not found' });
  if (!TERMINAL.has(entry.status)) {
    return res.status(409).json({
      success: false,
      code: 'EXTERNAL_TASK_RUNNING',
      error: `task is ${entry.status} — result is available after completion`,
      data: { task_id: entry.task_id, status: entry.status, progress: entry.progress },
    });
  }
  res.json({
    success: true,
    data: {
      task_id: entry.task_id,
      run_id: entry.run_id,
      status: entry.status,
      finished_at: entry.finished_at,
      result: entry.result,
      error: entry.error,
    },
  });
});

// ── GET /v1/analyze/:runId — unified status/result view (run-based) ────────
// Token-scoped: a run the caller may not see answers 404 like a missing one.
router.get('/v1/analyze/:runId', async (req, res) => {
  const view = await buildExternalResult(req.params.runId, req.user);
  if (!view) return res.status(404).json({ success: false, error: 'Run not found' });
  const pendingHil = getRunPendingHil(req.params.runId, req.user);
  res.json({ success: true, data: pendingHil ? { ...view, pending_hil: pendingHil } : view });
});

// ── POST /v1/analyze/:runId/hil — answer a native HIL prompt ────────────────
// OMP extension_ui_request (ask/form/confirm/select/input/editor), Claude
// AskUserQuestion / permission approvals, ACP/Codex/OpenCode approvals.
// Body: { hilId?, response: {...} } (or the response fields directly).
router.post('/v1/analyze/:runId/hil', async (req, res) => {
  const resolved = submitRunHil(req.params.runId, req.body || {}, req.user);
  if (!resolved) {
    return res.status(404).json({ success: false, code: 'HIL_NOT_FOUND', error: 'No pending HIL request for this run' });
  }
  res.json({ success: true, data: { run_id: req.params.runId, hilId: resolved.hilId, status: resolved.status, answered: true } });
});

// ── GET /v1/analyze/:runId/stream — SSE; ends with a `result` event ────────
router.get('/v1/analyze/:runId/stream', async (req, res) => {
  const { runId } = req.params;
  const streamInfo = startStream(runId, req.user);
  if (!streamInfo) {
    return res.status(404).json({ success: false, error: 'Run not found' });
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  const sendSSE = (event, data) => {
    if (!res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  // Already terminal → emit the unified result immediately and close.
  const current = await buildExternalResult(runId, req.user);
  if (current && TERMINAL.has(current.status)) {
    sendSSE('result', current);
    res.end();
    return;
  }

  const unsub = subscribeSSE(runId, (event, data) => {
    if (res.destroyed) return;
    if (event === 'stream_end') {
      buildExternalResult(runId, req.user).then((final) => {
        if (final) sendSSE('result', final);
        if (!res.destroyed) res.end();
      });
    } else {
      sendSSE(event, data);
    }
  });

  req.on('close', () => {
    unsub();
    if (!res.destroyed) res.end();
  });

  if (streamInfo.currentStatus === 'pending') {
    try { triggerDiagnosis(runId, req.user); } catch { /* failed runs report via result */ }
  }
});

// ── POST /v1/chat — dialogue into a live analysis run ──────────────────────
router.post('/v1/chat', async (req, res) => {
  const { run_id: runId, message } = req.body || {};
  if (!runId || !message || typeof message !== 'string') {
    return res.status(400).json({
      success: false,
      error: 'run_id and message (string) are required',
    });
  }
  try {
    const result = await chatWithRun(runId, message, req.user);
    if (result?.reason === 'not_found') {
      // Foreign runs answer exactly like missing ones — no existence leak.
      return res.status(404).json({ success: false, code: 'RUN_NOT_FOUND', error: 'Run not found' });
    }
    if (!result?.ok) {
      return res.status(409).json({
        success: false,
        code: 'EXTERNAL_CHAT_UNAVAILABLE',
        error: 'Run not found or no live engine process — chat requires a running analysis.',
      });
    }
    const sent = result.sent || {};
    res.json({
      success: true,
      data: {
        run_id: runId,
        delivered: true,
        mode: sent.mode,
        resumed: sent.mode === 'session',
        reason: sent.reason ?? null,
      },
    });
  } catch (err) {
    res.status(err.status || 500).json({
      success: false,
      code: err.code || 'CHAT_ERROR',
      error: err.message,
      harness: err.harness ?? null,
      run_id: err.runId ?? runId,
    });
  }
});

// ── POST /v1/analyze/:runId/stop — stop a running analysis ─────────────────
router.post('/v1/analyze/:runId/stop', (req, res) => {
  try {
    // Token-scoped: a run the caller may not see (or a nonexistent one) → 404.
    if (!getRunStatus(req.params.runId, req.user)) {
      return res.status(404).json({ success: false, error: 'Run not found' });
    }
    stopDiagnosis(req.params.runId, req.user);
    res.json({ success: true, data: { run_id: req.params.runId, status: 'stopped' } });
  } catch (err) {
    sendError(res, err, 'EXTERNAL_STOP_ERROR');
  }
});

export default router;
