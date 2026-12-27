// Line-API tools — the management surface of the registry: list / create /
// update / delete, test pulls, formal pulls, the call log and the data cache
// (usage + sweep). Line membership is the only authorization: `read` to look,
// `run` to pull, `manage` to change.
import { db } from '../db/database.mjs';
import logger from '../utils/logger.mjs';
import { requireLineAction } from './production-line.service.mjs';
import * as registry from './line-api-registry.mjs';
import { validateToolSpec, contractToSpec, contractFingerprint } from './line-api/contract.mjs';
import { draftTool, preflight as preflightCall, issueOf } from './line-api/console.mjs';
import { lineApiFail, failureEnvelope } from './line-api/errors.mjs';
import { lineApiSettings } from './line-api/settings.mjs';
import { pullContract, pullDataSource, listDataSources } from './data-source.service.mjs';
import { cacheUsage, sweepLineApiCache, normalizeRel } from './line-api/landing.mjs';

const OBJECT_KEYS = ['request', 'response', 'dataset'];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function deepMerge(base, patch) {
  const out = { ...base };
  for (const [key, value] of Object.entries(patch || {})) {
    out[key] = isPlainObject(value) && isPlainObject(out[key]) ? deepMerge(out[key], value) : value;
  }
  return out;
}

function toolOf(lineId, toolId) {
  const tool = registry.findTool(String(toolId || ''));
  if (!tool || tool.line_id !== lineId) throw lineApiFail('LINEAPI_TOOL_UNKNOWN', `工具不存在或不属于该产线: ${toolId}`);
  return tool;
}

/** Enabled schedules / watch policies that still point at the tool. */
function references(toolId) {
  let schedules = [];
  let policies = [];
  try {
    schedules = db.prepare('SELECT schedule_id, kind, cadence_seconds FROM data_schedules WHERE source_id = ? AND enabled = 1').all(toolId);
  } catch { /* table not migrated in this process */ }
  try {
    policies = db.prepare('SELECT line_id, cadence_minutes FROM watch_policies WHERE source_id = ? AND enabled = 1').all(toolId);
  } catch { /* same */ }
  return { schedules, policies };
}

/** A watch cadence longer than the tool's default window would leave unanalyzed gaps. */
function assertCadenceCompatible(tool, contract) {
  const hours = contract.timeRange?.defaultHours;
  if (!hours) return;
  const { schedules, policies } = references(tool.tool_id);
  const tooLong = schedules.find((row) => row.kind === 'watch' && row.cadence_seconds > hours * 3600)
    || policies.find((row) => row.cadence_minutes * 60 > hours * 3600);
  if (tooLong) {
    throw lineApiFail('LINEAPI_TOOL_IN_USE',
      `default_hours（${hours}）小于引用该工具的值守周期（${tooLong.cadence_seconds ? `${tooLong.cadence_seconds} 秒` : `${tooLong.cadence_minutes} 分钟`}），请先改短值守周期`, {
        schedule_id: tooLong.schedule_id ?? null, line_id: tooLong.line_id ?? null,
      });
  }
}

export function lineTools(actor, lineId) {
  requireLineAction(actor, lineId, 'read');
  return registry.allTools().filter((tool) => tool.line_id === lineId).map((tool) => registry.toolListView(tool));
}

export function getLineTool(actor, lineId, toolId) {
  requireLineAction(actor, lineId, 'read');
  return registry.toolListView(toolOf(lineId, toolId), { withContract: true });
}

export function createLineTool(actor, lineId, body = {}) {
  requireLineAction(actor, lineId, 'manage');
  const settings = lineApiSettings();
  const toolId = typeof body.tool_id === 'string' ? body.tool_id.trim().toLowerCase() : '';
  const { tool, contract } = validateToolSpec({ ...body, tool_id: toolId }, { ...settings, agentParamDescriptions: true });
  if (registry.sourceEntries().some(([id]) => id === tool.tool_id)) {
    throw lineApiFail('LINEAPI_TOOL_FILE_MANAGED', `工具 id "${tool.tool_id}" 已被配置文件里的数据源占用`);
  }
  if (registry.dbTool(tool.tool_id)) throw lineApiFail('LINEAPI_CONTRACT_INVALID', `工具 id 已存在: ${tool.tool_id}`, { path: 'tool_id' });
  const created = registry.insertTool({ tool, lineId, contract, fingerprint: contractFingerprint(contract), createdBy: actor.id });
  logger.info(`Line API tool created: ${tool.tool_id} (line=${lineId}, by=${actor.id})`, { context: 'LineApi' });
  return registry.toolListView(created, { withContract: true });
}

