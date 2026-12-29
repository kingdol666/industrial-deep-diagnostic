// Diagnosis Service — Core business logic for diagnosis orchestration
// Handles: run creation, Claude process management, streaming, concurrency
// admission (queued runs), questions

import { v4 as uuid } from 'uuid';
import { readdir, stat, realpath, lstat } from 'fs/promises';
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'fs';
import { spawnSync } from 'child_process';
import { join, basename, relative, isAbsolute, resolve } from 'path';
import {
  startDiagnosis as claudeStartDiagnosis, startSessionChat as claudeStartSessionChat,
  parseStreamEvent as claudeParseStreamEvent, isDangerousCommand,
  PROJECT_ROOT, WORKSPACE_DIR, DATA_DIR,
  registerChild as claudeRegisterChild, closeQuery as claudeCloseQuery,
  getSessionMessages, getSessionInfo,
  resolveAnalysisIntent, resolvePreprocessingMode,
} from '../engine/claude-client.mjs';
import {
  startDiagnosis as ompStartDiagnosis, startSessionChat as ompStartSessionChat,
  parseStreamEvent as ompParseStreamEvent,
  registerChild as ompRegisterChild, closeQuery as ompCloseQuery,
  parseOmpSessionId,
} from '../engine/omp-client.mjs';
import * as mockEngine from '../engine/mock-client.mjs';
import * as codexEngine from '../engine/codex-client.mjs';
import * as opencodeEngine from '../engine/opencode-client.mjs';
import {
  geminiClient, copilotClient, cursorClient, crushClient, gooseClient, piClient,
} from '../engine/oneshot-specs.mjs';
import { dshClient, hermesClient, qwenClient } from '../engine/acp-client.mjs';
import { hasHarness } from '../harness/registry.mjs';
import * as harnessOptionsModule from '../harness/engine-options.mjs';
import { assertHarnessUsable } from '../harness/availability.mjs';
import { buildArtifactManifest, resolveRunDir } from './artifact-manifest.service.mjs';
import { specialistDeliveryIssues } from '../../../../.claude/shared/scripts/specialist_delivery.mjs';
import { assertOntologyIntentSupported } from './ontology-intent-guard.mjs';
import { assertIntentSupportedOnHarness } from './intent-capability.service.mjs';
import { defaultHarnessChain } from '../harness/engines.mjs';

// ── Engine dispatch: route execution by the run's harness ──
// (多 Harness 架构 · 原则 1: 上层只依赖统一契约 — startDiagnosis /
// startSessionChat / parseStreamEvent / registerChild / closeQuery.)
function clientShape(mod) {
  return {
    startDiagnosis: mod.startDiagnosis,
    startSessionChat: mod.startSessionChat,
    parseStreamEvent: mod.parseStreamEvent,
    registerChild: mod.registerChild,
    closeQuery: mod.closeQuery,
  };
}

const ENGINES = {
  claude: {
    startDiagnosis: claudeStartDiagnosis,
    startSessionChat: claudeStartSessionChat,
    parseStreamEvent: claudeParseStreamEvent,
    registerChild: claudeRegisterChild,
    closeQuery: claudeCloseQuery,
  },
  omp: {
    startDiagnosis: ompStartDiagnosis,
    startSessionChat: ompStartSessionChat,
    parseStreamEvent: ompParseStreamEvent,
    registerChild: ompRegisterChild,
    closeQuery: ompCloseQuery,
  },
  mock: clientShape(mockEngine),
  codex: clientShape(codexEngine),
  opencode: clientShape(opencodeEngine),
  dsh: dshClient,
  hermes: hermesClient,
  qwen: qwenClient,
  gemini: geminiClient,
  copilot: copilotClient,
  cursor: cursorClient,
  crush: crushClient,
  goose: gooseClient,
  pi: piClient,
};

export function normalizeHarness(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!id) {
    // 默认引擎（config harness.default，默认 omp — 适配最全的已装引擎）
    return defaultHarnessChain()[0];
  }
  if (id === 'omp' || id === 'claude') return id;
  // 已注册引擎按 id 分发；未知值（历史 DB 行/拼错）保持 Claude 引擎兜底。
  return hasHarness(id) ? id : 'claude';
}

/**
 * Harness id as REQUESTED by an external caller — empty/absent resolves to
 * the configured default (omp), explicit values are returned normalized for
 * strict validation (unknown → 400 / unavailable → 409 by the caller).
 */
export function resolveRequestedHarness(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!id) return defaultHarnessChain()[0];
  // 显式给出但未注册的 id 原样返回 — assertHarnessUsable 会给出 400 人话报错
  return id;
}

// ── 执行前强校验 (原则 7): unknown 400 / not installed 409 / ok → probe ──
export function assertRunHarnessUsable(harness) {
  return assertHarnessUsable(resolveRequestedHarness(harness));
}

export function resolveEngine(harnessId) {
  return ENGINES[normalizeHarness(harnessId)] || ENGINES.claude;
}

/** Close a runId on EVERY engine — each closeQuery is a no-op when unknown. */
export function closeAllEngines(runId) {
  for (const engine of Object.values(ENGINES)) {
    try { engine.closeQuery(runId); } catch { /* individual engine cleanup must not block others */ }
  }
}
import {
  createRun, setChild, getChild, updateStatus, getStatus, emit, closeRun,
  hasRun, subscribe, setMeta, getMeta, resetRun, listRunIds, setStallAbortHandler,
} from '../engine/diagnosis-engine.mjs';
import { createRunQueue } from './runQueue.mjs';
import { db, stmts } from '../db/database.mjs';
import { canView, resolveOwnerId, INTERNAL } from './tenancy.mjs';
import {
  assertSessionHarnessMatch, sessionMap, clampChatTurns, CHAT_TURN_PASSTHROUGH,
  resolveChatRoute, hasRebuildContext, rebuildNotice,
} from './session-integrity.service.mjs';
import { extractIntentOutcome, enrichRunOutcome, effectiveIntent } from './intent-outcome.service.mjs';
import { upsertResultFromRun } from './results-library.service.mjs';
import { assertKnowledgeExecutionPolicy, assertKnowledgeHarness, bindKnowledgeTools, bindKnowledgeTransport, preflightKnowledgeRun, validateKnowledgeSelection } from './knowledge-runtime.service.mjs';
import { bindToolRuntime } from './tool-runtime.service.mjs';
import { parseResultJson } from '../engine/blocks/canonical.mjs';
import { formatHilAnswerText } from '../engine/hil-protocol.mjs';
import { withRunScope } from '../engine/run-scope.mjs';
import {
  openHil, resolveHil, cancelHil, cancelScope, getPendingHil,
  findPendingByNative, resolveScopedHil,
} from './hil.service.mjs';
import { recordRunLocalObservations } from './knowledge-writeback.service.mjs';
import { authorizeBoundInputs, authorizeOntologySource } from './line-input.service.mjs';
import { ontologySceneOwners, sceneVisibleToLine } from './knowledge-promote.service.mjs';
import {
  normalizeKnowledgeBinding, requireLineAction,
} from './production-line.service.mjs';
import { classifyProviderError, tagProviderError, withProviderCause } from './provider-error.service.mjs';
import {
  config, diagnosis as diagConfig, security as secConfig,
  pipeline as pipeConfig, engine as engConfig,
} from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import { isInside } from '../utils/pathGuard.mjs';
import { resolveEnhancementPolicy } from '../utils/enhance-intent.mjs';
import { findMatch as ontologyFindMatch } from '../../../../.claude/shared/scripts/ontology_store.mjs';
import { hasFinalEndorsement } from '../../../../.claude/shared/scripts/audit-verdict.mjs';

// Guard: prevent double execution of the same run. Holds one execution slot per
// run whose engine query is live — see MAX_CONCURRENT_RUNS below.
// A Continue can replace the query while its predecessor is still starting or
// winding down. Only the current attempt may publish events or release the slot.
const executingRuns = new Map();
// B4: one live session-chat turn per run (two concurrent resumes would race and
// kill each other); separate from executingRuns, which guards full executions.
const activeChatTurns = new Set();
// Deferred in-memory cleanup timers for settled runs. A chat/continue turn
// started inside the close window must cancel the pending timer: otherwise
// closeRun removes the run entry mid-turn and the assistant reply + stats
// events are silently dropped (observed live: a 72s chat reply on a run that
// completed 25s earlier had its text logged but no message/stats events).
const closeTimers = new Map();
function cancelCloseRun(runId) {
  const timer = closeTimers.get(runId);
  if (timer) {
    clearTimeout(timer);
    closeTimers.delete(runId);
  }
}
function scheduleCloseRun(runId) {
  cancelCloseRun(runId);
  // A live chat/continue turn owns the engine entry. This can be called from
  // the still-awaiting completion handler AFTER the terminal event was emitted
  // and a client already started a chat turn — scheduling here would kill that
  // turn. The turn re-arms cleanup in its own finally block.
  if (activeChatTurns.has(runId)) return;
  const timer = setTimeout(() => {
    if (closeTimers.get(runId) !== timer) return;
    closeTimers.delete(runId);
    if (executingRuns.has(runId) || activeChatTurns.has(runId)) return;
    closeRun(runId);
  }, engConfig.close_run_delay_seconds * 1000);
  timer.unref?.();
  closeTimers.set(runId, timer);
}
// Runs explicitly stopped by the user. The engine's exit handler must not
// overwrite the persisted `stopped` status with a `failed` result afterwards
// (OMP exits non-zero when its child process is killed; that is expected).
const stoppingRuns = new Map();
function markStopping(runId) {
  const marker = Symbol();
  stoppingRuns.set(runId,marker);
  // A stuck query may never exit. Its safety timer must not undo a later stop.
  setTimeout(() => {
    if (stoppingRuns.get(runId) === marker) stoppingRuns.delete(runId);
  }, 60_000).unref?.();
}

// FIFO admission queue for runs that arrived while every execution slot was
// taken. A queued run's stored status is 'queued'; it is started through the
// same execution path as a direct start once a slot frees.
const executionQueue = createRunQueue();

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'stopped', 'expired']);
const PAUSED_STATUSES = new Set(['awaiting_input']);
// A queued run holds no engine process — it must not read as an active engine
// run (nor as a paused one asking for input).
const QUEUED_STATUSES = new Set(['queued']);
const DEFAULT_MAX_CONCURRENT_RUNS = 2;
const MISSING_CONVERSATION_RE = /No conversation found with session ID/i;

/**
 * Concurrency cap for diagnosis executions (P0-5): env MAX_CONCURRENT_RUNS
 * wins, then config `diagnosis.max_concurrent_runs`, then 2. Read per check so
 * an operator (or a test) can change it without restarting the process.
 */
export function resolveMaxConcurrentRuns() {
  const raw = process.env.MAX_CONCURRENT_RUNS;
  if (raw !== undefined && raw !== '') {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed);
    logger.warn(`Ignoring invalid MAX_CONCURRENT_RUNS=${raw} (expected a positive number)`, { context: 'Diagnosis' });
  }
  const configured = Number(diagConfig.max_concurrent_runs);
  if (Number.isFinite(configured) && configured >= 1) return Math.floor(configured);
  return DEFAULT_MAX_CONCURRENT_RUNS;
}

/** Introspection for tests / ops: current cap, executing ids, waiting ids. */
export function getConcurrencySnapshot() {
  return {
    maxConcurrentRuns: resolveMaxConcurrentRuns(),
    executing: [...executingRuns.keys()],
    queued: executionQueue.list(),
    queuedCount: executionQueue.size,
  };
}

function formatResumeError(err, runId, sessionId) {
  if (MISSING_CONVERSATION_RE.test(err?.message || '')) {
    return `选中的诊断 Claude session 已不可恢复：${sessionId || 'unknown'}。runId=${runId} 只是本系统运行编号，不会作为 Claude session 传入。请重新启动一次诊断或选择仍可恢复的会话。`;
  }
  return err?.message || 'Diagnosis failed';
}

// Validate that a resolved data path is safe (contained within project root)
export async function validateDataPath(dataPath) {
  if (typeof dataPath !== 'string' || dataPath.trim() === '') {
    const err = new Error('Data path must be a non-empty string');
    err.code = 'DATA_PATH_INVALID';
    err.status = 400;
    throw err;
  }
  const resolvedRoot = await realpath(PROJECT_ROOT);
  // Containment must go through pathGuard.isInside: `relative()` returns an
  // ABSOLUTE path when the target sits on another drive/root, so a plain
  // `rel.startsWith('..')` test let C:\… escape a D:\ project root.
  const contained = (resolved) => {
    const rel = relative(resolvedRoot, resolved);
    return rel !== '' && isInside(resolvedRoot, resolved);
  };
  const traversal = () => {
    const err = new Error(`Path traversal blocked: ${dataPath}`);
    err.code = 'PATH_TRAVERSAL';
    err.status = 403;
    return err;
  };
  if (isAbsolute(dataPath)) {
    if (!existsSync(dataPath)) {
      const err = new Error(`Data not found: ${dataPath}`);
      err.code = 'DATA_NOT_FOUND';
      err.status = 404;
      throw err;
    }
    const resolved = await realpath(dataPath);
    if (!contained(resolved)) throw traversal();
    return { absolutePath: resolved, relativePath: relative(resolvedRoot, resolved) };
  }

  const candidates = [join(PROJECT_ROOT, dataPath), join(DATA_DIR, dataPath)];
  let resolved = null;

  for (const abs of candidates) {
    if (existsSync(abs)) {
      resolved = await realpath(abs);
      if (contained(resolved)) {
        return { absolutePath: resolved, relativePath: relative(resolvedRoot, resolved) };
      }
    }
  }

  if (!resolved) {
    const err = new Error(`Data not found: ${dataPath}`);
    err.code = 'DATA_NOT_FOUND';
    err.status = 404;
    throw err;
  }

  throw traversal();
}

// Line-data self-fetch authorization: the run's own line binding, independent of
// the knowledge policy — a memory-disabled line run may still pull its window.
function resolveLineDataActor(run) {
  if (!run?.line_id || !run.owner_user_id) return null;
  try {
    const owner = db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(run.owner_user_id);
    if (!owner) return null;
    requireLineAction(owner, run.line_id, 'run');
    return owner;
  } catch (err) {
    logger.warn(`line-data actor unavailable for ${run.run_id}: ${err.message}`, { context: 'LineData', runId: run.run_id });
    return null;
  }
}

// Resolve the ontology asset policy for a run (L1 of optimization plan v4):
//   mode 'auto'  — fingerprint the data; exact store match → reuse, scene match → extend, else full build
//   mode 'full'  — always build from scratch (user override)
//   mode 'reuse'/'extend' with ontologySource — explicit directive
// Returns the directive consumed by both engines' runtime protocol AND by the skill's Phase -1.
function resolveOntologyDirective({ ontologyMode, ontologyScene, explicitSource, input, dataPath, folderPath, dataPaths }) {
  const mode = ['full', 'reuse', 'extend'].includes(ontologyMode) ? ontologyMode : 'auto';
  const firstDataFile = Array.isArray(dataPaths) ? dataPaths[0] : (dataPath || null);
  const scene = explicitSource?.scene_key || ontologyScene || undefined;
  try {
    if (mode === 'full') {
      return { mode: 'full', source: null, hit: 'built', reason: 'user forced full build' };
    }
    if (explicitSource && (mode === 'reuse' || mode === 'extend')) {
      return { mode, ...explicitSource, hit: mode === 'reuse' ? 'reused' : 'extended', reason: 'user explicit' };
    }
    // auto
    const target = firstDataFile || folderPath;
    if (!target) return { mode: 'full', source: null, hit: 'built', reason: 'no data file to fingerprint' };
    const owners = ontologySceneOwners();
    const found = ontologyFindMatch(target, {
      scene,
      requireUniqueScene: true,
      sceneFilter: (key) => sceneVisibleToLine(key, input.line_id, { owners, allowLegacy: Boolean(scene) }),
    });
    if (found.match !== 'miss') {
      const asset = authorizeOntologySource(input, found.ontology_path, { scene_key: found.scene_key, auto_scene: !scene });
      if (explicitSource && explicitSource.source !== asset.source) {
        return { mode: 'full', source: null, hit: 'built', reason: 'explicit source differs from fingerprint match' };
      }
      const reuse = found.match === 'exact';
      return { ...asset, auto_scene: !scene, mode: reuse ? 'reuse' : 'extend', hit: reuse ? 'reused' : 'extended', reason: found.reason };
    }
    return { mode: 'full', source: null, hit: 'built', reason: found.reason };
  } catch (e) {
    logger.warn(`Ontology directive resolution failed (falling back to full): ${e.message}`, { context: 'Ontology' });
    return { mode: 'full', source: null, hit: 'built', reason: `fingerprint error: ${e.message}` };
  }
}

// Re-check the run's grant at every spawn, including queued runs, retries
// and session resumes. Missing in-memory metadata grants no store access.
function runtimeOntologyGrant(run, ontology) {
  if (ontology?.source) return authorizeOntologySource(run, ontology.source, ontology);
  if (ontology?.scene_key && sceneVisibleToLine(ontology.scene_key, run.line_id, { allowLegacy: !ontology.auto_scene })) {
    return { scene_key: ontology.scene_key };
  }
  return {};
}