/** PATCH = partial edit on top of the stored definition (objects merge, `params` is replaced). */
export function updateLineTool(actor, lineId, toolId, patch = {}) {
  requireLineAction(actor, lineId, 'manage');
  const current = toolOf(lineId, toolId);
  if (current.managed === 'file') {
    throw lineApiFail('LINEAPI_TOOL_FILE_MANAGED', '文件管理的工具只能在配置文件里修改');
  }
  const base = contractToSpec(current.contract);
  const input = {
    ...base,
    tool_id: current.tool_id,
    name: current.name,
    description: current.description,
    enabled: current.enabled,
  };
  for (const [key, value] of Object.entries(patch || {})) {
    if (['line_id', 'tool_id', 'managed', 'created_at', 'updated_at', 'fingerprint'].includes(key)) continue;
    input[key] = OBJECT_KEYS.includes(key) && isPlainObject(value) ? deepMerge(base[key] || {}, value) : value;
  }
  const { tool, contract } = validateToolSpec(input, { ...lineApiSettings(), agentParamDescriptions: true });
  assertCadenceCompatible(current, contract);
  const fingerprint = contractFingerprint(contract);
  const updated = registry.updateToolRow(current.tool_id, { tool, contract, fingerprint });
  // A changed contract changes what a window means: the old watermark is no longer trustworthy.
  if (fingerprint !== current.fingerprint) registry.resetWatermarks(current.tool_id);
  logger.info(`Line API tool updated: ${current.tool_id} (line=${lineId}, by=${actor.id})`, { context: 'LineApi' });
  return registry.toolListView(updated, { withContract: true });
}

export function deleteLineTool(actor, lineId, toolId) {
  requireLineAction(actor, lineId, 'manage');
  const current = toolOf(lineId, toolId);
  if (current.managed === 'file') throw lineApiFail('LINEAPI_TOOL_FILE_MANAGED', '文件管理的工具只能在配置文件里删除');
  const { schedules, policies } = references(current.tool_id);
  if (schedules.length || policies.length) {
    throw lineApiFail('LINEAPI_TOOL_IN_USE', '工具仍被启用中的调度或值守策略引用，请先停用或改指其他工具', {
      schedules: schedules.map((row) => row.schedule_id), policies: policies.map((row) => row.line_id),
    });
  }
  registry.removeTool(current.tool_id);
  logger.info(`Line API tool deleted: ${current.tool_id} (line=${lineId}, by=${actor.id})`, { context: 'LineApi' });
  return { deleted: true, tool_id: current.tool_id };
}

/** A real request that lands nothing: envelope summary + preview, or a failure envelope. */
export async function testLineTool(actor, lineId, toolId, { params, range } = {}) {
  requireLineAction(actor, lineId, 'manage');
  toolOf(lineId, toolId);
  try {
    return await pullDataSource({ user: actor, sourceId: toolId, params, range, purpose: 'test', land: false });
  } catch (err) {
    return withDebug(failureEnvelope(err), err);
  }
}

// ── console test bench (the editor's Postman-like panel) ───────────────────
//
// The bench works on the definition the editor is SHOWING, saved or not, so a
// person can iterate on a tool before it exists. Both endpoints go through the
// same engine path as a pull of a registered tool: a passing test is a passing
// pull, and nothing about a draft is ever stored.

const EMPTY_PREFLIGHT = Object.freeze({
  ok: false, issues: [], request: null, request_placeholder: false, params: [], window: null, auth_env: [], policy: null, curl: null,
});

/** The failure envelope plus what the call observed when it was a test call. */
const withDebug = (envelope, err) => (err?.debug ? { ...envelope, debug: err.debug } : envelope);