// Resolve the DOE ontology policy for a `doe-analysis` run (Phase 1 P1-6).
// Before this fix the DOE intent blanked the ontology entirely, so the
// ontology-first flow (prepare → brief → analyzer) could never run. A DOE run
// now ALWAYS carries a directive with profile="doe", and `off` is refused in
// production — only an explicit dev override may disable the ontology stage.
// `mode` uses the DOE namespace {auto, full, reuse, extend} (contracts §7.3);
// `data_stage` is design_only|collected. The store lookup itself happens in the
// deterministic stage (doe_ontology_prepare.py) at run time, so `hit` stays
// "pending" — nothing is claimed that has not happened yet.
const DOE_ONTOLOGY_MODES = ['auto', 'full', 'reuse', 'extend'];
function resolveDoeOntologyDirective({ ontologyMode, ontologyScene, ontologyDataStage, ontologyDevOverride } = {}) {
  const requested = typeof ontologyMode === 'string' ? ontologyMode.trim() : '';
  const devOverride = ontologyDevOverride === true || ontologyDevOverride === 'true';
  const dataStage = ['design_only', 'collected'].includes(ontologyDataStage)
    ? ontologyDataStage
    : 'collected';
  const sceneKey = typeof ontologyScene === 'string' && ontologyScene.trim() ? ontologyScene.trim() : null;

  if (requested === 'off') {
    if (devOverride) {
      return {
        profile: 'doe', mode: 'off', scene_key: sceneKey, data_stage: dataStage,
        source: null, hit: 'skipped', dev_override: true,
        reason: 'ontology stage disabled by explicit dev override (ontologyDevOverride=true)',
      };
    }
    return {
      profile: 'doe', mode: 'auto', scene_key: sceneKey, data_stage: dataStage,
      source: null, hit: 'pending', refused_off: true,
      reason: 'ontology mode "off" is refused for the DOE intent (production hard gate) — running auto',
    };
  }
  const mode = DOE_ONTOLOGY_MODES.includes(requested) ? requested : 'auto';
  return {
    profile: 'doe', mode, scene_key: sceneKey, data_stage: dataStage,
    source: null, hit: 'pending',
    reason: 'doe-analysis intent — ontology-first policy (prepare → brief → analyzer)',
  };
}

// Watch-family ontology policy (stability-report / quick-screen, plan v2 P1.5).
// Same shape as the DOE directive but with the watch profile name; the store
// lookup happens in the deterministic stage (the skill's ontology_prepare.py)
// at run time, so `hit` stays "pending". `ontologyDataStage`/`ontologyDevOverride`
// are doe-only fields — accepted by the guard, ignored here by design.
function resolveWatchOntologyDirective({ profile, ontologyMode, ontologyScene, ontologySource } = {}) {
  const requested = typeof ontologyMode === 'string' ? ontologyMode.trim() : '';
  const sceneKey = typeof ontologyScene === 'string' && ontologyScene.trim() ? ontologyScene.trim() : null;
  const source = typeof ontologySource === 'string' && ontologySource.trim() ? ontologySource.trim() : null;
  if (requested === 'off') {
    // Same production hard gate as the DOE profile: `off` is never silently
    // honored for watch intents (no dev-override channel exists for them).
    return {
      profile, mode: 'auto', scene_key: sceneKey, data_stage: 'collected',
      source, hit: 'pending', refused_off: true,
      reason: `ontology mode "off" is refused for the ${profile} profile (production hard gate) — running auto`,
    };
  }
  const mode = DOE_ONTOLOGY_MODES.includes(requested) ? requested : 'auto';
  return {
    profile, mode, scene_key: sceneKey, data_stage: 'collected', source, hit: 'pending',
    reason: `${profile === 'stability' ? 'stability-report'
      : (profile === 'improvement' ? 'improvement-advisory' : 'quick-screen')} intent — `
      + 'ontology-first policy (prepare → analyze/watch)',
  };
}

// Create a new diagnosis run (DB + engine state).
// `params.ownerUserId` (accepts a user object or an id) is persisted as the
// run's owner_user_id; absent/null → NULL row (unowned = admin-only, which is
// what an AUTH_ENABLED=0 dev-mode request produces — no identity exists).
export function createDiagnosisRun(params) {
  const { dataPath, folderPath, dataPaths, userQuestion, sceneName, maxTurns, timeoutMinutes, reportLanguage,
          model, permissionMode } = params;
  const harness = normalizeHarness(params.harness);
  const knowledgeActor = params.ownerUserId && { id: resolveOwnerId(params.ownerUserId) };
  const knowledgeBinding = normalizeKnowledgeBinding(knowledgeActor, params.lineId, params.knowledgePolicy, params.datasetRefs);
  const input = { line_id: knowledgeBinding.lineId, owner_user_id: knowledgeActor?.id, harness };
  let authorizedPaths;
  if (knowledgeBinding.lineId) {
    assertKnowledgeHarness(harness, knowledgeBinding.knowledgePolicy);
    validateKnowledgeSelection(knowledgeActor, knowledgeBinding.lineId, knowledgeBinding.knowledgePolicy, knowledgeBinding.datasetRefs);
    if (params.executeImmediately === true) assertKnowledgeExecutionPolicy(knowledgeBinding.knowledgePolicy, knowledgeBinding.datasetRefs);
    authorizedPaths = authorizeBoundInputs({ ...input, data_path: Array.isArray(dataPaths) && dataPaths.length ? JSON.stringify(dataPaths) : (folderPath || dataPath) });
  }

  // Analysis intent — every intent is executed by the real agent; a
  // non-default one re-points the run at its skill protocol (buildIntentDirective).
  const analysisIntent = resolveAnalysisIntent(params.analysisIntent);
  if (!analysisIntent) {
    const err = new Error(`Unknown analysisIntent: ${JSON.stringify(params.analysisIntent)}`);
    err.status = 400;
    err.code = 'ANALYSIS_INTENT_UNKNOWN';
    throw err;
  }
  const isDefaultIntent = analysisIntent === 'deep-diagnosis';
  // Intent × harness capability gate: an engine that explicitly declares it
  // cannot run this intent is a 400 up front, never a silent wrong-skill run.
  assertIntentSupportedOnHarness(analysisIntent, harness);
  // Ontology directives are only defined for the diagnosis pipeline and the
  // DOE profile; reject the fields on other intents instead of ignoring them.
  assertOntologyIntentSupported(analysisIntent, params);
  // Folder-input preprocessing policy (plan v2 §4): stability-report only,
  // single-primary by default, integrate-merge is an explicit opt-in.
  const preprocessingMode = resolvePreprocessingMode(analysisIntent, params.preprocessingMode);

  // Per-harness model / permission-mode switching — validated against the
  // harness's own catalog (mirrors what the engine really supports), so an
  // unsupported choice is a 400, never a silent fallback.
  // A run-level `model` always wins; otherwise the harness's per-intent default
  // (config.<harness>.intent_models[intent]) applies — weak models stall on
  // the long deep-diagnosis pipeline, so operators can pin a stronger one there.
  const intentModelDefault = (() => {
    const table = harness === 'omp' ? config.omp?.intent_models : (harness === 'claude' ? config.claude?.intent_models : null);
    const v = table && typeof table === 'object' ? table[analysisIntent] : null;
    return typeof v === 'string' && v.trim() ? v.trim() : null;
  })();
  const requestedModel = model || intentModelDefault || null;
  const { validateEngineOption } = harnessOptionsModule;
  const check = validateEngineOption(harness, { model: requestedModel, permissionMode });
  if (!check.ok) {
    const err = new Error(check.errors.map((e) => e.message).join(' | '));
    err.status = 400;
    err.code = check.errors[0].code;
    throw err;
  }
  const effectiveModel = requestedModel;
  const effectivePermissionMode = permissionMode || null;

  // Enhancement (E0-E8) policy — Phase C of optimization plan v4.
  // Non-default intents run a different skill protocol: the E0-E8 chain and
  // the ontology Phase -1 directives are pipeline-specific and must not leak
  // into those prompts.
  const enhancement = isDefaultIntent
    ? resolveEnhancementPolicy(params.enhancement, userQuestion)
    : { policy: 'off', intentHit: false, matched: [] };

  // Ontology asset policy — Phase A of optimization plan v4 (deep-diagnosis);
  // a `doe-analysis` run gets the DOE-profile directive instead (P1-6);
  // watch-family intents (stability-report / quick-screen) get their own
  // profile directives (plan v2 P1.5/P2.4).
  const ontologyScene = typeof params.ontologyScene === 'string' ? params.ontologyScene.trim() : '';
  const profile = {
    'deep-diagnosis': 'diagnosis', 'doe-analysis': 'doe', 'stability-report': 'stability',
    'improvement-advisory': 'improvement', 'quick-screen': 'sentinel', 'online-diagnosis': 'sentinel',
  }[analysisIntent];
  const explicitSource = params.ontologySource && authorizeOntologySource(input, params.ontologySource,
    { scene_key: ontologyScene, profile });
  const ontology = isDefaultIntent
    ? resolveOntologyDirective({
        ontologyMode: params.ontologyMode,
        ontologyScene,
        explicitSource, input,
        dataPath, folderPath, dataPaths: authorizedPaths || dataPaths,
      })
    : (analysisIntent === 'doe-analysis'
        ? resolveDoeOntologyDirective({
            ontologyMode: params.ontologyMode,
            ontologyScene: explicitSource?.scene_key || ontologyScene,
            ontologyDataStage: params.ontologyDataStage,
            ontologyDevOverride: params.ontologyDevOverride,
          })
        : profile
          ? resolveWatchOntologyDirective({
              profile,
              ontologyMode: params.ontologyMode,
              ontologyScene: explicitSource?.scene_key || ontologyScene,
              ontologySource: explicitSource?.source,
            })
          : null);

  let mode, dataPathForDb, scene, dataFolder;

  if (dataPaths && Array.isArray(dataPaths) && dataPaths.length > 0) {
    mode = 'multi';
    dataPathForDb = JSON.stringify(dataPaths);
    const first = dataPaths[0];
    const parts = first.split('/');
    dataFolder = parts.length > 1 ? parts[0] : null;
    scene = sceneName || basename(first).replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9]/g, '_');
  } else if (folderPath) {
    mode = 'folder';
    const relPath = isAbsolute(folderPath)
      ? relative(PROJECT_ROOT, folderPath)
      : folderPath;
    dataPathForDb = relPath;
    dataFolder = relPath;
    scene = sceneName || basename(relPath).replace(/[^a-zA-Z0-9]/g, '_');
  } else if (dataPath) {
    mode = 'file';
    const relPath = isAbsolute(dataPath)
      ? relative(PROJECT_ROOT, dataPath)
      : dataPath;
    dataPathForDb = relPath;
    const pathParts = relPath.split('/');
    dataFolder = pathParts.length > 1 ? pathParts[0] : null;
    scene = sceneName || basename(relPath).replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9]/g, '_');
  } else {
    const err = new Error('One of dataPath, folderPath, or dataPaths is required');
    err.status = 400;
    throw err;
  }

  // DOE / watch ontology directive: when no scene_key was supplied explicitly,
  // fall back to the run's scene name (deterministic and already sanitized).
  if (ontology?.profile === 'doe' && explicitSource) Object.assign(ontology, explicitSource);
  if (ontology?.profile && !ontology.scene_key) {
    ontology.scene_key = scene;
    ontology.auto_scene = true;
    ontology.reason = `${ontology.reason || ''}; scene_key defaulted to the run scene name`.trim();
  }

  const runId = uuid().slice(0, diagConfig.run_id_length);
  const name = `${scene}_${runId}`;

  stmts.insertRunWithKnowledge.run({
    runId,
    name,
    title: name,
    sceneName: scene,
    dataPath: dataPathForDb,
    dataFolder,
    userQuestion: userQuestion || '',
    // Record only what the user actually chose (nullable) — a claude-specific
    // default must never leak into non-claude engine rows.
    model: effectiveModel,
    maxTurns: maxTurns ?? config.claude.max_turns,
    reportLanguage: reportLanguage || diagConfig.default_language,
    harness,
    ontologyHit: ontology?.hit ?? 0,
    enhancementPolicy: enhancement.policy,
    enhancementTriggered: enhancement.intentHit ? 1 : 0,
    analysisIntent,
    userId: knowledgeBinding.lineId ? String(knowledgeActor.id) : (params.userId ? String(params.userId) : null),
    // Persisted (not in-memory meta): executeDiagnosis passes the row's value
    // to the engine, so the knob survives /execute, Continue and queued drains.
    // Only the caller's explicit positive choice is recorded (nullable) — a
    // claude-specific default must not leak into non-claude engine rows, and
    // NULL keeps each engine's own config chain (per-engine → global) in charge.
    timeoutMinutes: Number.isFinite(Number(timeoutMinutes)) && Number(timeoutMinutes) > 0
      ? Number(timeoutMinutes)
      : null,
    ownerUserId: resolveOwnerId(params.ownerUserId),
    lineId: knowledgeBinding.lineId,
    knowledgePolicyJson: knowledgeBinding.knowledgePolicy == null ? null : JSON.stringify(knowledgeBinding.knowledgePolicy),
    datasetRefsJson: knowledgeBinding.datasetRefs == null ? null : JSON.stringify(knowledgeBinding.datasetRefs),
  });

  createRun(runId);
  setMeta(runId, {
    ontology,
    enhancement,
    analysisIntent,
    preprocessingMode,
    model: effectiveModel,
    permissionMode: effectivePermissionMode,
  });

  return { runId, name, status: 'pending', mode, harness, analysisIntent, ontologyHit: ontology?.hit ?? 0, enhancementPolicy: enhancement.policy, enhancementIntent: enhancement.intentHit,
    line_id: knowledgeBinding.lineId, knowledge_policy: knowledgeBinding.knowledgePolicy, dataset_refs: knowledgeBinding.datasetRefs };
}

// ── Zombie pending hygiene ──────────────────────────────────────────────
// A run created via POST /start whose follow-up /execute never arrived would
// sit in 'pending' forever. The frontend always executes immediately after
// start, so a pending run older than this horizon is definitionally orphaned.
// listRuns() lazily flips such rows to 'expired' — running / awaiting_input /
// completed / failed / stopped rows are never touched.
const PENDING_EXPIRY_MS = 24 * 60 * 60 * 1000;

/** True when a run row is a stale pending older than the expiry horizon. */
export function isStalePendingRun(run, now = Date.now()) {
  if (!run || run.status !== 'pending' || !run.created_at) return false;
  // SQLite datetime('now') stores 'YYYY-MM-DD HH:MM:SS' in UTC.
  const createdMs = Date.parse(`${String(run.created_at).replace(' ', 'T')}Z`);
  return Number.isFinite(createdMs) && now - createdMs >= PENDING_EXPIRY_MS;
}

function expireStalePendingRuns(runs) {
  for (const run of runs) {
    if (!isStalePendingRun(run)) continue;
    try {
      stmts.updateRunStatus.run({ runId: run.run_id, status: 'expired' });
      // Keep the in-process engine view in sync so engineStatus cannot
      // shadow the freshly expired DB status with a stale 'pending'.
      updateStatus(run.run_id, 'expired');
      run.status = 'expired';
      syncRunManifestStatus(run.run_id, 'expired', run.workspace_path || null);
    } catch (e) {
      logger.warn(`Failed to expire stale pending run ${run.run_id}: ${e.message}`, { context: 'Diagnosis' });
    }
  }
}

function describeRunKnowledge(run) {
  function parse(value) {
    try { return value == null ? null : JSON.parse(value); }
    catch { return null; }
  }
  return {
    line_id: run.line_id ?? null,
    knowledge_policy: parse(run.knowledge_policy_json),
    dataset_refs: parse(run.dataset_refs_json),
  };
}

// List all runs enriched with engine status.
// `viewer` = req.user for API callers (own runs, or all for an admin; legacy
// NULL-owner runs are admin-only); INTERNAL for trusted service-internal calls.
export function listRuns(viewer = INTERNAL) {
  const runs = stmts.getAllRuns.all().filter((r) => canView(viewer, r.owner_user_id));
  expireStalePendingRuns(runs);
  return runs.map(r => ({
    ...r,
    ...describeRunKnowledge(r),
    engineStatus: getStatus(r.run_id) || r.status,
  }));
}

// Get single run status
// ── 异步任务视图(AgentWorkShop diag-bridge 任务管理面)─────────────────
// POST /api/diagnosis/tasks 即返 task_id(=runId,诊断在引擎子进程后台执行);
// GET /api/diagnosis/tasks/:id 返回状态与结果(诊断总结 + 报告 md 绝对路径)。
export function getDiagTaskView(taskId, viewer = INTERNAL) {
  // Read-time outcome enrichment: specialist runs completed before the
  // artifact-first contract (or orphaned by a crash) still answer with the
  // score/verdict their own artifacts contain.
  const run = enrichRunOutcome(getRunStatus(taskId, viewer));
  if (!run) return null;
  const raw = run.engineStatus || run.status;
  // Terminal mapping (plan v2 Phase C3): expired runs used to be reported as
  // "running", which made a wait-mode caller spin until its timeout. Both
  // `expired` (never executed, past its pending horizon) and `awaiting_input`
  // (blocked on a human answer) are real states a caller must see.
  // `queued` is a REAL admission state (waiting for a concurrency slot), not a
  // flavour of running — folding it into 'running' made POST /tasks promise
  // execution that had not started.
  const taskStatus = raw === 'completed' ? 'completed'
    : (raw === 'failed' || raw === 'interrupted') ? 'failed'
      : raw === 'stopped' ? 'stopped'
        : raw === 'expired' ? 'expired'
          : raw === 'awaiting_input' ? 'awaiting_input'
            : raw === 'queued' ? 'queued'
              : 'running';
  const view = {
    task_id: run.run_id,
    status: taskStatus,
    run_status: raw,
    name: run.name ?? null,
    scene: run.scene_name ?? null,
    harness: run.harness ?? null,
    created_at: run.created_at ?? null,
    finished_at: run.completed_at ?? null,
    result: null,
  };
  if (taskStatus === 'completed') {
    let summary = '';
    const reportAbs = run.report_path ? join(PROJECT_ROOT, run.report_path) : null;
    if (reportAbs && existsSync(reportAbs)) {
      try {
        const md = readFileSync(reportAbs, 'utf8');
        const sectionRe = /^##?\s*(结论|总结|最终结论|conclusion|summary)[^\n]*\n?([\s\S]*?)(?=\n##?\s|\s*$)/im;
        const sec = md.match(sectionRe);
        summary = (sec ? (sec[2] || sec[1]) : md).trim().slice(0, 1500);
      } catch { /* 读取失败回退 judge_verdict */ }
    }
    view.result = {
      summary: summary || run.judge_verdict || '',
      verdict: run.judge_verdict ?? null,
      score: run.score ?? null,
      report_md_path: reportAbs,
      // AR-01: the artifact manifest rides on the SAME result view that both the
      // tasks API and /api/external/v1 return, so the two surfaces cannot drift.
      artifacts: buildArtifactManifest(
        resolveRunDir(PROJECT_ROOT, run.workspace_path),
        { analysisIntent: run.analysis_intent },
      ),
    };
  }
  if (taskStatus === 'failed') {
    view.result = { error: run.error_message ?? 'diagnosis failed' };
  }
  return view;
}

// Single run row + live engine status, or null when the run does not exist OR
// `viewer` may not see it — the two cases are deliberately indistinguishable
// (routes answer 404 for both; no existence leak).
export function getRunStatus(runId, viewer = INTERNAL) {
  const run = stmts.getRunById.get(runId);
  if (!run) return null;
  if (!canView(viewer, run.owner_user_id)) return null;
  const engineStatus = getStatus(runId);
  return { ...run, ...describeRunKnowledge(run), engineStatus: engineStatus || run.status };
}

/** Cheap ownership probe for callers that only need a yes/no (external API). */
export function canViewRun(runId, viewer = INTERNAL) {
  if (viewer === INTERNAL) return true;
  const run = stmts.getRunById.get(runId);
  if (!run) return false;
  return canView(viewer, run.owner_user_id);
}

function parseEventStreamRow(row) {
  if (!row) return null;
  try {
    const payload = row.payload_json ? JSON.parse(row.payload_json) : {};
    return {
      type: payload.type || row.event_type || 'unknown',
      subtype: payload.subtype || row.event_subtype || null,
      data: payload.data ?? null,
      _seq: payload.seq ?? row.seq ?? 0,
      _ts: payload.ts ?? row.created_at ?? null,
    };
  } catch {
    return {
      type: row.event_type || 'unknown',
      subtype: row.event_subtype || null,
      data: null,
      _seq: row.seq ?? 0,
      _ts: row.created_at ?? null,
    };
  }
}

export function getRunEventStream(runId) {
  return stmts.getEventStreamByRunId.all(runId).map(parseEventStreamRow).filter(Boolean);
}

// Snapshot event window: the newest N events. A claude run can emit tens of
// thousands of events (measured 53k = 11.5 MB); the view renders the tail, so
// sending the whole stream only costs bandwidth and parse time. The pending
// question is derived from the tail — a paused run emits nothing while paused,
// so its question is always inside the window.
export const SNAPSHOT_EVENTS_DEFAULT = 2000;
export const SNAPSHOT_EVENTS_MAX = 10000;

export function clampSnapshotEventsLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return SNAPSHOT_EVENTS_DEFAULT;
  return Math.min(SNAPSHOT_EVENTS_MAX, Math.max(100, Math.trunc(n)));
}

export function getRunEventStreamTail(runId, limit = SNAPSHOT_EVENTS_DEFAULT) {
  const rows = stmts.getEventStreamTail.all(runId, clampSnapshotEventsLimit(limit));
  return { events: rows.map(parseEventStreamRow).filter(Boolean), total: stmts.countEventStreamByRunId.get(runId).n };
}

function derivePendingHilFromEvents(events) {
  let latestHil = null;
  let latestLegacyQuestion = null;
  for (const event of events) {
    if (!event) continue;
    if (event.type === 'hil_request' && event.data?.hilId) {
      latestHil = event.data;
    } else if (event.type === 'hil_result' && event.data?.hilId) {
      if (latestHil && latestHil.hilId === event.data.hilId) latestHil = null;
    } else if (event.type === 'question' && event.data?.questionId) {
      latestLegacyQuestion = event.data;
    } else if (event.type === 'question_result') {
      latestLegacyQuestion = null;
    } else if ((event.type === 'status' && event.data?.isRetry === true) ||
               ((event.type === 'status' || event.type === 'complete') && TERMINAL_STATUSES.has(event.data?.status))) {
      latestHil = null;
      latestLegacyQuestion = null;
    }
  }
  if (latestHil) return latestHil;
  if (latestLegacyQuestion) {
    return {
      hilId: latestLegacyQuestion.questionId,
      kind: 'question',
      harness: 'claude',
      status: 'pending',
      toolUseId: latestLegacyQuestion.toolUseId || null,
      questions: latestLegacyQuestion.questions || [],
    };
  }
  return null;
}

function derivePendingQuestionFromEvents(events) {
  let latestQuestion = null;
  for (const event of events) {
    if (!event) continue;
    if (event.type === 'question' && event.data?.questionId) {
      latestQuestion = event.data;
    } else if (event.type === 'question_result') {
      latestQuestion = null;
    } else if (event.type === 'hil_result' && event.data?.hilId && latestQuestion?.questionId === event.data.hilId) {
      latestQuestion = null;
    } else if ((event.type === 'status' && event.data?.isRetry === true) ||
               ((event.type === 'status' || event.type === 'complete') && TERMINAL_STATUSES.has(event.data?.status))) {
      latestQuestion = null;
    }
  }
  return latestQuestion;
}

// Dual-mode 2nd argument for backward compatibility with both call shapes:
//   (runId, { eventsLimit })   — console snapshot route (options object)
//   (runId, viewer)            — tenancy-scoped callers (user object / id)
// A plain user object carries no eventsLimit key, so it lands in `viewer`.
export function getRunRealtimeSnapshot(runId, optionsOrViewer = {}) {
  const isOptions = optionsOrViewer && typeof optionsOrViewer === 'object' && !Array.isArray(optionsOrViewer)
    && (optionsOrViewer.eventsLimit !== undefined || optionsOrViewer.viewer !== undefined);
  const options = isOptions ? optionsOrViewer : {};
  const viewer = isOptions ? (optionsOrViewer.viewer ?? INTERNAL) : (optionsOrViewer ?? INTERNAL);
  const run = getRunStatus(runId, viewer);
  if (!run) return null;
  const liveStatus = getStatus(runId) || run.status;
  const hasActiveEngineRun = !TERMINAL_STATUSES.has(liveStatus)
    && !PAUSED_STATUSES.has(liveStatus)
    && !QUEUED_STATUSES.has(liveStatus)
    && hasRun(runId);
  const limit = clampSnapshotEventsLimit(options.eventsLimit);
  const { events, total } = getRunEventStreamTail(runId, limit);
  const liveHil = getPendingHil('run', runId);
  const pendingHil = liveHil || derivePendingHilFromEvents(events);
  const pendingQuestion = (liveHil && liveHil.kind === 'question'
      ? { questionId: liveHil.hilId, toolUseId: liveHil.toolUseId || null, questions: liveHil.questions || [] }
      : null)
    || derivePendingQuestionFromEvents(events)
    || (pendingHil?.kind === 'question'
      ? { questionId: pendingHil.hilId, toolUseId: pendingHil.toolUseId || null, questions: pendingHil.questions || [] }
      : null);
  return {
    run,
    events,
    events_total: total,
    events_truncated: total > events.length,
    events_limit: limit,
    liveStatus,
    hasActiveEngineRun,
    pendingHil: pendingHil || null,
    currentQuestion: pendingQuestion ? {
      questionId: pendingQuestion.questionId,
      toolUseId: pendingQuestion.toolUseId,
      questions: (pendingQuestion.questions || []).map(q => ({
        id: q.id || null,
        question: q.question || '',
        header: q.header || '',
        options: (q.options || []).map(o => ({
          label: o.label || '',
          description: o.description || '',
          preview: o.preview || '',
        })),
        multiSelect: q.multiSelect || false,
      })),
    } : null,
  };
}

// Stop a running diagnosis. A run the caller may not see is a 404 (the route
// answers it identically to an unknown id) — stopping is an act on the run.
export function stopDiagnosis(runId, viewer = INTERNAL) {
  const run = stmts.getRunById.get(runId);
  if (!run) {
    const err = new Error(`Run not found: ${runId}`);
    err.status = 404;
    err.code = 'RUN_NOT_FOUND';
    throw err;
  }
  // A run the caller may not see is a 404 (the route answers it identically to
  // an unknown id) — stopping is an act on the run.
  if (!canView(viewer, run.owner_user_id)) {
    const err = new Error('Run not found');
    err.status = 404;
    err.code = 'NOT_FOUND';
    throw err;
  }
  const stoppable = new Set(['pending', 'queued', 'running', 'awaiting_input']);
  if (!stoppable.has(run.status)) {
    const err = new Error(`Run is already ${run.status}: ${runId}`);
    err.status = 409;
    err.code = 'RUN_TERMINAL';
    throw err;
  }
  markStopping(runId);
  // Close on every engine — each is a no-op when the runId is unknown.
  closeAllEngines(runId);
  cancelScope('run', runId, 'stopped');
  // A stopped run must not stay in the FIFO: the drain would otherwise start a
  // cancelled run as soon as a slot frees.
  const wasQueued = executionQueue.remove(runId);
  updateStatus(runId, 'stopped');
  stmts.updateRunStatus.run({ runId, status: 'stopped' });
  syncRunManifestStatus(runId, 'stopped');
  emit(runId, { type: 'status', data: { status: 'stopped', runId } });
  emit(runId, { type: 'complete', data: { status: 'stopped', runId } });
  // Stopping an idle 'running' row frees its slot without a stream end.
  if (!wasQueued) drainExecutionQueue();
  return { runId, status: 'stopped' };
}

// Stall watchdog escalation (engine sweep → here): fail the run honestly with
// RUN_STALLED instead of letting a wedged subagent burn the whole max-time.
export async function abortStalledRun(runId, info = {}) {
  const run = stmts.getRunById.get(runId);
  if (!run || run.status !== 'running') return null;
  const idle = info.idleMinutes ?? null;
  const error = `Run stalled: no progress for ${idle ?? '?'} min (stall_abort threshold ${info.abortThresholdMinutes ?? '?'} min) — aborted by the stall watchdog`;
  markStopping(runId);
  try { closeAllEngines(runId); } catch { /* best-effort */ }
  cancelScope('run', runId, 'stalled');
  const wasQueued = executionQueue.remove(runId);
  updateStatus(runId, 'failed');
  stmts.failRun.run({ runId, error });
  syncRunManifestStatus(runId, 'failed');
  emit(runId, { type: 'status', data: { status: 'failed', runId, error, code: 'RUN_STALLED' } });
  emit(runId, { type: 'complete', data: { status: 'failed', runId, error, code: 'RUN_STALLED' } });
  try {
    const { reconcileRunOutcome } = await import('./schedule.service.mjs');
    reconcileRunOutcome(runId, { status: 'failed', error });
  } catch (e) {
    logger.warn(`Stall abort reconcile failed for ${runId}: ${e.message}`, { context: 'Engine', runId });
  }
  try {
    const { appendCycleFromRun } = await import('./watch-session.service.mjs');
    appendCycleFromRun(runId);
  } catch { /* cycle bookkeeping is best-effort */ }
  if (wasQueued) drainExecutionQueue();
  return { runId, status: 'failed', error };
}
setStallAbortHandler((runId, info) => {
  abortStalledRun(runId, info).catch((e) => logger.error(`Stall abort failed for ${runId}: ${e.message}`, { context: 'Engine', runId }));
});

// CP-5 machine visibility: the diagnostician quality gate was a prompt-only
// check (run 9257ab5a: judge scored 92 while the gate reported 2 criticals).
// Persist the deterministic gate verdict before admitting the first delivery.
export function recordRunQualityGate(runId, workspacePath) {
  const run = stmts.getRunById.get(runId);
  if (!run || !workspacePath || effectiveIntent(workspacePath, run.analysis_intent) !== 'deep-diagnosis') return null;
  const runDir = isAbsolute(workspacePath) ? workspacePath : join(PROJECT_ROOT, workspacePath);
  if (!existsSync(join(runDir, '04_diagnostics', 'diagnosis.json'))) return null;
  const script = join(PROJECT_ROOT, '.claude', 'skills', 'industrial-diagnostician', 'scripts', 'diagnostic-quality-check.mjs');
  if (!existsSync(script)) return null;
  let summary;
  try {
    const res = spawnSync(process.execPath, [script, runDir], { encoding: 'utf8', timeout: 90_000 });
    let parsed = null;
    try { parsed = JSON.parse(res.stdout || ''); } catch { /* leave as error below */ }
    if (parsed && typeof parsed === 'object') {
      const criticals = (parsed.issues || []).filter((i) => i.severity === 'critical');
      summary = {
        status: parsed.status ?? null,
        critical_issues: parsed.summary?.critical_issues ?? criticals.length,
        warnings: parsed.summary?.warnings ?? null,
        critical_codes: criticals.map((i) => i.code),
        checked_at: new Date().toISOString(),
      };
    } else {
      summary = { status: 'error', exit: res.status ?? null, error: String(res.stderr || '').slice(0, 300), checked_at: new Date().toISOString() };
    }
  } catch (e) {
    summary = { status: 'error', error: String(e.message || e).slice(0, 300), checked_at: new Date().toISOString() };
  }
  try {
    const manifestPath = join(runDir, 'run_manifest.json');
    if (existsSync(manifestPath)) {
      const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
      m.execution_policy = m.execution_policy || {};
      m.execution_policy.quality_gate = summary;
      writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n');
    }
  } catch (e) {
    logger.warn(`Quality-gate manifest write failed for ${runId}: ${e.message}`, { context: 'QualityGate', runId });
  }
  return summary;
}

// Event-log proof visibility: pipeline-log-check was only ever run ad hoc.
// Record its verdict on the manifest before publishing the result.
// Only the 9-step deep-diagnosis pipeline has this event contract — specialist
// intents (quick-screen, stability-report, …) keep their own event protocols
// (prepare_done / analysis_done / …) and must not be judged by it.
export function recordRunEventLogCheck(runId, workspacePath) {
  const run = stmts.getRunById.get(runId);
  if (!run || !workspacePath || effectiveIntent(workspacePath, run.analysis_intent) !== 'deep-diagnosis') return null;
  const runDir = isAbsolute(workspacePath) ? workspacePath : join(PROJECT_ROOT, workspacePath);
  const logPath = join(runDir, '.pipeline_events.jsonl');
  if (!existsSync(logPath)) return null;
  const script = join(PROJECT_ROOT, '.claude', 'skills', 'industrial-analysis-auto', 'scripts', 'pipeline-log-check.mjs');
  if (!existsSync(script)) return null;
  let summary;
  try {
    const res = spawnSync(process.execPath, [script, runDir], { encoding: 'utf8', timeout: 90_000 });
    let parsed = null;
    try { parsed = JSON.parse(res.stdout || ''); } catch { /* leave as error below */ }
    if (parsed && typeof parsed === 'object') {
      summary = {
        validation: parsed.validation ?? null,
        issues: (parsed.issues || []).map((i) => ({ severity: i.severity, code: i.code, message: String(i.message || '').slice(0, 200) })),
        checked_at: new Date().toISOString(),
      };
    } else {
      summary = { validation: 'error', exit: res.status ?? null, error: String(res.stderr || '').slice(0, 300), checked_at: new Date().toISOString() };
    }
  } catch (e) {
    summary = { validation: 'error', error: String(e.message || e).slice(0, 300), checked_at: new Date().toISOString() };
  }
  try {
    const manifestPath = join(runDir, 'run_manifest.json');
    if (existsSync(manifestPath)) {
      const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
      m.execution_policy = m.execution_policy || {};
      m.execution_policy.event_log_check = summary;
      writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n');
    }
  } catch (e) {
    logger.warn(`Event-log manifest write failed for ${runId}: ${e.message}`, { context: 'EventLog', runId });
  }
  return summary;
}

// R10/P-22: mirror the run's terminal status into `<runDir>/run_manifest.json`.
// setup.mjs bootstraps the manifest with `status: "initialized"` and no script
// ever updates it — specialist intents (quick-screen / stability-report / …) therefore
// left manifests reading "initialized" after the run finished. Best-effort: never throws.
export function syncRunManifestStatus(runId, status, workspacePathArg = null) {
  try {
    const run = stmts.getRunById.get(runId);
    let workspacePath = workspacePathArg || run?.workspace_path || null;
    if (!workspacePath) {
      // Stopped / failed specialist runs never persist workspace_path: fall back to
      // the run's own `<ts>_iddline_<runId>` dir or the newest dir for its scene.
      try {
        const dirs = readdirSync(WORKSPACE_DIR, { withFileTypes: true });
        const hit = dirs.find(d => d.isDirectory() && d.name.endsWith(`_iddline_${runId}`));
        if (hit) workspacePath = join(WORKSPACE_DIR, hit.name);
        else if (run?.scene_name) {
          const slug = String(run.scene_name).replace(/[^a-zA-Z0-9_一-龥]/g, '_');
          const mk = (d) => { try { return statSync(join(WORKSPACE_DIR, d.name)).mtimeMs; } catch { return 0; } };
          const matches = dirs.filter(d => d.isDirectory() && (d.name.endsWith(`_${run.scene_name}`) || d.name.endsWith(`_${slug}`)));
          matches.sort((a, b) => mk(b) - mk(a));
          if (matches.length) workspacePath = join(WORKSPACE_DIR, matches[0].name);
        }
      } catch { /* fall through to failure below */ }
    }
    if (!workspacePath) return false;
    const runDir = isAbsolute(workspacePath) ? workspacePath : join(PROJECT_ROOT, workspacePath);
    const manifestPath = join(runDir, 'run_manifest.json');
    if (!existsSync(manifestPath)) return false;
    const m = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const now = new Date().toISOString();
    m.status = String(status);
    m.updated_at = now;
    if (status === 'completed' && !m.completed_at) m.completed_at = now;
    m.pipeline = m.pipeline && typeof m.pipeline === 'object' ? m.pipeline : {};
    m.pipeline.last_status = String(status);
    m.pipeline.last_status_at = now;
    const intent = run?.analysis_intent || m.analysis_intent || null;
    if (intent && !m.analysis_intent) m.analysis_intent = intent;
    if (intent && intent !== 'deep-diagnosis') {
      // specialist runs have no step log wired into the manifest — reflect the
      // terminal state on pipeline.current_step too, so the manifest never reads
      // "initialized / inspect" after the run ended.
      m.pipeline.current_step = status === 'completed' ? 'done' : String(status);
    }
    writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n');
    return true;
  } catch (e) {
    logger.warn(`run_manifest sync failed for ${runId}: ${e.message}`, { context: 'Diagnosis', runId });
    return false;
  }
}