/** An unsaved definition → the tool object the engine runs; identity fields may still be blank. */
function draftOf(lineId, spec) {
  return draftTool(spec, lineId, lineApiSettings());
}

/**
 * Everything about a call except the call itself — the editor's live "what
 * will be sent" view: resolved request (credentials masked), where each
 * parameter value came from, credential environment state, the outbound
 * policy verdict and a reproducible cURL. Contract and parameter problems
 * come back as `issues` with `ok: false`, never as a thrown error — the
 * person is still typing.
 */
export async function preflightLineToolDraft(actor, lineId, { spec, params, range } = {}) {
  requireLineAction(actor, lineId, 'manage');
  let tool;
  try {
    tool = draftOf(lineId, spec);
  } catch (err) {
    return { draft: true, tool_id: typeof spec?.tool_id === 'string' ? spec.tool_id.toLowerCase() : null, ...EMPTY_PREFLIGHT, issues: [issueOf(err)] };
  }
  const result = await preflightCall({ tool, params, range, allowHosts: lineApiSettings().allowHosts });
  return { draft: true, tool_id: tool.tool_id, ...result };
}

/** The same view for a saved tool (the list page's quick test). */
export async function preflightLineTool(actor, lineId, toolId, { params, range } = {}) {
  requireLineAction(actor, lineId, 'manage');
  const tool = toolOf(lineId, toolId);
  const result = await preflightCall({ tool, params, range, allowHosts: lineApiSettings().allowHosts });
  return { draft: false, tool_id: tool.tool_id, ...result };
}

/**
 * A real request for an UNSAVED definition: lands nothing, is audited as
 * `purpose=test` under the draft's tool id (or `draft`), and reports what it
 * observed in `debug`.
 */
export async function testLineToolDraft(actor, lineId, { spec, params, range } = {}) {
  requireLineAction(actor, lineId, 'manage');
  let tool;
  try {
    tool = draftOf(lineId, spec);
  } catch (err) {
    return failureEnvelope(err);
  }
  try {
    return await pullContract({ user: actor, tool, params, range, purpose: 'test', land: false });
  } catch (err) {
    return withDebug(failureEnvelope(err), err);
  }
}

export async function pullLineTool(actor, lineId, toolId, { params, range, filename } = {}) {
  requireLineAction(actor, lineId, 'run');
  toolOf(lineId, toolId);
  return pullDataSource({ user: actor, sourceId: toolId, params, range, filename, purpose: 'api' });
}

export function lineToolCalls(actor, lineId, toolId, limit) {
  requireLineAction(actor, lineId, 'read');
  toolOf(lineId, toolId);
  return registry.listCalls(toolId, limit);
}

// ── data cache ──────────────────────────────────────────────────────────────

function lineSourceIds(actor, lineId) {
  return new Set(listDataSources({ user: actor }).filter((entry) => entry.default_line_id === lineId).map((entry) => entry.source_id));
}

/** Inputs of runs that are still alive — their files are never swept. */
export function liveRunPaths() {
  try {
    return db.prepare(`SELECT data_path FROM diagnostic_runs
      WHERE status IN ('pending','running','awaiting_input') AND data_path IS NOT NULL`).all()
      .map((row) => normalizeRel(String(row.data_path).startsWith('[') ? '' : row.data_path))
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function cachePolicy() {
  const settings = lineApiSettings();
  return {
    enabled: settings.enabled,
    window_retention_days: settings.windowRetentionDays,
    raw_retention: settings.rawRetention,
    audit_retention_days: settings.auditRetentionDays,
    sweep_interval_hours: settings.sweepIntervalHours,
  };
}

export function lineCacheSummary(actor, lineId, { now = Date.now() } = {}) {
  requireLineAction(actor, lineId, 'read');
  const policy = cachePolicy();
  return {
    policy,
    ...cacheUsage({
      sourceIds: lineSourceIds(actor, lineId),
      retentionDays: policy.window_retention_days,
      livePaths: liveRunPaths(),
      now,
    }),
  };
}

/** `window_retention_days: 0` disables the automatic cleanup; a manual sweep states its own age. */
const automaticRetentionDays = (policy) => (policy.window_retention_days > 0 ? policy.window_retention_days : null);

/** `before_days` overrides the retention for this run (0 = clear everything). */
export function sweepLineCache(actor, lineId, { before_days: beforeDays = null, dry_run: dryRun = false, now = Date.now() } = {}) {
  requireLineAction(actor, lineId, 'manage');
  const policy = cachePolicy();
  const days = beforeDays === null || beforeDays === undefined ? automaticRetentionDays(policy) : Number(beforeDays);
  if (days !== null && (!Number.isFinite(days) || days < 0 || days > 3650)) {
    throw lineApiFail('LINEAPI_CONTRACT_INVALID', 'before_days 须为 0–3650 的数字', { path: 'before_days' });
  }
  return sweepLineApiCache({
    sourceIds: lineSourceIds(actor, lineId),
    retentionDays: days,
    rawRetention: policy.raw_retention,
    livePaths: liveRunPaths(),
    now,
    dryRun: dryRun === true,
  });
}

/**
 * Startup + periodic sweep of every known source's cache and of expired audit
 * rows. Stale data is a cache: the next pull simply fetches it again.
 */
export function sweepAllLineApiCaches({ now = Date.now(), dryRun = false } = {}) {
  const policy = cachePolicy();
  if (!policy.enabled) return null;
  const result = sweepLineApiCache({
    sourceIds: new Set(listDataSources().map((entry) => entry.source_id)),
    retentionDays: automaticRetentionDays(policy),
    rawRetention: policy.raw_retention,
    livePaths: liveRunPaths(),
    now,
    dryRun,
  });
  const expiredCalls = dryRun ? 0 : registry.auditCleanup(policy.audit_retention_days, new Date(now));
  return { ...result, expired_calls: expiredCalls };
}

let sweepTimer = null;
export function startLineApiCacheSweeper() {
  const policy = cachePolicy();
  if (!policy.enabled || sweepTimer) return sweepTimer;
  try {
    const startup = sweepAllLineApiCaches();
    if (startup && (startup.removed_files || startup.raw_removed || startup.expired_calls)) {
      logger.info(`Line API startup cache sweep: ${startup.removed_files} file(s), raw ${startup.raw_removed}, audit ${startup.expired_calls}`, { context: 'LineApi' });
    }
  } catch (err) {
    logger.warn(`Line API startup cache sweep failed: ${err.message}`, { context: 'LineApi' });
  }
  if (policy.sweep_interval_hours > 0) {
    sweepTimer = setInterval(() => {
      try {
        const result = sweepAllLineApiCaches();
        if (result && (result.removed_files || result.raw_removed || result.expired_calls)) {
          logger.info(`Line API cache sweep: ${result.removed_files} file(s), raw ${result.raw_removed}, audit ${result.expired_calls}`, { context: 'LineApi' });
        }
      } catch (err) {
        logger.warn(`Line API cache sweep failed: ${err.message}`, { context: 'LineApi' });
      }
    }, policy.sweep_interval_hours * 3_600_000);
    sweepTimer.unref?.();
  }
  return sweepTimer;
}

export function stopLineApiCacheSweeper() {
  if (sweepTimer) clearInterval(sweepTimer);
  sweepTimer = null;
}

export function lineApiHealth() {
  const settings = lineApiSettings();
  const tools = registry.allTools();
  const calls = registry.callsHealth();
  const failing = calls.failed > 0 && calls.failed === calls.total && calls.total >= 3;
  return {
    status: failing ? 'warn' : 'ok',
    enabled: settings.enabled,
    tools: tools.length,
    file_tools: tools.filter((tool) => tool.managed === 'file').length,
    ui_tools: tools.filter((tool) => tool.managed === 'ui').length,
    invalid_file_tools: invalidFileToolCount(),
    calls_24h: calls,
    cache: cachePolicy(),
  };
}

function invalidFileToolCount() {
  const ids = new Set(registry.fileTools().map((tool) => tool.tool_id));
  return registry.sourceEntries().filter(([id, raw]) => Object.hasOwn(raw, 'request') && !ids.has(id)).length;
}