// Resolve a HITL request
export function resolveHITLRequest(hitlId, approved) {
  const entry = hitlRequests.get(hitlId);
  if (!entry) return null;
  hitlRequests.delete(hitlId);
  entry.resolve(approved === true);
  return { hitlId, approved };
}

// Get pending HITL requests for a run
export function getPendingHITL(runId) {
  const pending = [];
  for (const [id, entry] of hitlRequests) {
    if (entry.runId === runId) {
      pending.push({ hitlId: id, runId });
    }
  }
  return pending;
}

// Required products per specialist intent (plan v2 D2). A missing product means
// the run is incomplete regardless of a written report.md.
const REQUIRED_ARTIFACTS = {
  'stability-report': ['line_report/stability_report.json', 'line_report/line_stability_report.html'],
  'quick-screen': ['sentinel/alert.json', 'sentinel/quick_screen_report.html'],
  'online-diagnosis': ['sentinel/alert.json', 'sentinel/quick_screen_report.html'],
  'improvement-advisory': ['advisory/advisory_actions.json', 'advisory/improvement_advisory.html'],
};

function missingRequiredArtifacts(runDir, analysisIntent, harness = null) {
  // The mock engine is an integration-test double: it never runs the skill's
  // scripts, so holding it to the artifact contract would make every mock
  // specialist E2E fail. Real engines are always held to it.
  if (harness === 'mock') return [];
  if (analysisIntent === 'auto') {
    const base = ['auto_route_decision.json'];
    if (!runDir) return base;
    const effective = effectiveIntent(runDir, 'auto');
    if (effective === 'auto') return base; // missing, malformed or unsupported decision
    const selected = REQUIRED_ARTIFACTS[effective] || [];
    return [...base, ...selected].filter((rel) => !existsSync(join(runDir, rel)));
  }
  const required = REQUIRED_ARTIFACTS[analysisIntent];
  if (!required) return [];
  if (!runDir) return required.slice();
  return required.filter((rel) => !existsSync(join(runDir, rel)));
}

// Recheck the products of a new pipeline before it can enter the results and
// case libraries. Keep this out of REQUIRED_ARTIFACTS: that map also authorizes
// fallback adoption of a wrong-named line workspace.
export function deepDeliveryIssues(runId, runDir) {
  const html = !existsSync(join(runDir, '00_input/html_opt_out'));
  const required = [
    'run_manifest.json', '.pipeline_events.jsonl', '00_input/run_config.json',
    '00_input/input_manifest.json', '01_ontology/ontology.json',
    '02_processed/data_analysis_conclusion.json', '04_diagnostics/diagnosis.json',
    '04_diagnostics/evidence.json', '04_diagnostics/confidence.json', '04_diagnostics/reasoning_chain.json',
    '05_review/judge_feedback.json', 'report.md', 'run_summary.json', 'optimizer.md',
    'pipeline_finalize_report.json', 'evidence_closure_report.json',
  ];
  if (html) required.push('diagnostic-report.html', '05_review/html_review.json');
  const issues = required.filter((rel) => {
    try {
      const stat = statSync(join(runDir, rel));
      return !stat.isFile() || !stat.size;
    } catch { return true; }
  });
  if (issues.length) return issues;
  const json = (rel) => {
    try { return JSON.parse(readFileSync(join(runDir, rel), 'utf8')); }
    catch { return null; }
  };
  const final = json('pipeline_finalize_report.json');
  const sections = ['inventory', 'schema', 'closure', 'judge_cross_audit', 'event_archive'];
  if (final?.overall !== 'PASS' || !sections.every((s) => final.steps_summary?.[s]?.pass === true)) {
    issues.push('pipeline_finalize_report.json: PASS required');
  }
  if (json('evidence_closure_report.json')?.status !== 'PASS') issues.push('evidence_closure_report.json: PASS required');
  if (html && json('05_review/html_review.json')?.verdict !== 'pass') issues.push('html_review.json: pass required');
  const judge = extractIntentOutcome(runDir, 'deep-diagnosis');
  if (judge.verdict !== 'pass' || judge.score === null || judge.score < 90) issues.push('judge_feedback.json: pass and score >= 90 required');
  if (!hasFinalEndorsement(readFileSync(join(runDir, 'optimizer.md'), 'utf8'))) issues.push('optimizer.md: ENDORSED required');
  const quality = recordRunQualityGate(runId, runDir);
  if (quality?.status !== 'PASS') issues.push(`CP-5: ${quality?.critical_codes?.join('/') || 'PASS required'}`);
  const log = recordRunEventLogCheck(runId, runDir);
  if (log?.validation !== 'PASS') issues.push('pipeline-log-check: PASS required');
  return issues;
}

// Send a chat message — resume the run's own session, or rebuild with the same
// harness/intent/data when that engine cannot resume across processes.
//
// Return contract: `false` = run missing or not visible to the caller (the
// route answers 404); otherwise `{ mode: 'session' | 'rebuild', reason? }` so
// callers can report honestly.
function assertLineRunActor(run, viewer) {
  if (!run.line_id || viewer === INTERNAL) return;
  if (!viewer?.id || String(viewer.id) !== String(run.owner_user_id)) {
    throw Object.assign(new Error('Run not found'), { status: 404, code: 'NOT_FOUND' });
  }
}

export async function sendChatMessage(runId, message, viewer = INTERNAL, { maxTurns } = {}) {
  const run = stmts.getRunById.get(runId);
  if (!run) return false;
  if (!canView(viewer, run.owner_user_id)) return false;
  // Soft-deleted runs must not be chatted into (they may be purged at any time).
  if (run.deleted_at) {
    const err = new Error(`Run ${runId} was deleted — restore it before continuing`);
    err.status = 410;
    err.code = 'RUN_DELETED';
    throw err;
  }
  assertLineRunActor(run, viewer);
  preflightKnowledgeRun(run, { resuming: true });
  // B0.4: never let a chat cross harnesses — the stored session id must belong
  // to the run's engine or the resume would look up a missing session.
  assertSessionHarnessMatch(run);
  // A pending/queued run has no analysis to continue; chatting into it would
  // rebuild a pipeline that was never started. Execute it first.
  if (run.status === 'pending' || run.status === 'queued') {
    const err = new Error(`Run ${runId} is still ${run.status} — execute it before chatting`);
    err.status = 400;
    err.code = 'RUN_PENDING';
    throw err;
  }
  // A running run owns a live engine child. The session-resume path below
  // closes engines and spawns a fresh CLI process on the same session file —
  // doing that mid-run kills the diagnosis (observed: omp_process_exit:null
  // the moment a chat landed on a running run). Refuse instead; stop → chat.
  if (run.status === 'running') {
    const err = new Error(`Run ${runId} is still running — stop it before continuing the conversation`);
    err.status = 409;
    err.code = 'RUN_NOT_IDLE';
    err.runId = runId;
    throw err;
  }
  // One live chat turn per run: two concurrent resumes would kill each other.
  if (activeChatTurns.has(runId)) {
    const err = new Error(`A chat turn is already running for ${runId} — wait for it to finish`);
    err.status = 409;
    err.code = 'CHAT_TURN_BUSY';
    throw err;
  }
  const pendingHil = getPendingHil('run', runId) || (() => {
    const { events } = getRunEventStreamTail(runId, SNAPSHOT_EVENTS_DEFAULT);
    return derivePendingHilFromEvents(events);
  })();
  if (pendingHil) {
    const err = new Error(`Run ${runId} is waiting for a human answer — submit the HIL response first`);
    err.status = 409;
    err.code = 'RUN_AWAITING_INPUT';
    err.runId = runId;
    throw err;
  }

  const grant = runtimeOntologyGrant(run, getMeta(runId).ontology);
  const route = resolveChatRoute(run); // throws 409 RESUME_UNSUPPORTED when nothing can run
  cancelCloseRun(runId); // keep the engine entry alive for the whole chat/rebuild turn
  if (route.mode === 'rebuild') {
    return rebuildChatTurn(runId, message, route);
  }

  const engine = resolveEngine(run.harness);
  closeAllEngines(runId);
  // The diagnosis execution for this run is over (its query was just closed) —
  // release the slot like any other execution end so a queued run can start.
  releaseExecutionSlot(runId);
  activeChatTurns.add(runId);
  try {
    if (!hasRun(runId)) createRun(runId);
    updateStatus(runId, run.status);
    stmts.insertLog.run({
      runId,
      role: 'user',
      content: message,
      messageType: 'text',
      toolName: null,
    });
    emit(runId, {
      type: 'user_message',
      data: {
        role: 'user',
        content: message,
        source: 'chat',
      },
    });
    const engineLabel = (run.harness || 'claude').toUpperCase();
    emit(runId, {
      type: 'system',
      subtype: 'session_chat',
      data: { message: `已发送到当前 ${engineLabel} session，不重新启动诊断流程。` },
    });

    let chatQuery;
    const result = withRunScope(run, () => engine.startSessionChat({
      runId,
      sessionId: run.session_id,
      // Resume turns carry the user's message VERBATIM: the run's context lives
      // in the harness session itself, so no extra prompt text is injected.
      message,
      maxTurns: clampChatTurns(maxTurns),
      harness: run.harness || 'claude',
      hil: makeRunHil(runId, run, { sessionChat: true, current: () => !chatQuery || getChild(runId) === chatQuery }),
    }), grant);
    chatQuery = result.query;
    setChild(runId, result.query);
    engine.registerChild(runId, result.query);
    consumeSessionChat(runId, result.query, run.session_id, engine);
    return { mode: 'session' };
  } catch (err) {
    activeChatTurns.delete(runId);
    // A harness mismatch is never recoverable by rebuilding: it means the run's
    // recorded engine and its session disagree, which is a data-integrity bug.
    if (err.status === 409 && err.code === 'RUN_HARNESS_MISMATCH') {
      scheduleCloseRun(runId);
      throw err;
    }
    // Resume failed for a session-shaped reason (CLI lost the session, id
    // expired, engine refused). If the run still has data context, rebuild is
    // strictly better than a dead-end click — and the banner says so.
    if (hasRebuildContext(run)) {
      logger.warn(`Session resume failed for ${runId} (${err.message}); rebuilding with the same harness/intent/data`, {
        context: 'Diagnosis', runId,
      });
      return rebuildChatTurn(runId, message, {
        mode: 'rebuild',
        harness: run.harness || 'claude',
        reason: 'resume_failed',
        detail: err.message,
      });
    }
    const errorMessage = formatResumeError(err, runId, run.session_id);
    emit(runId, { type: 'error', data: { status: run.status, runId, error: errorMessage } });
    const resumeErr = new Error(errorMessage);
    resumeErr.status = 409;
    resumeErr.code = 'RESUME_UNSUPPORTED';
    resumeErr.harness = run.harness || 'claude';
    resumeErr.runId = runId;
    scheduleCloseRun(runId);
    throw resumeErr;
  }
}

/** Rebuild path: same harness / intent / data, with the message as follow-up. */
function rebuildChatTurn(runId, message, route) {
  activeChatTurns.add(runId);
  // A persisted run that was never executed in this process has no engine
  // entry yet, and emit() is a no-op without one. Create it first so the
  // banner is persisted and visible to the UI/stream subscribers.
  if (!hasRun(runId)) createRun(runId);
  const detail = route?.detail ? `（恢复失败：${String(route.detail).slice(0, 160)}）` : '';
  try {
    emit(runId, {
      type: 'system',
      subtype: 'session_chat',
      data: {
        message: rebuildNotice(route) + detail,
        mode: 'rebuild',
        reason: route?.reason || null,
      },
    });
    continueDiagnosis(runId, message, { chatTurn: true });
  } catch (err) {
    // Starting the rebuild failed synchronously (e.g. run became pending) —
    // do not leave the run locked.
    activeChatTurns.delete(runId);
    throw err;
  }
  // The rebuild owns the run for its whole lifetime; executeDiagnosis releases
  // the lock when the run's single result has been consumed.
  return { mode: 'rebuild', reason: route?.reason || null };
}

// A chat turn that goes silent (engine hung, upstream retry loop, lost
// process) must not pin the run busy forever or hold the engine's session
// lock. Reset on every event; a result clears it.
const CHAT_TURN_IDLE_MS = Math.max(1, Number(diagConfig.chat_turn_idle_timeout_minutes ?? 10)) * 60_000;

async function consumeSessionChat(runId, query, sessionId, engine) {
  let turnIdle = null;
  const armIdle = () => {
    clearTimeout(turnIdle);
    turnIdle = setTimeout(() => {
      if (getChild(runId) !== query) return;
      // A pending native HIL prompt is a legitimate wait, not a hung engine.
      if (getPendingHil('run', runId)) { armIdle(); return; }
      logger.warn(`Session chat turn for ${runId} idle > ${Math.round(CHAT_TURN_IDLE_MS / 60000)}min — terminating the turn`, {
        context: 'Diagnosis', runId,
      });
      emit(runId, {
        type: 'error',
        data: {
          status: 'running',
          runId,
          error: `会话聊天超过 ${Math.round(CHAT_TURN_IDLE_MS / 60000)} 分钟无响应，已终止该回合；会话保留，可重新发送重试。`,
          code: 'CHAT_TURN_IDLE_TIMEOUT',
        },
      });
      try { query.close?.(); } catch { /* best effort */ }
    }, CHAT_TURN_IDLE_MS);
  };
  armIdle();
  try {
    for await (const msg of query) {
      if (getChild(runId) !== query) return;
      armIdle();
      const parsed = engine.parseStreamEvent(msg);
      if (!parsed) continue;

      if (parsed.type === 'system') {
        const subtype = parsed.subtype || 'system';
        emit(runId, { type: 'system', subtype, data: parsed });
        if (parsed.subtype === 'init' && parsed.session_id && getMeta(runId).sessionId !== parsed.session_id) {
          stmts.updateRunSession.run({ runId, sessionId: parsed.session_id });
          setMeta(runId, { sessionId: parsed.session_id });
        }
      } else if (parsed.type === 'assistant') {
        const content = parsed.message?.content || [];
        for (const block of content) {
          if (block.type === 'text') {
            stmts.insertLog.run({ runId, role: 'assistant', content: block.text, messageType: 'text', toolName: null });
            emit(runId, { type: 'message', data: { role: 'assistant', content: block.text, source: 'session_chat' } });
          } else if (block.type === 'tool_use') {
            emit(runId, { type: 'tool_use', data: { name: block.name, module: block.module ?? null, tool: block.tool ?? null, input: block.input, id: block.id, source: 'session_chat' } });
          } else if (block.type === 'thinking') {
            emit(runId, { type: 'thinking', data: { content: block.thinking?.slice(0, 500) || '' } });
          }
        }
      } else if (parsed.type === 'user') {
        const userContent = parsed.message?.content || [];
        for (const block of userContent) {
          if (block.type === 'tool_result') {
            const summary = typeof block.text === 'string' && block.text
              ? block.text.slice(0, 300)
              : (typeof block.content === 'string'
                ? block.content.slice(0, 300)
                : (block.content?.map?.(c => typeof c === 'string' ? c : c?.text).join('').slice(0, 300) || ''));
            const structured = parseResultJson(block.text);
            emit(runId, { type: 'tool_result', data: { toolUseId: block.tool_use_id, summary, isError: block.is_error || false, ...(structured !== null ? { data: structured } : {}) } });
          }
        }
      } else if (parsed.type === 'result') {
        emit(runId, {
          type: 'stats',
          data: {
            subtype: 'session_chat',
            durationMs: parsed.duration_ms,
            numTurns: parsed.num_turns,
            totalCost: parsed.total_cost_usd,
            stopReason: parsed.stop_reason,
          },
        });
        // ONE chat turn = ONE result. Release the turn lock and stop consuming
        // here: a resident/mock engine stream can stay open after the result,
        // and waiting for stream end left the run permanently busy (every later
        // message answered 409 CHAT_TURN_BUSY).
        activeChatTurns.delete(runId);
        try { query.close?.(); } catch { /* engine-specific close is best effort */ }
        break;
      } else if (parsed.type === 'stream_event') {
        emit(runId, { type: 'stream_event', subtype: parsed.event?.type || 'event', data: parsed.event });
      }
    }
  } catch (err) {
    if (getChild(runId) !== query) return;
    const message = formatResumeError(err, runId, sessionId);
    const provider = classifyProviderError(message);
    emit(runId, {
      type: 'error',
      data: {
        runId,
        error: message,
        provider_error: provider?.code || null,
        provider_label: provider?.label || null,
      },
    });
  } finally {
    clearTimeout(turnIdle);
    if (getChild(runId) === query && cancelScope('run', runId, 'chat_turn_end')) {
      // Let the pending HIL promises publish cancellation while this query still
      // owns the child. A chat turn has no terminal status to clear stale prompts.
      await Promise.resolve();
    }
    if (getChild(runId) === query) {
      closeAllEngines(runId);
      setChild(runId, null);
      activeChatTurns.delete(runId);
      scheduleCloseRun(runId);
    }
  }
}

// Continue / retry a failed or stopped run. `options.viewer` (default:
// INTERNAL) gates the act: a run the caller may not see is a 404.
export function continueDiagnosis(runId, followUpMessage, options = {}) {
  const run = stmts.getRunById.get(runId);
  if (!run || !canView(options.viewer ?? INTERNAL, run.owner_user_id)) {
    const err = new Error('Run not found');
    err.status = 404;
    err.code = 'NOT_FOUND';
    throw err;
  }
  // Allow continue for ANY non-pending status
  if (run.status === 'pending') {
    const err = new Error('Run is still pending — execute it first');
    err.status = 400;
    throw err;
  }

  assertLineRunActor(run, options.viewer ?? INTERNAL);
  preflightKnowledgeRun(run, { resuming: Boolean(run.session_id) });
  cancelCloseRun(runId);
  // Clear execution guard from previous run (enables re-entry)
  executingRuns.delete(runId);
  stoppingRuns.delete(runId);
  if (!options.chatTurn) activeChatTurns.delete(runId);
  // A run that leaves the queued state must not keep a FIFO slot either.
  executionQueue.remove(runId);

  // Close any existing query — we're starting fresh
  cancelScope('run', runId, 'continue');
  closeAllEngines(runId);

  stmts.updateRunStatus.run({ runId, status: 'running' });

  // The post-run close timer deletes the in-memory entry after the delay, and
  // a backend restart never creates one. setMeta() is a no-op without an entry,
  // so Continue after that window used to lose sessionId/followUpMessage and
  // silently re-inject the original diagnostic prompt as a fresh full run
  // (observed on run 2f84663e). Re-open the entry BEFORE seeding resume meta.
  if (!hasRun(runId)) createRun(runId);
  setMeta(runId, {
    // Continue sends the user's text verbatim (or 'Continue.' when empty): a
    // resumable harness already carries the run context in its session.
    followUpMessage: followUpMessage || null,
    sessionId: run.session_id || null,
    analysisIntent: getMeta(runId).analysisIntent || run.analysis_intent || 'deep-diagnosis',
  });

  if (followUpMessage) {
    if (options.emitUserMessage !== false) {
      emit(runId, {
        type: 'user_message',
        data: {
          role: 'user',
          content: followUpMessage,
          source: 'continue',
        },
      });
    }
    emit(runId, {
      type: 'system',
      subtype: 'continue',
      data: {
        message: '已收到补充说明，继续当前诊断会话。',
      },
    });
  }

  executeDiagnosis(runId, run, true, { ownsChatTurn: options.chatTurn === true });
  return { runId, status: 'running', continued: true };
}

// ── Native human-in-the-loop (HIL) ─────────────────────────────────────────
// Engine-native prompts (OMP extension_ui_request ask/form/confirm/select/...,
// Claude AskUserQuestion / permission canUseTool, ACP/Codex/OpenCode permission
// requests) pause the engine in place: its process stays alive, the request is
// emitted as hil_request, and the user's answer is written back natively. No
// process restart / follow-up resume is needed.
const HIL_UNATTENDED_QUESTION_MARK = '【无人值守纪律';

function isUnattendedRun(runId, run) {
  const scene = String(run?.scene_name || '');
  if (scene.startsWith('watch_')) return true;
  if (String(run?.user_question || '').includes(HIL_UNATTENDED_QUESTION_MARK)) return true;
  try {
    const scheduled = db.prepare('SELECT 1 AS n FROM data_schedule_runs WHERE run_id = ? LIMIT 1').get(String(runId || ''))
      || db.prepare('SELECT 1 AS n FROM data_schedules WHERE last_run_id = ? LIMIT 1').get(String(runId || ''));
    if (scheduled?.n) return true;
  } catch { /* schedule tables may be absent in tiny test fixtures */ }
  return false;
}

function makeRunHil(runId, run, { sessionChat = false, current = () => true } = {}) {
  const fallbackHarness = run?.harness || 'claude';
  return {
    request: async (req = {}) => {
      if (!current()) return { status: 'cancelled', response: { cancelled: true, reason: 'superseded' } };
      const kind = req.kind;
      const payload = req.payload && typeof req.payload === 'object' ? { ...req.payload } : {};
      const harness = req.harness || fallbackHarness;
      const createdAt = new Date().toISOString();
      // Unattended runs (watch / scheduled / dispatched) must never park on a
      // human prompt: surface the attempt and cancel the native request at once.
      // A session-chat turn is always explicitly human-initiated (Continue chat
      // on a scheduled/watch run), so it stays interactive.
      if (!sessionChat && isUnattendedRun(runId, run)) {
        const hilId = `hil_run_${runId}_unattended_${Date.now().toString(36)}`;
        emit(runId, { type: 'hil_request', data: { ...payload, hilId, kind, harness, status: 'pending', unattended: true, createdAt } });
        emit(runId, { type: 'system', subtype: 'hil_unattended', data: { message: 'Unattended run: native HIL prompt auto-cancelled.', kind, harness } });
        emit(runId, { type: 'hil_result', data: { hilId, status: 'cancelled', response: { cancelled: true, reason: 'unattended' }, timestamp: new Date().toISOString() } });
        return { status: 'cancelled', response: { cancelled: true, reason: 'unattended' } };
      }
      const opened = openHil({
        scope: 'run',
        targetId: runId,
        harness,
        kind,
        payload,
        native: { id: req.nativeId, method: req.nativeMethod, toolUseId: req.toolUseId || null },
        timeoutMs: req.timeoutMs,
      });
      const view = opened.request;
      if (kind === 'question') {
        emit(runId, {
          type: 'question',
          data: {
            questionId: view.hilId,
            toolUseId: req.toolUseId || null,
            questions: (payload.questions || []).map((q) => ({
              id: q.id || null,
              question: q.question || '',
              header: q.header || '',
              options: (q.options || []).map((o) => ({
                label: o.label || '', description: o.description || '', preview: o.preview || '',
              })),
              multiSelect: q.multiSelect === true,
            })),
          },
        });
      }
      emit(runId, { type: 'hil_request', data: view });
      if (!sessionChat) {
        updateStatus(runId, 'awaiting_input');
        stmts.updateRunStatus.run({ runId, status: 'awaiting_input' });
        emit(runId, {
          type: 'status',
          data: {
            status: 'awaiting_input', runId, hilId: view.hilId,
            questionId: kind === 'question' ? view.hilId : undefined,
            toolUseId: req.toolUseId || undefined,
          },
        });
      }
      const settled = await opened.promise;
      if (!current()) return settled;
      emit(runId, {
        type: 'hil_result',
        data: {
          hilId: view.hilId, status: settled.status,
          response: settled.response || null, timestamp: new Date().toISOString(),
        },
      });
      if (kind === 'question') {
        emit(runId, {
          type: 'question_result',
          data: {
            questionId: view.hilId,
            answers: settled.response?.answers || null,
            timestamp: new Date().toISOString(),
          },
        });
      }
      if (settled.status === 'answered') {
        const answerText = formatHilAnswerText(kind, payload, settled.response || {});
        if (answerText) {
          emit(runId, {
            type: 'user_message',
            data: { role: 'user', content: answerText, source: 'question_answer', hilId: view.hilId },
          });
          try {
            stmts.insertLog.run({ runId, role: 'user', content: answerText, messageType: 'text', toolName: null });
          } catch { /* audit log is best-effort */ }
        }
      }
      if (!sessionChat && getStatus(runId) === 'awaiting_input') {
        updateStatus(runId, 'running');
        stmts.updateRunStatus.run({ runId, status: 'running' });
        emit(runId, { type: 'status', data: { status: 'running', runId, hilId: view.hilId } });
      }
      return settled;
    },
    cancel: (info = {}) => {
      if (!current()) return false;
      if (info?.nativeId) {
        const entry = findPendingByNative('run', runId, info.nativeId);
        if (entry) return !!cancelHil(entry.hilId, 'native_cancel');
      }
      const pendingView = getPendingHil('run', runId);
      return pendingView ? !!cancelHil(pendingView.hilId, 'native_cancel') : false;
    },
  };
}

export function getRunPendingHil(runId, viewer = INTERNAL) {
  const run = stmts.getRunById.get(runId);
  if (!run || !canView(viewer, run.owner_user_id)) return null;
  const live = getPendingHil('run', runId);
  if (live) return live;
  const { events } = getRunEventStreamTail(runId, SNAPSHOT_EVENTS_DEFAULT);
  return derivePendingHilFromEvents(events);
}

export function submitRunHil(runId, submission = {}, viewer = INTERNAL) {
  const run = stmts.getRunById.get(runId);
  if (!run || !canView(viewer, run.owner_user_id)) return null;
  const body = submission && typeof submission === 'object' ? submission : {};
  const hilId = body.hilId || body.questionId || null;
  const rawResponse = body.response !== undefined
    ? body.response
    : (() => {
        const { hilId: _ignored, ...rest } = body;
        return rest;
      })();
  const response = rawResponse && typeof rawResponse === 'object' ? rawResponse : {};
  const status = response.cancelled === true || body.cancelled === true ? 'cancelled' : 'answered';
  const live = resolveScopedHil('run', runId, hilId, response, status);
  if (live) return live;

  // Restart recovery: the backend died while an engine prompt was pending, so
  // the live HIL handler is gone even though the persisted hil_request remains.
  // Close the prompt cleanly, and for an answer resume the run's session with
  // the structured response as a follow-up (same semantics as legacy /answer).
  const pending = getRunPendingHil(runId, viewer);
  if (!pending) return null;
  if (hilId && pending.hilId && String(hilId) !== String(pending.hilId)) return null;
  if (!hasRun(runId)) createRun(runId);
  const timestamp = new Date().toISOString();
  if (status === 'cancelled') {
    emit(runId, {
      type: 'hil_result',
      data: { hilId: pending.hilId, status: 'cancelled', response, timestamp, reason: 'server_restart' },
    });
    if (pending.kind === 'question') {
      emit(runId, { type: 'question_result', data: { questionId: pending.hilId, answers: null, timestamp } });
    }
    if (run.status === 'awaiting_input') {
      try { stopDiagnosis(runId, viewer); } catch (err) {
        logger.warn(`Failed to stop awaiting_input run ${runId} after restart-HIL cancel: ${err.message}`, { context: 'Diagnosis', runId });
      }
    }
    return { hilId: pending.hilId, status: 'cancelled', response };
  }
  if (!run.session_id) return null;
  const answerText = formatHilAnswerText(pending.kind, pending, response);
  if (!answerText) return null;
  emit(runId, {
    type: 'hil_result',
    data: { hilId: pending.hilId, status: 'answered', response, timestamp, recovered: true },
  });
  if (pending.kind === 'question') {
    emit(runId, {
      type: 'question_result',
      data: { questionId: pending.hilId, answers: response?.answers || null, timestamp },
    });
  }
  emit(runId, {
    type: 'user_message',
    data: { role: 'user', content: answerText, source: 'question_answer', hilId: pending.hilId },
  });
  try {
    stmts.insertLog.run({ runId, role: 'user', content: answerText, messageType: 'text', toolName: null });
  } catch { /* audit log is best-effort */ }
  const followUpMessage = [
    '以下是对你上一轮原生 HIL 交互的正式回答，请基于这些答案继续当前诊断，不要再次重复提问，除非确有新的关键缺失信息：',
    answerText,
  ].join('\n\n');
  try {
    continueDiagnosis(runId, followUpMessage, { emitUserMessage: false, viewer });
  } catch (err) {
    logger.error(`Failed to resume run ${runId} after restart-HIL answer: ${err.message}`, { context: 'Diagnosis', runId });
    return null;
  }
  return { hilId: pending.hilId, status: 'answered', response };
}

// Submit answer to AskUserQuestion (legacy endpoint) — resolves the live HIL
// request when present; otherwise falls back to a follow-up continuation for a
// persisted awaiting_input run whose engine predates this process.
export function answerQuestion(runId, questionId, toolUseId, answers, viewer = INTERNAL) {
  const run = stmts.getRunById.get(runId);
  if (!run || !canView(viewer, run.owner_user_id)) return false;
  const pending = getPendingHil('run', runId);
  if (pending) {
    return !!resolveHil(pending.hilId, { answers }, 'answered');
  }
  if (run.status === 'awaiting_input' && run.session_id) {
    const { events } = getRunEventStreamTail(runId, SNAPSHOT_EVENTS_DEFAULT);
    const pendingQuestion = derivePendingQuestionFromEvents(events);
    if (pendingQuestion) {
      const answerText = Object.entries(answers || {})
        .map(([q, a]) => `- ${q}: ${Array.isArray(a) ? a.join(', ') : a}`)
        .join('\n');
      const hid = pendingQuestion.questionId || questionId || null;
      if (!hasRun(runId)) createRun(runId);
      if (hid) {
        emit(runId, {
          type: 'hil_result',
          data: { hilId: hid, status: 'answered', response: { answers }, timestamp: new Date().toISOString() },
        });
      }
      emit(runId, { type: 'question_result', data: { questionId, answers, timestamp: new Date().toISOString() } });
      const followUpMessage = [
        '以下是对你上一轮结构化问题的正式回答，请基于这些答案继续当前诊断，不要再次重复提问，除非确有新的关键缺失信息：',
        answerText,
      ].join('\n\n');
      try {
        continueDiagnosis(runId, followUpMessage, { emitUserMessage: false });
        return true;
      } catch (err) {
        logger.error(`Failed to resume run ${runId} after answer: ${err.message}`, {
          context: 'Diagnosis',
          runId,
        });
        return false;
      }
    }
  }
  return false;
}

/**
 * Close every live engine process (all active runs + chats' diagnosis turns).
 * Called by the process shutdown handler: without it, killing the backend
 * leaves omp/claude children alive, holding their session files and blocking
 * the next process's resume ("session open for writing in another process").
 */
export function shutdownAllEngines() {
  // Every in-memory run id — active runs AND completed runs holding a chat
  // turn child. closeAllEngines closes each engine's known query for that id.
  const ids = listRunIds();
  for (const runId of ids) {
    try { cancelScope('run', runId, 'shutdown'); } catch { /* best effort */ }
    try { closeAllEngines(runId); } catch { /* best effort */ }
    try { setChild(runId, null); } catch { /* best effort */ }
  }
  return ids.length;
}

/**
 * Can the run's engine actually resume THIS session id across processes?
 * (诚实语义 — engines without cross-process resume get a full re-run with
 * the follow-up context instead of a context-free "resume" that would strip
 * the data paths from the prompt.)
 */
function engineCanResumeSession(harnessId, sessionId) {
  if (!sessionId) return false;
  const id = normalizeHarness(harnessId);
  if (id === 'omp') return !!parseOmpSessionId(sessionId);
  if (id === 'claude') return true; // claude-client validates UUID format itself
  const engine = ENGINES[id];
  if (!engine) return false;
  if (typeof engine.spec?.parseSessionId === 'function') {
    return !!engine.spec.parseSessionId(sessionId)?.resumable;
  }
  return false; // acp / codex / opencode / mock: no cross-process resume
}

// Core diagnosis execution — spawns the run's engine, streams events, handles HITL and AskUserQuestion
async function executeDiagnosis(runId, run, isRetry = false, opts = {}) {
  // Only a rebuild chat turn holds the activeChatTurns lock on behalf of this
  // execution. A new chat turn started by a client DURING the completion
  // handler's awaits owns that lock and must not have it cleared here.
  const ownsChatTurn = opts.ownsChatTurn === true;
  // Guard: prevent double execution of the same run
  if (executingRuns.has(runId)) {
    logger.warn(`executeDiagnosis called twice for run: ${runId} — skipping duplicate`, { context: 'Diagnosis', runId });
    return;
  }
  const attempt = Symbol(runId);
  executingRuns.set(runId, attempt);
  const current = () => executingRuns.get(runId) === attempt;

  if (isRetry) {
    resetRun(runId);
    // Defensive hydration: a retry/continue whose in-memory entry was swept by
    // closeRun or lost to a restart must still resume the persisted session and
    // keep the run's analysis intent. Without this, resetRun() creates an empty
    // meta and the engine silently reruns the original diagnostic prompt.
    const retryMeta = getMeta(runId);
    const hydrate = {};
    if (!retryMeta.sessionId && run.session_id) hydrate.sessionId = run.session_id;
    if (!retryMeta.analysisIntent && run.analysis_intent) hydrate.analysisIntent = run.analysis_intent;
    if (Object.keys(hydrate).length) setMeta(runId, hydrate);
  } else {
    if (!hasRun(runId)) createRun(runId);
  }

  updateStatus(runId, 'running');
  stmts.updateRunStatus.run({ runId, status: 'running' });
  emit(runId, { type: 'status', data: { status: 'running', runId, isRetry } });
  const meta = getMeta(runId);
  const isSessionResume = isRetry && engineCanResumeSession(run.harness, meta.sessionId);
  if (!isRetry && run.user_question) {
    emit(runId, {
      type: 'user_message',
      data: {
        role: 'user',
        content: run.user_question,
        source: 'initial_question',
      },
    });
  }

  let analysisTarget;
  if (isSessionResume) {
    // B0.4: resuming must stay on the run's own engine/session pair.
    assertSessionHarnessMatch(run);
    analysisTarget = { mode: 'resume' };
  } else {
    const dp = run.data_path;
    if (dp && dp.startsWith('[')) {
      // A malformed multi-mode payload must not crash the async executor with
      // an unhandledRejection (triggerDiagnosis fires executeDiagnosis without
      // await) — fail the run instead.
      try {
        analysisTarget = { mode: 'multi', files: JSON.parse(dp) };
      } catch {
        const err = new Error(`Corrupt multi-mode data_path on run ${runId}: JSON parse failed`);
        err.status = 500;
        err.code = 'DATA_PATH_CORRUPT';
        throw err;
      }
    } else if (run.data_folder && dp === run.data_folder) {
      analysisTarget = { mode: 'folder', folderPath: dp };
    } else {
      analysisTarget = { mode: 'file', dataPath: dp };
    }
  }

  let shouldCloseRun = true;
  let resumeSessionId = null;
  let knowledgeTransport = null;
  let toolRuntime = null;
  let agentHeartbeat = null;

  try {
    const followUpMessage = meta.followUpMessage || null;
    const sessionId = meta.sessionId || null;
    resumeSessionId = sessionId;

    // Snapshot workspace dirs BEFORE spawning to detect new dirs
    const preExistingDirs = snapshotWorkspaceDirs();

    const engine = resolveEngine(run.harness);
    const runIntent = meta.analysisIntent || 'deep-diagnosis';
    const runtimeActor = preflightKnowledgeRun(run, { resuming: Boolean(resumeSessionId) });
    const grant = runtimeOntologyGrant(run, meta.ontology);
    // Collect (never inject) the line-memory brief so completion can snapshot it
    // to 00_input/context/line_memory.json for the deterministic consumers
    // (improvement-advisor). History is NOT prefilled into the prompt.
    try {
      const { buildStartMemory } = await import('./line-memory.service.mjs');
      if (!current()) return;
      buildStartMemory(run, { ontology: meta.ontology || null });
    } catch (e) {
      logger.warn(`Line-memory brief failed for ${runId}: ${e.message}`, { context: 'LineMemory', runId });
    }
    const canonicalPaths = authorizeBoundInputs(run);
    if (canonicalPaths && !isSessionResume) {
      if (analysisTarget.mode === 'multi') analysisTarget.files = canonicalPaths;
      else if (analysisTarget.mode === 'folder') analysisTarget.folderPath = canonicalPaths[0];
      else analysisTarget.dataPath = canonicalPaths[0];
    }
    let attemptQuery;
    const isActiveAttempt = () => Boolean(attemptQuery && current() && !stoppingRuns.has(runId) && getChild(runId) === attemptQuery);
    // Native tool modules (ontology + authorized line memory) on claude/omp.
    // The registry is rebuilt per attempt, so the catalog is re-injected on
    // every spawn — including resume — instead of only once at run start.
    toolRuntime = await bindToolRuntime({
      run,
      actor: runtimeActor,
      lineActor: resolveLineDataActor(run),
      active: isActiveAttempt,
      sceneKey: grant.scene_key ?? null,
    });
    const memoryServer = (!toolRuntime && run.harness === 'claude')
      ? await bindKnowledgeTools(run, runtimeActor, isActiveAttempt)
      : null;
    knowledgeTransport = toolRuntime ? null : await bindKnowledgeTransport(run, runtimeActor, isActiveAttempt);
    if (!current()) return;
    if (stoppingRuns.has(runId)) throw new Error('Run stopped before engine launch');
    const hasKnowledgeTools = Boolean(
      memoryServer || knowledgeTransport || toolRuntime?.registry?.hasModule('idd_memory'),
    );
    // Developer modules may mark individual tools sensitive; the registry
    // carries those full names so the event stream redacts them like memory.
    const sensitiveToolNames = toolRuntime?.registry?.sensitiveTools ?? null;
    const workspaceScene = run.line_id
      ? `iddline_${runId.replace(/[^a-z0-9]/gi, '')}`
      : run.scene_name;
    const runHil = makeRunHil(runId, run, { current: () => current() && !stoppingRuns.has(runId) });
    // The engine child inherits the run's line identity (engine/run-scope.mjs):
    // the agent creates the run dir itself and may rewrite any file in it, so
    // in-run consumers (prior-case recall) must not depend on files for it.
    const result = withRunScope(run, () => engine.startDiagnosis({
      analysisTarget,
      userQuestion: run.user_question,
      sceneName: workspaceScene,
      runId,
      maxTurns: run.max_turns,
      // Prefer the persisted per-run value (diagnostic_runs.timeout_minutes,
      // written at create — survives /execute, Continue and queued drains);
      // fall back to the in-process meta for runs created before the column
      // existed. NULL/0 falls through to the harness config chain inside each
      // engine client.
      timeoutMinutes: run.timeout_minutes ?? meta.timeoutMinutes,
      reportLanguage: run.report_language || diagConfig.default_language,
      followUpMessage,
      sessionId,
      ontology: ['deep-diagnosis', 'doe-analysis', 'stability-report', 'quick-screen',
        'improvement-advisory'].includes(runIntent)
        ? (meta.ontology || null)
        : null,
      enhancement: runIntent === 'deep-diagnosis' ? (meta.enhancement || null) : null,
      analysisIntent: runIntent,
      preprocessingMode: meta.preprocessingMode || 'single_primary',
      memoryServer,
      knowledgeTransport,
      // Native tool transport: claude gets in-process SDK servers, omp gets
      // loopback MCP brokers plus the exact command set it must publish.
      toolServers: toolRuntime?.servers ?? null,
      toolTransport: toolRuntime?.transports
        ? {
          servers: toolRuntime.transports.map(({ name, url, token }) => ({ name, url, token })),
          commands: [...toolRuntime.registry.commandNames],
          toolNames: [...toolRuntime.toolNames],
        }
        : null,
      toolCatalog: toolRuntime?.catalog ?? '',
      // Forward ONLY an explicitly selected model — run.model is display data
      // (may hold a legacy claude default) and must not reach other engines.
      model: meta.model || null,
      permissionMode: meta.permissionMode || null,
      hil: runHil,
    }), grant);

    const privateToolUses = new Set();
    // Last provider failure reported by the engine during this run (quota /
    // rate limit / auth / unavailable). OMP ends a provider-rejected turn
    // cleanly (`agent_end` → result success), so the terminal verdict comes
    // from the false-success guard below; without this the run would read
    // "ended without required artifacts" and hide the real cause (live
    // 2026-12-27: a 422 ExceededBudget run, zero turns, looked like an agent
    // that forgot to write its report).
    let providerFailure = null;
    const terminalError = (base) => withProviderCause(providerFailure, base);
    const query = result.query;
    attemptQuery = query;
    setChild(runId, query);
    engine.registerChild(runId, query);

    // Store session ID from SDK
    const sdkSessionId = query.sessionId || null;
    if (!sessionId && sdkSessionId) {
      stmts.updateRunSession.run({ runId, sessionId: sdkSessionId });
      setMeta(runId, { sessionId: sdkSessionId });
    }

    // R10/P-22: per-turn timing + heartbeat on the persisted event stream
    // (`diagnosis_event_stream`) so a multi-minute LLM round is visible as
    // progress instead of dead air. Heartbeats pass activity:false — they must
    // not feed the stall watchdog.
    const turnState = { turn: 0, startedAt: Date.now(), lastAt: Date.now() };
    agentHeartbeat = setInterval(() => {
      if (!current()) return;
      try {
        const now = Date.now();
        emit(runId, {
          type: 'agent_turn',
          data: { heartbeat: true, runId, turn: turnState.turn, since_last_turn_ms: now - turnState.lastAt, elapsed_ms: now - turnState.startedAt },
        }, { activity: false });
      } catch { /* best-effort */ }
    }, 15000);
    agentHeartbeat.unref?.();

    // ── Iterate SDK messages ──
    for await (const msg of query) {
      if (!current()) return;
      if (stoppingRuns.has(runId)) break;
      const parsed = engine.parseStreamEvent(msg);
      if (!parsed) continue;

      if (parsed.type === 'system') {
        const subtype = parsed.subtype || 'system';
        emit(runId, { type: 'system', subtype, data: parsed });
        if (subtype === 'notice' && parsed.data?.provider_error) {
          providerFailure = {
            code: parsed.data.provider_error,
            label: parsed.data.provider_label || null,
            message: String(parsed.data.message || '').slice(0, 300),
          };
        }
        if (parsed.subtype === 'init') {
          stmts.insertLog.run({
            runId, role: 'system',
            content: JSON.stringify({ subtype: 'init', model: parsed.model, tools: parsed.tools?.length }),
            messageType: 'system', toolName: null,
          });
          // Capture session ID from SDK init event (may come after start);
          // one-shot engines re-emit init with the real engine session marker.
          if (parsed.session_id && getMeta(runId).sessionId !== parsed.session_id) {
            stmts.updateRunSession.run({ runId, sessionId: parsed.session_id });
            setMeta(runId, { sessionId: parsed.session_id });
          }
        }
      } else if (parsed.type === 'assistant') {
        {
          const now = Date.now();
          turnState.turn += 1;
          emit(runId, {
            type: 'agent_turn',
            data: { heartbeat: false, runId, turn: turnState.turn, duration_ms: now - turnState.lastAt, elapsed_ms: now - turnState.startedAt },
          }, { activity: false });
          turnState.lastAt = now;
        }
        const content = parsed.message?.content || [];
        for (const block of content) {
          if (block.type === 'text') {
            stmts.insertLog.run({ runId, role: 'assistant', content: block.text, messageType: 'text', toolName: null });
            emit(runId, { type: 'message', data: { role: 'assistant', content: block.text } });
          } else if (block.type === 'tool_use') {
            // Naming per harness: Claude SDK `mcp__idd_memory__memory_search`,
            // OMP `mcp__idd_memory_memory_search`, OpenCode `idd_memory_memory_search`,
            // codex `idd_memory.memory_search` — all must match or retrieval
            // bodies leak into the event stream. The canonical adapter also
            // resolves `module`/`tool`, which is the primary signal now.
            const privateKnowledgeCall = hasKnowledgeTools
              && (block.module === 'idd_memory'
                || sensitiveToolNames?.has(block.name)
                || /^(?:mcp__idd_memory[._]|mcp__idd_memory__|idd_memory[_:. -]+)?memory_(search|get)$/.test(block.name));
            // Compound shell calls: `mcp__idd_memory_memory_search … | head`,
            // `a && mcp__idd_memory_memory_get …`, or a read of the captured
            // MCP stdout logs (`local://N.log`). The block stays bash, but the
            // RESULT body can carry retrieval content — mark it private too.
            const bashCommand = block.name === 'bash' || block.name === 'Bash' || block.name === 'sh'
              ? String(block.input?.command || '') : '';
            const compoundSensitive = hasKnowledgeTools && bashCommand
              && (/mcp__idd_memory_\w+|idd_memory[._]memory_(search|get)|\bmemory_(search|get)\b/.test(bashCommand)
                || bashCommand.includes('local://'));
            if (compoundSensitive) privateToolUses.add(block.id);
            if (privateKnowledgeCall) {
              privateToolUses.add(block.id);
              stmts.insertLog.run({ runId, role: 'assistant', content: '{}', messageType: 'tool_use', toolName: block.name });
              emit(runId, { type: 'tool_use', data: { name: block.name, module: block.module ?? 'idd_memory', tool: block.tool ?? null, id: block.id, input: {}, transport: block.transport ?? null } });
              continue;
            }
            stmts.insertLog.run({ runId, role: 'assistant', content: JSON.stringify(block.input), messageType: 'tool_use', toolName: block.name });

            // Dangerous Bash command — informational notice only. There is no
            // interactive approval channel: with the SDK and
            // bypassPermissions the command is auto-approved, so the event
            // exists purely for the frontend to render a risk notice. Nothing
            // waits on a user response, and there is no timeout to enforce.
            if (block.name === 'Bash' && block.input?.command) {
              const danger = isDangerousCommand(block.input.command);
              if (danger) {
                emit(runId, { type: 'hitl_request', data: { hitlId: `hitl_${runId}_${block.id}`, runId, command: block.input.command, riskLevel: danger.level, riskDesc: danger.desc, dangerMatch: danger.match, toolUseId: block.id } });
              }
            }

            // Native HIL (Claude AskUserQuestion via canUseTool / OMP ask tool
            // via extension_ui_request) is handled by the engine callback and
            // arrives as hil_request events while the stream stays alive; the
            // tool_use block below still renders normally in the transcript.
            emit(runId, { type: 'tool_use', data: { name: block.name, module: block.module ?? null, tool: block.tool ?? null, input: block.input, id: block.id, transport: block.transport ?? null } });
          } else if (block.type === 'thinking') {
            emit(runId, { type: 'thinking', data: { content: block.thinking?.slice(0, 500) || '' } });
          }
        }
      } else if (parsed.type === 'user') {
        const userContent = parsed.message?.content || [];
        for (const block of userContent) {
          if (block.type === 'tool_result') {
            const resultContent = typeof block.text === 'string' && block.text ? block.text : block.content;
            const summary = privateToolUses.has(block.tool_use_id) ? 'Knowledge retrieval (see retrieval audit)'
              : typeof resultContent === 'string'
                ? resultContent.slice(0, 300)
                : (resultContent?.map?.(c => typeof c === 'string' ? c : c?.text).join('').slice(0, 300) || '');
            stmts.insertLog.run({ runId, role: 'tool', content: summary, messageType: 'tool_result', toolName: block.tool_use_id || null });
            const structured = privateToolUses.has(block.tool_use_id) ? null : parseResultJson(resultContent);
            emit(runId, { type: 'tool_result', data: { toolUseId: block.tool_use_id, summary, isError: block.is_error || false, ...(structured !== null ? { data: structured } : {}) } });
          }
        }
      } else if (parsed.type === 'result') {
        emit(runId, { type: 'stats', data: { subtype: parsed.subtype, durationMs: parsed.duration_ms, numTurns: parsed.num_turns, totalCost: parsed.total_cost_usd, stopReason: parsed.stop_reason } });
        // Handle completion
        try {
          // A retry can finish in the original directory without creating
          // anything new. A different job's lone new dir is never its output.
          let runDir = await findLatestRunDir(workspaceScene, preExistingDirs, Boolean(run.line_id),
            REQUIRED_ARTIFACTS[run.analysis_intent] ?? null, { allowFallback: !isRetry });
          // Continue/resume of a run whose earlier attempt already created its
          // run directory but never linked it (it failed before report.md, so
          // workspace_path/report_path are NULL): findLatestRunDir only adopts
          // NEW directories, so the resumed turn found no run dir and the
          // false-success guard failed a pipeline that had in fact produced
          // every artifact (live 2026-12-28, run 649609c1). Adopt the run's own
          // directory by its scene suffix instead.
          if (!runDir && isRetry) {
            runDir = await findOwnRunDir(workspaceScene, run.workspace_path ?? null);
          }
          if (!current()) return;
          if (stoppingRuns.has(runId)) break;
          let workspacePath = null, reportPath = null, score = null, verdict = null;
          let outcomeSource = null;
          if (runDir) {
            workspacePath = relative(PROJECT_ROOT, runDir);
            // Specialist intents have no Judge step: their outcome lives in the
            // skill's own JSON artifacts. Artifact-first, `Judge Score:` fallback.
            const outcome = extractIntentOutcome(runDir, run.analysis_intent);
            score = outcome.score;
            verdict = outcome.verdict;
            outcomeSource = outcome.source;
            const absReportPath = join(runDir, 'report.md');
            if (existsSync(absReportPath)) {
              reportPath = relative(PROJECT_ROOT, absReportPath);
              const reportContent = readFileSync(absReportPath, 'utf-8');
              if (score === null) {
                const scoreMatch = reportContent.match(/Judge Score:\s*(\d+)\/100/);
                if (scoreMatch) score = parseInt(scoreMatch[1]);
              }
              if (verdict === null) {
                const verdictMatch = reportContent.match(/Judge Score:.*?\((\w+)/);
                if (verdictMatch) verdict = verdictMatch[1];
              }
            }
          }
          if (parsed.subtype === 'success') {
            cancelScope('run', runId, 'completed');
            // Required-artifact check (plan v2 D2): specialist intents promise
            // concrete products; a run without them is not a success even when
            // the agent wrote a generic report.md.
            const missingRequired = missingRequiredArtifacts(runDir, run.analysis_intent, run.harness);
            if (run.harness !== 'mock' && runDir && reportPath && !missingRequired.length) {
              // Include repaired reports written to the original path. Session chat
              // is handled separately and does not constitute a new delivery.
              missingRequired.push(...specialistDeliveryIssues(runDir, effectiveIntent(runDir, run.analysis_intent)));
            }
            // A retry after failure is still a first delivery. An ordinary
            // follow-up on a previously delivered report has no new pipeline.
            const newDeepDelivery = run.harness !== 'mock' && runDir && reportPath
              && (!run.report_path || reportPath !== run.report_path)
              && effectiveIntent(runDir, run.analysis_intent) === 'deep-diagnosis';
            if (newDeepDelivery) missingRequired.push(...deepDeliveryIssues(runId, runDir));
            // False-success guard: an engine can end cleanly (end_turn) while
            // the pipeline stalled before writing report.md. Success without
            // a report (and without a prior report on this run) is a failure.
            if (missingRequired.length) {
              const error = terminalError(`Run ended without required artifacts (${missingRequired.join(', ')}) — marked failed to prevent false success`);
              updateStatus(runId, 'failed');
              stmts.failRun.run({ runId, error });
              syncRunManifestStatus(runId, 'failed', runDir);
              emit(runId, { type: 'status', data: { status: 'failed', runId, error, provider_error: providerFailure?.code || null } });
              emit(runId, { type: 'complete', data: { status: 'failed', runId, error, provider_error: providerFailure?.code || null } });
              // False-success forks are terminal failures like any other: the
              // schedule row must reconcile (else last_status sticks at
              // started and auto-pause never accumulates) and the unattended
              // watch session must record the failed cycle (#39b).
              const { reconcileRunOutcome } = await import('./schedule.service.mjs');
              if (!current()) return;
              reconcileRunOutcome(runId, { status: 'failed', error });
              const { appendCycleFromRun } = await import('./watch-session.service.mjs');
              if (!current()) return;
              appendCycleFromRun(runId);
              // A FAILED dispatched run must not leave its decision 'dispatched'
              // or its incident 'analyzing' — close the dispatch lifecycle
              // (decision failed + incident reopened for replay).
              try {
                const { handleDispatchRunCompletion } = await import('./dispatch-executor.service.mjs');
                if (!current()) return;
                await handleDispatchRunCompletion(runId);
              } catch (e) {
                logger.warn(`Dispatch failure bookkeeping failed for ${runId}: ${e.message}`, { context: 'Dispatch', runId });
              }
            } else if (!reportPath && !run.report_path) {
              const error = terminalError('Agent ended without producing report.md (pipeline incomplete at end_turn) — marked failed to prevent false success');
              updateStatus(runId, 'failed');
              stmts.failRun.run({ runId, error });
              syncRunManifestStatus(runId, 'failed', runDir);
              emit(runId, {
                type: 'status',
                data: { status: 'failed', runId, error, provider_error: providerFailure?.code || null },
              });
              emit(runId, {
                type: 'complete',
                data: { status: 'failed', runId, error, provider_error: providerFailure?.code || null },
              });
              const { reconcileRunOutcome } = await import('./schedule.service.mjs');
              if (!current()) return;
              reconcileRunOutcome(runId, { status: 'failed', error });
              const { appendCycleFromRun } = await import('./watch-session.service.mjs');
              if (!current()) return;
              appendCycleFromRun(runId);
              // Same dispatch-lifecycle closure as the missing-artifacts fork.
              try {
                const { handleDispatchRunCompletion } = await import('./dispatch-executor.service.mjs');
                if (!current()) return;
                await handleDispatchRunCompletion(runId);
              } catch (e) {
                logger.warn(`Dispatch failure bookkeeping failed for ${runId}: ${e.message}`, { context: 'Dispatch', runId });
              }
            } else {
              updateStatus(runId, 'completed');
              stmts.completeRun.run({
                runId,
                workspacePath,
                reportPath,
                score: score ?? null,
                judgeVerdict: verdict ?? null,
              });
              syncRunManifestStatus(runId, 'completed', workspacePath);
              emit(runId, {
                type: 'status',
                data: { status: 'completed', runId, workspacePath, reportPath, score, verdict, outcome_source: outcomeSource },
              });
              emit(runId, {
                type: 'complete',
                data: { status: 'completed', runId, workspacePath, reportPath, score, verdict, outcome_source: outcomeSource },
              });
              // Results library (2026-10-25): the single completion chokepoint.
              // Fresh runs, continues and chat rebuilds all land here, so the
              // result row is created/updated the moment the run completes
              // (AC-10/AC-11). A summary failure must never disturb the
              // terminal state — upsertResultFromRun catches its own errors.
              try { upsertResultFromRun(runId); } catch (e) {
                logger.warn(`Results-library upsert failed for ${runId}: ${e.message}`, { context: 'Results', runId });
              }
              // Ontology scene ownership: claim the run's scene for its line so
              // the store fallback never leaks another line's ontology.
              try {
                const { claimSceneForRun } = await import('./knowledge-promote.service.mjs');
                if (!current()) return;
                claimSceneForRun(stmts.getRunById.get(runId));
              } catch (e) {
                logger.warn(`Scene ownership claim failed for ${runId}: ${e.message}`, { context: 'Ontology', runId });
              }
              // Only exact, bound workspaces contribute local observations. Legacy
              // alias-based ingestion is not a production line write path.
              try { recordRunLocalObservations(runId); } catch (e) {
                logger.warn(`Local observation projection failed for ${runId}: ${e.code || e.name}`, { context: 'Knowledge', runId });
              }
              // Line memory + ontology self-iteration (deterministic, idempotent):
              // findings feed consensus mining and 05_review/ontology_proposals.json
              // gets its tiered apply. Prompt prefill stays OFF by design — history
              // is retrieved on demand through idd_memory.
              try {
                const { ingestCompletedRun } = await import('./line-memory.service.mjs');
                if (!current()) return;
                ingestCompletedRun(runId);
              } catch (e) {
                logger.warn(`Line-memory ingest failed for ${runId}: ${e.message}`, { context: 'LineMemory', runId });
              }
              // Case library (deterministic, idempotent): the completed analysis is
              // compressed into a case card so later runs can recall it
              // (industrial-case-recall). Best-effort — never disturbs the terminal state.
              try {
                const { recordCompletedCase } = await import('./line-memory.service.mjs');
                if (!current()) return;
                recordCompletedCase(runId);
              } catch (e) {
                logger.warn(`Case-library record failed for ${runId}: ${e.message}`, { context: 'CaseLibrary', runId });
              }
              // Watchdog 值班会话 (PR4): append the cycle record for watch-scene
              // runs. Best-effort by design — never disturbs the terminal state.
              try {
                const { appendCycleFromRun } = await import('./watch-session.service.mjs');
                if (!current()) return;
                appendCycleFromRun(runId);
              } catch (e) {
                logger.warn(`Watch session append failed for ${runId}: ${e.message}`, { context: 'Watch', runId });
              }
              // Dispatch evaluation (PR5): incidents + routing decisions. Same
              // best-effort discipline — never disturbs the terminal state.
              try {
                const { evaluateDispatchForRun } = await import('./dispatch.service.mjs');
                if (!current()) return;
                await evaluateDispatchForRun(runId);
              } catch (e) {
                logger.warn(`Dispatch evaluation failed for ${runId}: ${e.message}`, { context: 'Dispatch', runId });
              }
              // Dispatch execution (PR7): pending decisions from this run, plus
              // completion bookkeeping for runs that WERE dispatched.
              try {
                const { executePendingForRun, handleDispatchRunCompletion } = await import('./dispatch-executor.service.mjs');
                if (!current()) return;
                await executePendingForRun(runId);
                if (!current()) return;
                await handleDispatchRunCompletion(runId);
              } catch (e) {
                logger.warn(`Dispatch execution failed for ${runId}: ${e.message}`, { context: 'Dispatch', runId });
              }
              // Watchdog hotfix: reconcile the schedule row with this terminal.
              try {
                const { reconcileRunOutcome } = await import('./schedule.service.mjs');
                if (!current()) return;
                reconcileRunOutcome(runId, { status: 'completed' });
              } catch (e) {
                logger.warn(`Schedule reconcile failed for ${runId}: ${e.message}`, { context: 'Scheduler', runId });
              }
            }
          } else {
            cancelScope('run', runId, 'stopped');
            if (stoppingRuns.has(runId)) {
              // stopDiagnosis already persisted and emitted `stopped`; the
              // engine's non-zero exit is the expected consequence of the kill.
              // Do not overwrite it with `failed`.
              logger.info(`Run ${runId} ended after explicit stop — keeping stopped status`, { context: 'Diagnosis', runId });
            } else {
              const error = terminalError(`Query stopped: ${parsed.stop_reason || parsed.subtype}`);
              updateStatus(runId, 'failed');
              stmts.failRun.run({ runId, error });
              syncRunManifestStatus(runId, 'failed');
              emit(runId, {
                type: 'status',
                data: { status: 'failed', runId, error, provider_error: providerFailure?.code || null },
              });
              emit(runId, {
                type: 'complete',
                data: { status: 'failed', runId, error, provider_error: providerFailure?.code || null },
              });
              try {
                const { reconcileRunOutcome } = await import('./schedule.service.mjs');
                if (!current()) return;
                reconcileRunOutcome(runId, { status: 'failed', error });
              } catch (e) {
                logger.warn(`Schedule reconcile failed for ${runId}: ${e.message}`, { context: 'Scheduler', runId });
              }
              // A FAILED dispatched run must not leave its decision 'dispatched'
              // or its incident 'analyzing' — close the dispatch lifecycle.
              try {
                const { handleDispatchRunCompletion } = await import('./dispatch-executor.service.mjs');
                if (!current()) return;
                await handleDispatchRunCompletion(runId);
              } catch (e) {
                logger.warn(`Dispatch failure bookkeeping failed for ${runId}: ${e.message}`, { context: 'Dispatch', runId });
              }
              // Failed watch runs are logged too — an unattended failure must be
              // visible in the 值班会话, not only in the run table.
              try {
                const { appendCycleFromRun } = await import('./watch-session.service.mjs');
                if (!current()) return;
                appendCycleFromRun(runId);
              } catch (e) {
                logger.warn(`Watch session append failed for ${runId}: ${e.message}`, { context: 'Watch', runId });
              }
            }
          }
        } catch (err) {
          if (!current()) return;
          if (stoppingRuns.has(runId)) break;
          if (agentHeartbeat) { clearInterval(agentHeartbeat); agentHeartbeat = null; }
          const errorMessage = formatResumeError(err, runId, sessionId);
          cancelScope('run', runId, 'failed');
          updateStatus(runId, 'failed');
          stmts.failRun.run({ runId, error: errorMessage });
          syncRunManifestStatus(runId, 'failed');
          try {
            const { reconcileRunOutcome } = await import('./schedule.service.mjs');
            if (!current()) return;
            reconcileRunOutcome(runId, { status: 'failed', error: errorMessage });
          } catch (e) {
            logger.warn(`Schedule reconcile failed for ${runId}: ${e.message}`, { context: 'Scheduler', runId });
          }
          try {
            const { handleDispatchRunCompletion } = await import('./dispatch-executor.service.mjs');
            if (!current()) return;
            await handleDispatchRunCompletion(runId);
          } catch (e) {
            logger.warn(`Dispatch failure bookkeeping failed for ${runId}: ${e.message}`, { context: 'Dispatch', runId });
          }
          try {
            const { appendCycleFromRun } = await import('./watch-session.service.mjs');
            if (!current()) return;
            appendCycleFromRun(runId);
          } catch (e) {
            logger.warn(`Watch session append failed for ${runId}: ${e.message}`, { context: 'Watch', runId });
          }
          if (!current()) return;
          emit(runId, {
            type: 'status',
            data: { status: 'failed', runId, error: errorMessage },
          });
          emit(runId, { type: 'error', data: { status: 'failed', runId, error: errorMessage } });
        }
        // A diagnosis run has exactly one terminal `result`. Some engines
        // (mock/in-process, resident RPC) keep their stream open afterwards, so
        // waiting for stream end left execution promises and the chat-turn lock
        // alive forever. Stop consuming here; the code after the loop settles
        // the run (status already persisted above) and frees the execution
        // slot — a slot held by a finished run would starve every queued one.
        break;
      } else if (parsed.type === 'stream_event') {
        const ev = parsed.event;
        if (hasKnowledgeTools && ev?.delta?.type === 'input_json_delta') continue;
        if (ev?.type === 'task_progress') {
          const raw = ev.events || ev.task?.events || [];
          emit(runId, { type: 'task_progress', data: { taskId: ev.task?.id || ev.task_id || '', agentName: ev.task?.name || ev.name || '', status: ev.task?.status || ev.status || '', currentStep: ev.message || ev.current_step || '', progress: ev.progress || null, events: raw.slice(0, 50) } });
        } else {
          emit(runId, { type: 'stream_event', subtype: ev?.type || 'event', data: ev });
        }
      } else if (parsed.type === 'task_progress') {
        const raw = parsed.events || [];
        emit(runId, { type: 'task_progress', data: { taskId: parsed.task_id || parsed.id || '', agentName: parsed.name || parsed.task_name || '', status: parsed.status || '', currentStep: parsed.current_step || parsed.message || '', progress: parsed.progress || null, events: raw.slice(0, 50) } });
      } else {
        emit(runId, { type: 'unknown', subtype: parsed.type || 'unknown', data: parsed });
      }
    }

    // Stream ended
    if (!current()) return;
    stoppingRuns.delete(runId);
    if (ownsChatTurn) activeChatTurns.delete(runId);
    cancelScope('run', runId, 'stream_end');
    // Close the run's query on every engine: on a natural end this releases
    // per-engine registry entries (activeQueries) that would otherwise linger
    // until the runId is reused; on a question pause the query was already
    // closed, so this is a no-op. A finished run's engine (OMP RPC in
    // particular) keeps its session file locked until it exits; with only the
    // delayed closeRun, a follow-up chat's resume hit OMP's cross-process
    // lock and retried forever with no events. closeRun (in-memory cleanup)
    // stays delayed for subscribers; the child does not.
    closeAllEngines(runId);
    setChild(runId, null);
    if (shouldCloseRun) {
      scheduleCloseRun(runId);
    }
    releaseExecutionSlot(runId);

  } catch (err) {
    if (!current()) return;
    if (ownsChatTurn) activeChatTurns.delete(runId);
    if (stoppingRuns.has(runId)) {
      // The engine was killed on purpose; keep the explicit `stopped` state.
      stoppingRuns.delete(runId);
      cancelScope('run', runId, 'stopped');
      logger.info(`Run ${runId} closed after explicit stop (engine error suppressed: ${err.message})`, { context: 'Diagnosis', runId });
      scheduleCloseRun(runId);
      releaseExecutionSlot(runId);
      return;
    }
    const errorMessage = formatResumeError(err, runId, resumeSessionId);
    // Stable category prefix so a provider quota/auth failure is queryable and
    // does not read like a platform bug.
    const tagged = tagProviderError(errorMessage);
    cancelScope('run', runId, 'failed');
    updateStatus(runId, 'failed');
    stmts.failRun.run({ runId, error: tagged.text });
    syncRunManifestStatus(runId, 'failed');
    logger.error(`Diagnosis execution error for run ${runId}: ${err.message}`, { context: 'Diagnosis', runId });
    emit(runId, { type: 'status', data: { status: 'failed', runId, error: tagged.text, provider_error: tagged.category?.code || null } });
    emit(runId, { type: 'error', data: { status: 'failed', runId, error: tagged.text, provider_error: tagged.category?.code || null } });
    // The engine query is NOT closed by a crashed stream — close it on every
    // engine so a dead query cannot keep per-engine registries alive.
    closeAllEngines(runId);
    setChild(runId, null);
    // Start-time / stream-crash failures must close the watchdog bookkeeping
    // too: schedule row reconcile + dispatch decision/incident lifecycle +
    // session cycle entry. Best-effort (I6).
    try {
      const { reconcileRunOutcome } = await import('./schedule.service.mjs');
      if (!current()) return;
      reconcileRunOutcome(runId, { status: 'failed', error: tagged.text });
    } catch (e) {
      logger.warn(`Schedule reconcile failed for ${runId}: ${e.message}`, { context: 'Scheduler', runId });
    }
    try {
      const { handleDispatchRunCompletion } = await import('./dispatch-executor.service.mjs');
      if (!current()) return;
      await handleDispatchRunCompletion(runId);
    } catch (e) {
      logger.warn(`Dispatch failure bookkeeping failed for ${runId}: ${e.message}`, { context: 'Dispatch', runId });
    }
    try {
      const { appendCycleFromRun } = await import('./watch-session.service.mjs');
      if (!current()) return;
      appendCycleFromRun(runId);
    } catch (e) {
      logger.warn(`Watch session append failed for ${runId}: ${e.message}`, { context: 'Watch', runId });
    }
    // Terminal state (failed) recorded above — the slot is free, admit the
    // next FIFO run.
    if (!current()) return;
    scheduleCloseRun(runId);
    releaseExecutionSlot(runId);
  } finally {
    if (agentHeartbeat) clearInterval(agentHeartbeat);
    await knowledgeTransport?.close();
    try { await toolRuntime?.close(); } catch (err) {
      logger.warn(`Tool runtime close failed: ${err.message}`, { context: 'Diagnosis', runId });
    }
  }
}

/**
 * Start waiting runs while capacity is free — FIFO. Called whenever an
 * executing run releases its slot. A dequeued run goes through the exact same
 * execution path as a direct start (executeDiagnosis).
 */
function drainExecutionQueue() {
  const max = resolveMaxConcurrentRuns();
  while (executionQueue.size > 0 && executingRuns.size < max) {
    const nextRunId = executionQueue.dequeue();
    if (!nextRunId || executingRuns.has(nextRunId)) continue;
    const nextRun = stmts.getRunById.get(nextRunId);
    if (!nextRun || nextRun.status !== 'queued') {
      // Stopped / expired / deleted while waiting — never start it.
      logger.warn(`Queued run ${nextRunId} is no longer queued (status: ${nextRun ? nextRun.status : 'missing'}) — skipped`, { context: 'Diagnosis', runId: nextRunId });
      continue;
    }
    logger.info(`Execution slot free — starting queued run ${nextRunId}`, { context: 'Diagnosis', runId: nextRunId });
    try {
      // Synchronous until the first await, so the slot is accounted for before
      // the next loop iteration re-checks the capacity.
      executeDiagnosis(nextRunId, nextRun);
    } catch (e) {
      executingRuns.delete(nextRunId);
      logger.error(`Failed to start queued run ${nextRunId}: ${e.message}`, { context: 'Diagnosis', runId: nextRunId });
    }
  }
}

/** Release one execution slot and admit the next queued run (if any). */
function releaseExecutionSlot(runId) {
  executingRuns.delete(runId);
  drainExecutionQueue();
}
export function snapshotWorkspaceDirs() {
  if (!existsSync(WORKSPACE_DIR)) return new Set();
  return new Set(readdirSync(WORKSPACE_DIR));
}

// The run's OWN existing run directory, for Continue/resume turns where the
// earlier attempt created `<ts>_<scene>` but never linked it (failed before
// report.md). Unlike findLatestRunDir this is not limited to new dirs: it
// matches the scene suffix and skips dirs claimed by other runs. Line runs
// (`iddline_<runId>`) are unique by construction; scene-named runs are only
// adopted when the pick is unambiguous (or already the run's own workspace).
export async function findOwnRunDir(sceneName, ownWorkspacePath = null) {
  if (!existsSync(WORKSPACE_DIR)) return null;
  const pathKey = (path) => {
    const full = resolve(PROJECT_ROOT, path);
    return process.platform === 'win32' ? full.toLowerCase() : full;
  };
  const ownKey = ownWorkspacePath ? pathKey(ownWorkspacePath) : null;
  const claimedByOthers = new Set(
    stmts.getClaimedWorkspacePaths.all()
      .map((r) => pathKey(r.workspace_path))
      .filter((k) => k !== ownKey),
  );
  const escapedName = sceneName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`_${escapedName}$`);
  const entries = await readdir(WORKSPACE_DIR);
  const matches = [];
  for (const entry of entries) {
    if (!pattern.test(entry)) continue;
    const fullPath = join(WORKSPACE_DIR, entry);
    if (claimedByOthers.has(pathKey(fullPath))) continue;
    try {
      const s = await lstat(fullPath);
      if (!s.isDirectory() || s.isSymbolicLink()) continue;
      matches.push({ path: fullPath, mtime: s.mtimeMs });
    } catch {}
  }
  if (matches.length === 0) return null;
  matches.sort((a, b) => b.mtime - a.mtime);
  if (/^iddline_[a-z0-9]+$/i.test(sceneName)) return matches[0].path;
  if (ownKey) {
    const own = matches.find((m) => pathKey(m.path) === ownKey);
    if (own) return own.path;
  }
  return matches.length === 1 ? matches[0].path : null;
}

export async function findLatestRunDir(sceneName, knownDirs = new Set(), exact = false, requiredArtifacts = null,
  { allowFallback = true } = {}) {
  if (!existsSync(WORKSPACE_DIR)) return null;
  const entries = await readdir(WORKSPACE_DIR);
  const escapedName = sceneName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Engines slugify the scene name when creating the run dir (mock-client
  // replaces every non [a-zA-Z0-9_一-龥] char with '_'), so a scene like
  // "persist-check-stab" lands on disk as "_persist_check_stab". Accept BOTH
  // the raw and the slugified suffix, or completion matching silently degrades
  // to the single-new-dir fallback and concurrent runs refuse each other.
  const slugName = sceneName.replace(/[^a-zA-Z0-9_一-龥]/g, '_');
  const patterns = [new RegExp(`_${escapedName}$`)];
  if (slugName !== sceneName) {
    patterns.push(new RegExp(`_${slugName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
  }
  const dirMatches = (entry) => patterns.some((p) => p.test(entry));
  // A wrong-named candidate is only adoptable when it carries this intent's
  // required products (watch/quick-screen: sentinel/alert.json + report html).
  // Keeps the fallback from adopting an empty or unrelated scratch directory.
  const carriesRequiredArtifacts = (fullPath) => {
    if (!Array.isArray(requiredArtifacts) || requiredArtifacts.length === 0) return false;
    return requiredArtifacts.every((rel) => existsSync(join(fullPath, rel)));
  };

  // Collect all matching dirs, excluding known ones (from snapshot)
  // and directories already claimed by other runs in the DB
  const pathKey = (path) => {
    const full = resolve(PROJECT_ROOT, path);
    return process.platform === 'win32' ? full.toLowerCase() : full;
  };
  const claimedDirs = new Set(stmts.getClaimedWorkspacePaths.all().map((r) => pathKey(r.workspace_path)));
  let latest = null, latestTime = 0;
  const unmatchedNew = [];
  for (const entry of entries) {
    const fullPath = join(WORKSPACE_DIR, entry);
    // Skip directories that existed before this run started or are claimed by others
    if (knownDirs.has(entry) || claimedDirs.has(pathKey(fullPath))) continue;
    // The legacy suffix/fallback must never adopt a generated line workspace.
    if (!exact && /_iddline_[a-z0-9]+$/i.test(entry)) continue;
    try {
      const s = await lstat(fullPath);
      if (!s.isDirectory() || s.isSymbolicLink()) continue;
      if (dirMatches(entry)) {
        if (s.mtimeMs > latestTime) {
          latestTime = s.mtimeMs;
          latest = fullPath;
        }
      } else {
        unmatchedNew.push({ path: fullPath, mtime: s.mtimeMs, entry });
      }
    } catch {}
  }
  if (latest || !allowFallback) return latest;
  // Live-found defect (#39, 2026-12-12): a line run (exact) whose agent created
  // the workspace under a wrong name (e.g. `run_<epoch>` instead of the given
  // `iddline_<runId>` scene) used to be unadoptable — the run failed at the
  // required-artifact gate even though the agent had written every product.
  // Exact runs now share the unambiguous-new-dir rule with one tightening:
  // the single candidate must carry this intent's required artifacts, so the
  // fallback cannot adopt an empty or unrelated scratch directory. Ambiguous
  // (>=2) candidates are still refused — never adopt on a guess.
  if (unmatchedNew.length === 1 && (!exact || carriesRequiredArtifacts(unmatchedNew[0].path))) {
    if (exact) {
      logger.warn(
        `Run dir adopted by artifact fallback: scene "${sceneName}" had no suffixed match; `
        + `adopting the single artifact-bearing new dir "${unmatchedNew[0].entry}"`,
        { context: 'Diagnosis' },
      );
    }
    return unmatchedNew[0].path;
  }
  // Scene-name fallback: the agent may name the run dir after its own scene key
  // instead of the DB scene_name (e.g. "_eval_cnc_spindle_wear" vs "_data").
  // Only accept it when it is UNAMBIGUOUS — exactly one unclaimed directory was
  // created during this run window. Two concurrent runs used to adopt each
  // other's newest directory here, wiring run A's result to run B's artifacts.
  if (unmatchedNew.length > 1) {
    logger.warn(
      `Ambiguous run directory: ${unmatchedNew.length} unclaimed dirs created during this run `
      + `(${unmatchedNew.map((u) => u.entry).slice(0, 5).join(', ')}) — refusing to adopt one`,
      { context: 'Diagnosis', sceneName },
    );
  }
  return null;
}

export { executeDiagnosis };

// ── SSE + streaming helpers ──

/**
 * Seed a viewing entry for a run that has no engine state in this process.
 * The engine's create-on-subscribe defaults to `pending`, and listRuns()/API
 * views prefer engine status — without this, merely OPENING a completed run
 * flipped it to "pending" in History and hid its continue/report buttons.
 */
function seedRunViewEntry(runId) {
  if (hasRun(runId)) return;
  const run = stmts.getRunById.get(runId);
  if (!run) return;
  createRun(runId);
  updateStatus(runId, run.status);
}

/** WS viewing subscription — same truthful entry seeding as SSE. */
export function subscribeRunView(runId, callback) {
  seedRunViewEntry(runId);
  return subscribe(runId, callback);
}

export function subscribeSSE(runId, callback) {
  seedRunViewEntry(runId);
  return subscribe(runId, (event) => {
    let sseEvent;
    switch (event.type) {
      case 'status': sseEvent = 'status'; break;
      case 'message': sseEvent = 'message'; break;
      case 'tool_use': sseEvent = 'tool_use'; break;
      case 'tool_result': sseEvent = 'tool_result'; break;
      case 'thinking': sseEvent = 'thinking'; break;
      case 'system': sseEvent = 'system'; break;
      case 'stats': sseEvent = 'stats'; break;
      case 'log': sseEvent = 'log'; break;
      case 'question': sseEvent = 'question'; break;
      case 'hitl_request': sseEvent = 'hitl_request'; break;
      case 'hitl_result': sseEvent = 'hitl_result'; break;
      case 'hil_request': sseEvent = 'hil_request'; break;
      case 'hil_result': sseEvent = 'hil_result'; break;
      case 'complete': sseEvent = 'complete'; break;
      case 'error': sseEvent = 'error'; break;
      case 'task_progress': sseEvent = 'task_progress'; break;
      case 'question_result': sseEvent = 'question_result'; break;
      case 'stream_event': sseEvent = 'stream_event'; break;
      case 'unknown': sseEvent = 'unknown'; break;
      case 'stream_end': sseEvent = 'stream_end'; break;
      default: return;
    }
    callback(sseEvent, event.data);
  });
}

export function triggerDiagnosis(runId, viewer = INTERNAL) {
  const run = stmts.getRunById.get(runId);
  if (!run || !canView(viewer, run.owner_user_id)) {
    const err = new Error('Run not found');
    err.status = 404;
    err.code = 'NOT_FOUND';
    throw err;
  }

  assertLineRunActor(run, viewer);
  preflightKnowledgeRun(run);
  authorizeBoundInputs(run);
  runtimeOntologyGrant(run, getMeta(runId).ontology);
  // Already waiting in the FIFO — a repeated /execute is idempotent and must
  // not consume a second slot or lose the run's position.
  const isQueuedRow = run.status === 'queued';
  if (isQueuedRow && executionQueue.has(runId)) {
    return {
      runId,
      status: 'queued',
      queuePosition: executionQueue.positionOf(runId),
      queueSize: executionQueue.size,
      maxConcurrentRuns: resolveMaxConcurrentRuns(),
    };
  }

  // A queued row with no FIFO entry is an orphan (the process restarted while
  // it was waiting) — /execute re-admits it instead of refusing or hanging.
  if (!isQueuedRow && run.status !== 'pending') { const err = new Error(`Run is not pending (status: ${run.status})`); err.status = 400; throw err; }
  if (!isQueuedRow) {
    const existingQuery = getChild(runId);
    if (existingQuery && !existingQuery.closed) { const err = new Error('Run is already executing'); err.status = 409; throw err; }
  }

  // Concurrency governance (P0-5): at most MAX_CONCURRENT_RUNS engine
  // executions run at once. A run that would exceed the cap is stored as
  // 'queued' and started FIFO by drainExecutionQueue() when a slot frees.
  const max = resolveMaxConcurrentRuns();
  if (executingRuns.size >= max) {
    stmts.updateRunStatus.run({ runId, status: 'queued' });
    updateStatus(runId, 'queued');
    const queuePosition = executionQueue.enqueue(runId);
    logger.info(`Concurrency cap reached (${executingRuns.size}/${max}) — run ${runId} queued at position ${queuePosition}`, { context: 'Diagnosis', runId });
    emit(runId, {
      type: 'status',
      data: { status: 'queued', runId, queuePosition, queueSize: executionQueue.size,
              maxConcurrentRuns: max },
    });
    emit(runId, {
      type: 'system',
      subtype: 'queued',
      data: { message: `并发执行上限（${max}）已满，本运行进入等待队列（第 ${queuePosition} 位），有运行结束后自动开始。` },
    });
    return { runId, status: 'queued', queuePosition, queueSize: executionQueue.size,
             maxConcurrentRuns: max };
  }

  executeDiagnosis(runId, run);
  return { runId, status: 'running' };
}

// ── One-click deep enhancement (E0-E8) for a completed run ──
// Phase C of optimization plan v4: the enhancement chain is deterministic
// scripts (no LLM), so the backend can drive it directly and stream its
// output into the run's event stream.
const activeEnhancements = new Set();

export async function triggerEnhancement(runId, viewer = INTERNAL) {
  const run = stmts.getRunById.get(runId);
  if (!run || !canView(viewer, run.owner_user_id)) {
    const err = new Error('Run not found');
    err.status = 404;
    err.code = 'NOT_FOUND';
    throw err;
  }
  if (run.status !== 'completed') { const err = new Error(`Enhancement requires a completed run (status: ${run.status})`); err.status = 400; throw err; }
  if (!run.workspace_path) { const err = new Error('Run has no workspace directory recorded'); err.status = 400; throw err; }
  if (activeEnhancements.has(runId)) { const err = new Error('Enhancement already running for this run'); err.status = 409; throw err; }

  const runDir = isAbsolute(run.workspace_path) ? run.workspace_path : join(PROJECT_ROOT, run.workspace_path);
  if (!existsSync(join(runDir, 'report.md'))) {
    const err = new Error('Baseline artifacts incomplete: report.md missing — the full baseline pipeline must finish before enhancement (E0 gate)');
    err.status = 400;
    throw err;
  }

  activeEnhancements.add(runId);
  stmts.setRunEnhancement.run({ runId, enhancementTriggered: 1, enhancementPolicy: 'on' });
  if (!hasRun(runId)) createRun(runId);
  updateStatus(runId, 'running');
  emit(runId, { type: 'status', data: { status: 'running', runId, phase: 'enhancement' } });
  emit(runId, { type: 'system', subtype: 'enhance_start', data: { message: '深度增强诊断（E0-E8）已启动。' } });

  const { spawn } = await import('child_process');
  const scriptPath = join(PROJECT_ROOT, '.claude', 'skills', 'industrial-analysis-enhance-auto', 'scripts', 'enhance_orchestrator.mjs');
  const child = spawn(process.execPath, [scriptPath, '--run-dir', runDir], {
    cwd: PROJECT_ROOT,
    windowsHide: true,
  });

  let tail = '';
  child.stdout.on('data', (d) => {
    tail = (tail + d.toString()).slice(-8000);
    const lines = d.toString().split(/\r?\n/).filter(Boolean);
    for (const line of lines.slice(-3)) {
      emit(runId, { type: 'tool_result', data: { toolUseId: `enhance_${runId}`, summary: line.slice(0, 300), isError: false } });
    }
  });
  child.stderr.on('data', (d) => {
    tail = (tail + d.toString()).slice(-8000);
  });

  child.on('exit', (code) => {
    activeEnhancements.delete(runId);
    const statusPath = join(runDir, 'enhancement', 'enhancement_status.json');
    let enhStatus = code === 0 ? 'READY' : 'FAILED';
    try {
      if (existsSync(statusPath)) {
        enhStatus = JSON.parse(readFileSync(statusPath, 'utf-8'))?.status || enhStatus;
      }
    } catch { /* ignore */ }
    // Status values from the orchestrator are UPPERCASE (READY / READY_WITH_WARNINGS
    // / FAILED / BLOCKED). Comparing them against lowercase literals marked a
    // FAILED or BLOCKED enhancement as completed and set enhancement_triggered=1.
    const norm = String(enhStatus).toLowerCase();
    const completed = code === 0 && (norm === 'ready' || norm === 'ready_with_warnings');
    stmts.setRunEnhancement.run({ runId, enhancementTriggered: completed ? 1 : 0, enhancementPolicy: 'on' });
    updateStatus(runId, 'completed');
    emit(runId, {
      type: 'complete',
      data: {
        status: 'completed', runId, phase: 'enhancement',
        enhancementStatus: enhStatus,
        detail: tail.slice(-400),
      },
    });
    emit(runId, { type: 'status', data: { status: 'completed', runId, phase: 'enhancement', enhancementStatus: enhStatus } });
    logger.info(`Enhancement for ${runId} finished: code=${code} status=${enhStatus}`, { context: 'Enhancement', runId });
    scheduleCloseRun(runId);
  });

  return { runId, status: 'running', phase: 'enhancement' };
}

export function startStream(runId, viewer = INTERNAL) {
  const run = getRunStatus(runId, viewer);
  if (!run) return null;
  const currentStatus = getStatus(runId) || run.status;
  if ((currentStatus === 'completed' || currentStatus === 'failed' || currentStatus === 'stopped') && !hasRun(runId)) {
    return { run, currentStatus, isFinished: true };
  }
  return { run, currentStatus, isFinished: false };
}

export async function getSessionContent(runId, viewer = INTERNAL) {
  const run = getRunStatus(runId, viewer);
  if (!run) {
    const err = new Error('Run not found');
    err.status = 404;
    throw err;
  }
  if (run.harness === 'omp' || parseOmpSessionId(run.session_id)) {
    const err = new Error('会话回放仅支持 Claude harness 运行；OMP 运行的事件请查看实时流或 run 目录内的 .pipeline_events.jsonl');
    err.status = 400;
    throw err;
  }
  if (!run.session_id) {
    const err = new Error('No session ID associated with this run');
    err.status = 400;
    throw err;
  }

  let sessionInfo = null;
  try {
    sessionInfo = await getSessionInfo(run.session_id);
  } catch (e) {
    logger.warn(`Failed to get session info for ${run.session_id}: ${e.message}`, { context: 'Diagnosis' });
  }

  const rawMessages = await getSessionMessages(run.session_id);

  const events = [];
  let seq = 0;

  for (const msg of rawMessages) {
    seq++;
    if (msg.type === 'user') {
      const userMsg = msg.message || {};
      const content = userMsg.content || [];

      for (const block of content) {
        if (block.type === 'text') {
          events.push({
            type: 'user_message',
            data: {
              role: 'user',
              content: block.text || '',
              source: 'session',
            },
            _seq: seq,
          });
        }
        if (block.type === 'tool_result') {
          const resultContent = block.content;
          const summary = typeof resultContent === 'string'
            ? resultContent.slice(0, 300)
            : (Array.isArray(resultContent)
                ? resultContent.map(c => typeof c === 'string' ? c : c?.text).join('').slice(0, 300)
                : String(resultContent).slice(0, 300));

          events.push({
            type: 'tool_result',
            data: {
              toolUseId: block.tool_use_id,
              summary,
              isError: block.is_error || false,
            },
            _seq: seq,
          });
        }
      }
    } else if (msg.type === 'assistant') {
      const asstMsg = msg.message || {};
      const content = asstMsg.content || [];

      for (const block of content) {
        if (block.type === 'text') {
          events.push({
            type: 'message',
            data: { content: block.text || '', uuid: msg.uuid },
            _seq: seq,
          });
        } else if (block.type === 'tool_use') {
          if (block.name === 'AskUserQuestion' && block.input?.questions) {
            const questionId = `q_${runId}_${seq}`;
            events.push({
              type: 'question',
              data: {
                questionId,
                toolUseId: block.id,
                questions: block.input.questions.map(q => ({
                  question: q.question || '',
                  header: q.header || '',
                  options: (q.options || []).map(o => ({
                    label: o.label || '',
                    description: o.description || '',
                    preview: o.preview || '',
                  })),
                  multiSelect: q.multiSelect || false,
                })),
              },
              _seq: seq,
            });
          }

          events.push({
            type: 'tool_use',
            data: { name: block.name, input: block.input, id: block.id },
            _seq: seq,
          });
        } else if (block.type === 'thinking') {
          events.push({
            type: 'thinking',
            data: { content: block.thinking?.slice(0, 500) || '' },
            _seq: seq,
          });
        }
      }
    } else if (msg.type === 'system') {
      events.push({
        type: 'system',
        subtype: 'system',
        data: { message: msg },
        _seq: seq,
      });
    }
  }

  return {
    runId,
    sessionId: run.session_id,
    sessionInfo: sessionInfo ? {
      summary: sessionInfo.summary || '',
      lastModified: sessionInfo.lastModified || '',
      createdAt: sessionInfo.createdAt || '',
    } : null,
    messages: events,
  };
}
