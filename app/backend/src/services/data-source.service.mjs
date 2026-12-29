// Data-source pull — server-side fetch from a CONFIGURED production-line API
// into a managed file, so an online caller can go
//   pull(source) → data_path → analysis
// without handing the service an arbitrary URL.
//
// One engine, three kinds of named sources (merged view: line-api-registry):
//   legacy  — old-style YAML entry. Behaviour is unchanged and observable:
//             flat params → query / JSON body, CSV passed through byte-for-byte,
//             `from` watermark cursor, `DATA_SOURCE_*` error codes.
//   file/ui — contract tools (YAML new syntax or the "API 工具" page): typed
//             params, form/JSON body, response auto-detection, per-profile
//             validation, `LINEAPI_*` error codes, audit, cache retention.
//
// Security boundaries (all deliberate):
//   - Only named sources — the caller supplies a source id, never a URL.
//   - http/https only; every request (and every redirect hop) is authorized by
//     the outbound policy before anything is sent; DNS is pinned.
//   - A source bound to a line requires `run` on that line.
//   - Byte cap while streaming; timeout; HTML is never accepted as data.
//   - The file lands under the ingest cache or in the calling run's
//     00_input/data/; cache folders belong to the calling user.
import { randomUUID, createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { db, stmts } from '../db/database.mjs';
import { config, PROJECT_ROOT } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import { assertPublicHttpUrl, normalizeWindow } from './dataset-spec.service.mjs';
import { requireLineAction } from './production-line.service.mjs';
import * as registry from './line-api-registry.mjs';
import { lineApiFail } from './line-api/errors.mjs';
import { describeTool } from './line-api/contract.mjs';
import { buildRequest, buildLegacyRequest } from './line-api/request.mjs';
import { authorizeTarget } from './line-api/policy.mjs';
import { httpExchange } from './line-api/fetch.mjs';
import {
  decodeBytes, looksBinary, sniffBinaryType, looksLikeHtml, looksLikeJson, parseDelimited, normalizeTimeColumn,
  csvTextToTable, toCsv, locateRecords, getPath, isFailureValue, recordsToTable, columnsToTable,
  attachmentFilename, contentTypeMatches, JSON_TYPES,
} from './line-api/response.mjs';
import {
  ingestDataDir, cacheFolderName, runDataDir, writeDataset, writeFileLanding, writeRaw,
  windowSlug, projectPath, safeName,
} from './line-api/landing.mjs';
import { lineApiSettings } from './line-api/settings.mjs';
import { testDebug } from './line-api/console.mjs';
import { maskSecrets } from './line-api/redact.mjs';

export const ingestRoot = ingestDataDir;

const SOURCE_ID = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const PARAM_KEY = /^[A-Za-z0-9_.-]{1,40}$/;
const FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.csv$/;
const MAX_PARAMS = 20;
const PREVIEW_ROWS = 5;
const PREVIEW_COLUMNS = 20;
/** `file` mode content types unless the contract narrows them. HTML is never allowed. */
const DEFAULT_FILE_TYPES = [
  'text/csv', 'application/csv', 'text/plain', 'application/json', 'application/xml', 'text/xml',
  'application/octet-stream', 'application/zip',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/pdf',
];

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const contentInvalid = (message, details) => lineApiFail('LINEAPI_CONTENT_INVALID', message, details);
const newCallId = () => `c_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
const compactNow = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

// ── merged view ─────────────────────────────────────────────────────────────

function legacyEntries() {
  return registry.sourceEntries().filter(([, raw]) => !Object.hasOwn(raw, 'request'));
}

function sourceView(tool) {
  const { contract } = tool;
  const described = describeTool(tool);
  return {
    source_id: tool.tool_id,
    format: 'csv',
    max_bytes: contract.response.maxBytes,
    default_line_id: tool.line_id || null,
    default_intent: contract.dataset.defaultIntent || null,
    sample_interval_s: contract.dataset.sampleIntervalS,
    resample_to_s: contract.dataset.resampleToS,
    name: tool.name,
    description: tool.description,
    managed: tool.managed,
    enabled: tool.enabled !== false,
    // A line-bound window API tool with no required manual params can be pulled
    // automatically as the line's default subscription when a diagnosis starts
    // without explicit data/sources. File/table tools and tools needing caller
    // parameters stay opt-in (explicit sourceId/sourceIds).
    auto_default: tool.enabled !== false
      && Boolean(tool.line_id)
      && contract.response.mode !== 'file'
      && contract.dataset.profile === 'window'
      && !contract.params.some((param) => param.required),
    params: contract.params.map((param) => param.name),
    // Typed parameter list (what a caller must / may supply).
    param_specs: described.params,
    returns: described.returns,
    response_mode: contract.response.mode,
    response_kind: contract.response.kind,
    profile: contract.response.mode === 'file' ? 'file' : contract.dataset.profile,
    time_range: contract.timeRange
      ? { start_param: contract.timeRange.startParam, end_param: contract.timeRange.endParam, default_hours: contract.timeRange.defaultHours }
      : null,
    has_contract: true,
    // The calling standard surfaced to the Agent (fixed / auto / agent split).
    agent_params: described.agent_params,
    required_params: described.required_params,
    fixed: described.fixed,
    auto: described.auto,
    method: described.method,
    body_encoding: described.body_encoding,
    call: described.call,
  };
}

function legacyView(sourceId, source) {
  return {
    source_id: sourceId,
    format: source?.format || 'csv',
    max_bytes: Number(source?.max_bytes) > 0 ? Number(source.max_bytes) : 20 * 1024 * 1024,
    default_line_id: source?.default_line_id || null,
    default_intent: source?.default_intent || null,
    sample_interval_s: Number(source?.sample_interval_s) > 0 ? Number(source.sample_interval_s) : null,
    resample_to_s: Number(source?.resample_to_s) > 0 ? Number(source.resample_to_s) : null,
    name: source?.name || sourceId,
    description: source?.description || '',
    managed: 'legacy',
    enabled: source?.enabled !== false,
    auto_default: false,
    params: [],
    // Legacy sources take a free-form flat query; only the window pair is named.
    param_specs: [
      { name: 'from', in: 'query', type: 'string', required: false, description: 'window start (ISO time)' },
      { name: 'to', in: 'query', type: 'string', required: false, description: 'window end (ISO time)' },
    ],
    returns: 'CSV 时间序列窗口',
    response_mode: 'dataset',
    response_kind: 'csv_file',
    profile: 'window',
    time_range: null,
    has_contract: false,
  };
}

function visibleTo(user, lineId) {
  try { requireLineAction(user, lineId, 'read'); return true; } catch { return false; }
}

/**
 * Public metadata of every configured source (legacy + file + UI tools).
 * `options.user` filters line-bound sources by that user's line membership —
 * unbound legacy sources stay visible. Never URLs, headers or secrets.
 */
export function listDataSources(options = {}) {
  const viewer = options?.user ?? null;
  const sources = legacyEntries().map(([id, raw]) => legacyView(id, raw));
  const legacyIds = new Set(sources.map((entry) => entry.source_id));
  for (const tool of registry.allTools()) {
    if (legacyIds.has(tool.tool_id)) continue;
    sources.push(sourceView(tool));
  }
  return sources
    .filter((entry) => SOURCE_ID.test(entry.source_id))
    .filter((entry) => !viewer || !entry.default_line_id || visibleTo(viewer, entry.default_line_id));
}

/**
 * Default online APIs bound to a production line: enabled, auto-defaultable
 * contract window tools owned by that line. Used when a diagnosis task is
 * created with a lineId but without explicit data/source selection — the line
 * binding supplies the default input; per-task toggles send an explicit subset.
 */
export function lineDefaultSourceIds({ user = null, lineId = null } = {}) {
  if (!lineId) return [];
  return listDataSources({ user })
    .filter((entry) => entry.enabled !== false && entry.auto_default === true
      && entry.default_line_id && String(entry.default_line_id) === String(lineId))
    .map((entry) => entry.source_id);
}

function resolveSource(sourceId) {
  if (typeof sourceId !== 'string' || !SOURCE_ID.test(sourceId)) {
    throw fail(400, 'DATA_SOURCE_ID_INVALID', 'sourceId must match [a-z0-9][a-z0-9_-]{1,40}');
  }
  const legacy = legacyEntries().find(([id]) => id === sourceId);
  if (legacy) {
    const [id, source] = legacy;
    if (source.enabled === false) throw fail(403, 'DATA_SOURCE_DISABLED', `数据源已停用: ${sourceId}`);
    let url;
    try { url = new URL(String(source.url || '')); } catch { throw fail(500, 'DATA_SOURCE_CONFIG_INVALID', `数据源 URL 无效: ${sourceId}`); }
    if (!['http:', 'https:'].includes(url.protocol)) {
      throw fail(500, 'DATA_SOURCE_CONFIG_INVALID', `数据源仅支持 http/https: ${sourceId}`);
    }
    const method = String(source.method || 'GET').toUpperCase();
    if (!['GET', 'POST'].includes(method)) throw fail(500, 'DATA_SOURCE_CONFIG_INVALID', `数据源 method 仅支持 GET/POST: ${sourceId}`);
    const obj = (key) => (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key]) ? source[key] : undefined);
    return {
      kind: 'legacy', id, url, method, raw: source,
      format: String(source.format || 'csv').toLowerCase(),
      headers: obj('headers') || {},
      timeoutMs: Number(source.timeout_ms) > 0 ? Number(source.timeout_ms) : 30000,
      maxBytes: Number(source.max_bytes) > 0 ? Number(source.max_bytes) : 20 * 1024 * 1024,
      defaultLineId: source.default_line_id || null,
      defaultIntent: source.default_intent || null,
      sampleIntervalS: Number(source.sample_interval_s) > 0 ? Number(source.sample_interval_s) : null,
      resampleToS: Number(source.resample_to_s) > 0 ? Number(source.resample_to_s) : null,
      resampleMethod: String(source.resample_method || 'mean'),
      strictCadence: source.strict_cadence !== false,
      minRows: Number(source.min_rows) > 0 ? Number(source.min_rows) : null,
      maxMissingRatio: Number.isFinite(Number(source.max_missing_ratio)) ? Number(source.max_missing_ratio) : undefined,
      units: obj('units'),
      specLimits: obj('spec_limits'),
      weights: obj('weights'),
      product: source.product || null,
      timezone: source.timezone || 'UTC',
    };
  }
  const tool = registry.findTool(sourceId);
  if (!tool) throw fail(404, 'DATA_SOURCE_UNKNOWN', `未配置数据源: ${sourceId}`);
  if (tool.enabled === false) throw lineApiFail('LINEAPI_TOOL_DISABLED', `工具已停用: ${sourceId}`);
  return { kind: 'contract', tool, id: sourceId, contract: tool.contract, lineId: tool.line_id };
}

/** A line-bound source needs `run` on that line (non-members get the 404 of a missing line). */
function authorizeLine(source, user) {
  const lineId = source.kind === 'legacy' ? source.defaultLineId : source.lineId;
  if (!lineId || user?.id == null) return lineId;
  requireLineAction(user, lineId, 'run');
  return lineId;
}

// ── shared legacy helpers ───────────────────────────────────────────────────

function validateLegacyParams(params) {
  if (params === undefined || params === null) return {};
  if (typeof params !== 'object' || Array.isArray(params)) {
    throw fail(400, 'DATA_SOURCE_PARAMS_INVALID', 'params must be a flat object');
  }
  const entries = Object.entries(params);
  if (entries.length > MAX_PARAMS) throw fail(400, 'DATA_SOURCE_PARAMS_INVALID', `params supports at most ${MAX_PARAMS} keys`);
  const out = {};
  for (const [key, value] of entries) {
    if (!PARAM_KEY.test(key)) throw fail(400, 'DATA_SOURCE_PARAMS_INVALID', `invalid param name: ${key}`);
    if (typeof value === 'string') out[key] = value.slice(0, 500);
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean') out[key] = value;
    else throw fail(400, 'DATA_SOURCE_PARAMS_INVALID', `param ${key} must be a string, number or boolean`);
  }
  return out;
}

function legacyFilename(sourceId, requested) {
  if (requested === undefined || requested === null || requested === '') {
    return `${sourceId}-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
  }
  const name = String(requested).split(/[\\/]/).pop();
  if (!FILENAME.test(name) || name.startsWith('.') || name.includes('..')) {
    throw fail(400, 'DATA_SOURCE_FILENAME_INVALID', 'filename must be a plain *.csv name');
  }
  return name;
}

function ensureFolder(folderName, folderPath, user, forbidden) {
  const deny = forbidden || ((message) => fail(403, 'DATA_SOURCE_FOLDER_FORBIDDEN', message));
  const ensure = db.transaction(() => {
    const row = stmts.getFolderByName.get(folderName);
    if (row) {
      const owner = row.owner_user_id;
      if (owner != null && user?.id != null && Number(owner) !== Number(user.id) && user.role !== 'admin') {
        throw deny('目标目录归属其他用户');
      }
      mkdirSync(folderPath, { recursive: true });
      return row;
    }
    mkdirSync(folderPath, { recursive: true });
    stmts.insertFolder.run({
      name: folderName,
      path: folderPath,
      description: `auto-ingested source ${folderName}`,
      fileCount: 0,
      ownerUserId: user?.id ?? null,
    });
    return stmts.getFolderByName.get(folderName);
  });
  return ensure.immediate();
}

// ── Incremental watermarks (legacy and contract sources share the store) ────
// Per (source, line): max timestamp of the last SUCCESSFULLY staged window.
// Statements are lazy (the v14 table may not exist on a schema that predates
// the migration having run in THIS process).

let watermarkStmts = null;
function watermarkStatements() {
  if (watermarkStmts) return watermarkStmts;
  watermarkStmts = {
    get: db.prepare('SELECT * FROM source_watermarks WHERE source_id = ? AND line_id = ?'),
    upsert: db.prepare(`INSERT INTO source_watermarks(source_id, line_id, last_ts, last_sha256, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(source_id, line_id) DO UPDATE SET
        last_ts = excluded.last_ts, last_sha256 = excluded.last_sha256, updated_at = excluded.updated_at`),
  };
  return watermarkStmts;
}

/** Current watermark row for (source, line), or null. Public for schedulers. */
export function getWatermark(sourceId, lineId) {
  return watermarkStatements().get.get(sourceId, lineId) ?? null;
}

/** Test seam: the default DB-backed store (inject a fake in unit tests). */
export function dbWatermarkStore() {
  return {
    get: (sourceId, lineId) => getWatermark(sourceId, lineId),
    advance: (sourceId, lineId, { lastTs, sha256, at }) => {
      watermarkStatements().upsert.run(sourceId, lineId, lastTs, sha256, at);
      return { source_id: sourceId, line_id: lineId, last_ts: lastTs, last_sha256: sha256, updated_at: at };
    },
  };
}

/**
 * Count staged rows whose timestamp is strictly after `afterIso`. The staged
 * window is well-formed CSV with an ISO timestamp column, so a tolerant split
 * is enough (no embedded commas in ISO timestamps).
 */
function countRowsAfter(csvText, timestampColumn, afterIso) {
  const after = Date.parse(afterIso);
  if (!Number.isFinite(after)) return 0;
  const lines = csvText.split(/\r?\n/);
  if (lines.length < 2) return 0;
  const header = lines[0].split(',').map((h) => h.replace(/^"|"$/g, '').trim());
  const idx = header.indexOf(timestampColumn);
  if (idx < 0) return 0;
  let count = 0;
  for (let i = 1; i < lines.length; i += 1) {
    if (!lines[i]) continue;
    const cell = (lines[i].split(',')[idx] || '').replace(/^"|"$/g, '').trim();
    const ms = Date.parse(cell);
    if (Number.isFinite(ms) && ms > after) count += 1;
  }
  return count;
}

// ── entry point ─────────────────────────────────────────────────────────────

/**
 * @param {{ user: object, sourceId: string, params?: object, filename?: string,
 *   incremental?: boolean, lineId?: string|null, watermarkStore?: object,
 *   urlGuard?: Function, fetchImpl?: Function, range?: object,
 *   purpose?: 'agent'|'api'|'schedule'|'prepull'|'test', runId?: string|null,
 *   target?: { kind: 'run', runDir: string }|null, policy?: { allowHosts?: string[], lookup?: Function },
 *   now?: number, land?: boolean, env?: object }} input
 */
export async function pullDataSource(input) {
  const source = resolveSource(input.sourceId);
  const lineId = authorizeLine(source, input.user);
  if (source.kind === 'legacy') return pullLegacySource(input, source);
  return pullContractTool(input, source.tool, lineId);
}

/**
 * Run one contract tool the caller already holds — the console test bench
 * testing an unsaved draft. Same authorization as a pull of the registered
 * tool (`run` on its line) and the same engine path; the caller decides the
 * purpose and whether anything lands.
 * @param {{ user: object, tool: object, params?: object, range?: object,
 *   purpose?: string, land?: boolean, filename?: string, now?: number,
 *   fetchImpl?: Function, policy?: object }} input
 */
export async function pullContract(input) {
  const { tool } = input;
  if (!tool?.contract || typeof tool.contract !== 'object') {
    throw lineApiFail('LINEAPI_CONTRACT_INVALID', '缺少工具定义', { path: 'spec' });
  }
  if (tool.enabled === false) throw lineApiFail('LINEAPI_TOOL_DISABLED', `工具已停用: ${tool.tool_id}`);
  const lineId = authorizeLine({ kind: 'contract', lineId: tool.line_id }, input.user);
  return pullContractTool(input, tool, lineId);
}

/** Project-relative folder of a landed dataset (the folder that holds its sidecars). */
export function landedFolder(dataPath) {
  return String(dataPath || '').replace(/\\/g, '/').split('/').slice(0, -1).join('/') || null;
}

/**
 * Pre-pull for a run that starts on an online source (console start, external
 * analyze): pull one dataset, then name the input the run creator takes — the
 * original file for a file tool, otherwise the dataset's folder so the CSV
 * travels with its report_context and manifest.
 * @returns {Promise<{ pulled: object, dataPath?: string, folderPath?: string }>}
 */
export async function prepullForRun({ user, sourceId, params, range, filename }) {
  const pulled = await pullDataSource({
    user, sourceId, params, range, purpose: 'prepull',
    // Contract tools land in a one-dataset bundle folder; legacy sources ignore it.
    target: { kind: 'bundle' },
    ...(filename ? { filename } : {}),
  });
  if (pulled.format === 'file') return { pulled, dataPath: pulled.data_path, folderPath: undefined };
  return { pulled, dataPath: undefined, folderPath: landedFolder(pulled.data_path) ?? undefined };
}

export const MAX_RUN_SOURCES = 8;

/**
 * Normalize the accepted multi-source shapes of a run request:
 *   { sourceId, sourceParams, sourceRange, sourceFilename }   (single, legacy)
 *   { sourceIds: [...], sourceParams, sourceRange }           (shared params/range)
 *   { sources: [{ sourceId, params?, range?, filename? }] }   (per-source)
 * Returns [] when no online source was requested. Deterministic validation:
 * 1–8 named sources, no duplicates.
 */
export function runSourceSpecsFromBody(body = {}) {
  const out = [];
  const add = (sourceId, params, range, filename) => {
    if (typeof sourceId !== 'string' || !SOURCE_ID.test(sourceId)) {
      throw lineApiFail('LINEAPI_SOURCES_INVALID', 'sourceId 必须匹配 [a-z0-9][a-z0-9_-]{1,40}', { source_id: sourceId ?? null });
    }
    out.push({ sourceId, params, range, filename });
  };
  if (Array.isArray(body.sources)) {
    if (body.sources.length > MAX_RUN_SOURCES) {
      throw lineApiFail('LINEAPI_SOURCES_INVALID', `一次最多预拉取 ${MAX_RUN_SOURCES} 个数据源`);
    }
    for (const raw of body.sources) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw lineApiFail('LINEAPI_SOURCES_INVALID', 'sources 的每一项必须是 { sourceId, params?, range?, filename? }');
      }
      add(raw.sourceId ?? raw.source_id, raw.params, raw.range ?? raw.sourceRange, raw.filename ?? raw.sourceFilename);
    }
  } else if (Array.isArray(body.sourceIds)) {
    if (body.sourceIds.length === 0 || body.sourceIds.length > MAX_RUN_SOURCES) {
      throw lineApiFail('LINEAPI_SOURCES_INVALID', `sourceIds 需要 1–${MAX_RUN_SOURCES} 个数据源`);
    }
    for (const id of body.sourceIds) add(id, body.sourceParams, body.sourceRange, undefined);
  } else if (body.sourceId !== undefined && body.sourceId !== null && body.sourceId !== '') {
    add(body.sourceId, body.sourceParams, body.sourceRange, body.sourceFilename);
  }
  const seen = new Set();
  for (const spec of out) {
    if (seen.has(spec.sourceId)) {
      throw lineApiFail('LINEAPI_SOURCES_INVALID', `数据源重复: ${spec.sourceId}`);
    }
    seen.add(spec.sourceId);
  }
  return out;
}

function absOf(path) {
  if (!path) return null;
  return isAbsolute(path) ? path : join(PROJECT_ROOT, path);
}

function readJsonSafe(path) {
  try { return path && existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : null; } catch { return null; }
}

/**
 * Multi-source pre-pull: each named source lands in its own bundle (audited
 * separately), then all datasets are copied into ONE composite `c_<hex>` folder
 * under the first tool's registered cache folder. That folder is a managed
 * bundle (same cache-sweep rules + owner-folder authorization), so a run can
 * analyse several online sources as one folder input.
 */
export async function prepullManyForRun({ user, sources, lineId = null }) {
  if (!Array.isArray(sources) || sources.length === 0) {
    throw lineApiFail('LINEAPI_SOURCES_INVALID', 'sources 不能为空');
  }
  if (sources.length > MAX_RUN_SOURCES) {
    throw lineApiFail('LINEAPI_SOURCES_INVALID', `一次最多预拉取 ${MAX_RUN_SOURCES} 个数据源`);
  }
  if (sources.length === 1) {
    const spec = sources[0];
    const one = await prepullForRun({ user, sourceId: spec.sourceId, params: spec.params, range: spec.range, filename: spec.filename });
    return { ...one, pulls: [one.pulled], multi: false };
  }
  const seen = new Set();
  for (const spec of sources) {
    if (seen.has(spec.sourceId)) throw lineApiFail('LINEAPI_SOURCES_INVALID', `数据源重复: ${spec.sourceId}`);
    seen.add(spec.sourceId);
    // Preflight line binding before pulling anything (no partial side effects
    // on an obvious cross-line request).
    const source = resolveSource(spec.sourceId);
    const boundLine = authorizeLine(source, user);
    if (lineId && boundLine && String(boundLine) !== String(lineId)) {
      throw lineApiFail('LINEAPI_SOURCE_LINE_MISMATCH', `数据源 ${spec.sourceId} 不属于目标产线`, {
        source_id: spec.sourceId, line_id: lineId, bound_line_id: boundLine,
      });
    }
  }

  const pulls = [];
  for (const spec of sources) {
    const pulled = await pullDataSource({
      user, sourceId: spec.sourceId, params: spec.params, range: spec.range, filename: spec.filename,
      purpose: 'prepull', target: { kind: 'bundle' },
    });
    if (!pulled.tool_id) throw lineApiFail('LINEAPI_SOURCES_INVALID', '多源预拉取仅支持契约工具（API 工具）');
    pulls.push(pulled);
  }

  const primary = pulls[0];
  const rootRel = cacheFolderName(primary.tool_id, user);
  const groupId = `c_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const dirAbs = join(ingestDataDir(), rootRel, groupId);
  mkdirSync(dirAbs, { recursive: true });

  const entries = [];
  const contexts = [];
  for (const p of pulls) {
    const toolId = p.tool_id;
    const isFile = p.format === 'file';
    const srcAbs = absOf(p.absolute_path || p.data_path);
    if (!srcAbs || !existsSync(srcAbs)) throw lineApiFail('LINEAPI_WRITE_FAILED', `预拉取文件不存在: ${p.data_path}`);
    const original = basename(srcAbs);
    const targetBase = `${toolId}__${safeName(original, `${toolId}.${isFile ? 'bin' : 'csv'}`)}`;
    copyFileSync(srcAbs, join(dirAbs, targetBase));
    const entry = {
      tool_id: toolId,
      source_id: p.source_id || toolId,
      call_id: p.call_id ?? null,
      format: isFile ? 'file' : (p.format || 'csv'),
      file: targetBase,
      rows: p.rows ?? null,
      columns: p.columns ?? null,
      column_names: p.column_names || [],
      bytes: p.bytes ?? null,
      sha256: p.sha256 ?? null,
      time_range: p.time_range ?? null,
      sample_interval_s: p.sample_interval_s ?? null,
      validation: p.validation ?? null,
      warnings: p.warnings ?? [],
    };
    if (!isFile) {
      const stem = targetBase.replace(/\.csv$/i, '');
      for (const [key, suffix] of [['context_path', 'report_context.json'], ['manifest_path', 'manifest.json']]) {
        const srcSide = absOf(p[key]);
        if (!srcSide || !existsSync(srcSide)) continue;
        const sideName = `${stem}.${suffix}`;
        copyFileSync(srcSide, join(dirAbs, sideName));
        entry[key === 'context_path' ? 'context_file' : 'manifest_file'] = sideName;
        if (key === 'context_path') {
          const ctx = readJsonSafe(srcSide);
          if (ctx) contexts.push(ctx);
        }
      }
    } else if (p.manifest_path) {
      const srcSide = absOf(p.manifest_path);
      if (srcSide && existsSync(srcSide)) {
        const sideName = `${targetBase}.manifest.json`;
        copyFileSync(srcSide, join(dirAbs, sideName));
        entry.manifest_file = sideName;
      }
    }
    entries.push(entry);
  }

  const nowIso = new Date().toISOString();
  const windows = contexts.map((c) => c.window).filter(Boolean);
  const units = Object.assign({}, ...contexts.map((c) => c.units || {}));
  const specLimits = Object.assign({}, ...contexts.map((c) => c.spec_limits || {}));
  const manifest = {
    contract_version: 'run-multi-sources/1.0',
    created_at: nowIso,
    line_id: lineId || primary.line_id || null,
    primary_tool_id: primary.tool_id,
    folder: `${rootRel}/${groupId}`,
    sources: entries,
  };
  writeFileSync(join(dirAbs, 'sources.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const compositeContext = {
    schema_version: '1.0',
    line_id: lineId || primary.line_id || null,
    product: contexts.find((c) => c.product)?.product || null,
    window: windows[0] || null,
    sample_interval_s: contexts.find((c) => c.sample_interval_s)?.sample_interval_s || null,
    units,
    spec_limits: specLimits,
    weights: {},
    source: { source_id: 'multi', fetched_at: nowIso, sha256: null },
    sources: entries.map((e) => ({
      tool_id: e.tool_id, file: e.file, rows: e.rows, columns: e.columns,
      sha256: e.sha256, time_range: e.time_range, context_file: e.context_file ?? null,
    })),
  };
  writeFileSync(join(dirAbs, 'report_context.json'), `${JSON.stringify(compositeContext, null, 2)}\n`);

  return {
    pulls,
    pulled: null,
    dataPath: undefined,
    folderPath: projectPath(dirAbs),
    multi: true,
    manifestPath: projectPath(join(dirAbs, 'sources.json')),
  };
}

// ── legacy path (behaviour frozen) ─────────────────────────────────────────

const LEGACY_ERROR = {
  LINEAPI_TOOL_UNKNOWN: [404, 'DATA_SOURCE_UNKNOWN'],
  LINEAPI_TOOL_DISABLED: [403, 'DATA_SOURCE_DISABLED'],
  LINEAPI_CONTRACT_INVALID: [500, 'DATA_SOURCE_CONFIG_INVALID'],
  LINEAPI_ID_INVALID: [400, 'DATA_SOURCE_ID_INVALID'],
  LINEAPI_PARAM_INVALID: [400, 'DATA_SOURCE_PARAMS_INVALID'],
  LINEAPI_REDIRECT_BLOCKED: [502, 'DATA_SOURCE_REDIRECT_BLOCKED'],
  LINEAPI_URL_BLOCKED: [400, 'DATA_SOURCE_SSRF_BLOCKED'],
  LINEAPI_TIMEOUT: [502, 'DATA_SOURCE_FETCH_FAILED'],
  LINEAPI_DNS_FAILED: [502, 'DATA_SOURCE_FETCH_FAILED'],
  LINEAPI_UPSTREAM_UNREACHABLE: [502, 'DATA_SOURCE_FETCH_FAILED'],
  LINEAPI_UPSTREAM_AUTH: [502, 'DATA_SOURCE_FETCH_FAILED'],
  LINEAPI_UPSTREAM_4XX: [502, 'DATA_SOURCE_FETCH_FAILED'],
  LINEAPI_RATE_LIMITED: [502, 'DATA_SOURCE_FETCH_FAILED'],
  LINEAPI_UPSTREAM_5XX: [502, 'DATA_SOURCE_FETCH_FAILED'],
  LINEAPI_UPSTREAM_ERROR: [502, 'DATA_SOURCE_FETCH_FAILED'],
  LINEAPI_TOO_LARGE: [413, 'DATA_SOURCE_TOO_LARGE'],
  LINEAPI_WRITE_FAILED: [500, 'DATA_SOURCE_WRITE_FAILED'],
  LINEAPI_FOLDER_FORBIDDEN: [403, 'DATA_SOURCE_FOLDER_FORBIDDEN'],
  LINEAPI_FILENAME_INVALID: [400, 'DATA_SOURCE_FILENAME_INVALID'],
  LINEAPI_LINE_REQUIRED: [400, 'DATA_SOURCE_LINE_REQUIRED'],
};

function toLegacyError(err) {
  const mapped = LEGACY_ERROR[err?.code];
  if (!mapped) return err;
  const [status, code] = mapped;
  const message = code === 'DATA_SOURCE_FETCH_FAILED'
    ? (err.details?.upstream_status ? `数据源返回 HTTP ${err.details.upstream_status}` : `拉取失败: ${err.message}`)
    : err.message;
  return Object.assign(new Error(message), { status, code });
}

async function pullLegacySource(input, source) {
  const {
    user, params, filename, incremental = false, lineId = null, watermarkStore = null,
    urlGuard = assertPublicHttpUrl, fetchImpl = null,
  } = input;
  if (source.format !== 'csv') throw fail(500, 'DATA_SOURCE_CONFIG_INVALID', 'only format=csv is supported');
  const query = validateLegacyParams(params);
  const autoName = filename === undefined || filename === null || filename === '';
  let name = legacyFilename(source.id, filename);

  // Incremental mode: resolve the line key, read the watermark, and let the
  // previous window end become the `from` cursor unless the caller set one.
  let incrementalMeta = null;
  let wmStore = null;
  if (incremental) {
    const keyLine = lineId || source.defaultLineId || null;
    if (!keyLine) throw fail(400, 'DATA_SOURCE_LINE_REQUIRED', '增量拉取需要 lineId（或源配置 default_line_id）');
    wmStore = watermarkStore || dbWatermarkStore();
    const previous = await wmStore.get(source.id, keyLine);
    const explicitFrom = Object.hasOwn(query, 'from');
    if (previous?.last_ts && !explicitFrom) query.from = previous.last_ts;
    incrementalMeta = {
      line_id: keyLine,
      first_run: !previous?.last_ts,
      previous_last_ts: previous?.last_ts ?? null,
      requested_from: Object.hasOwn(query, 'from') ? query.from : null,
      duplicate: false,
      new_rows: null,
      advanced: false,
    };
  }

  const request = buildLegacyRequest({
    request: {
      method: source.method,
      url: source.url.toString(),
      headers: source.headers,
      body: { encoding: source.method === 'POST' ? 'json' : 'none' },
    },
  }, query);

  // Named source is the only URL the caller can reach; still validate the
  // configured target so a misconfigured source cannot hit loopback/private,
  // and refuse any redirect that leaves the configured host.
  let exchange;
  try {
    exchange = await httpExchange(request, {
      authorize: urlGuard, timeoutMs: source.timeoutMs, maxBytes: source.maxBytes,
      fetchImpl, sameHostOnly: true,
    });
  } catch (err) {
    throw toLegacyError(err);
  }

  const contentType = String(exchange.headers.get('content-type') || '').toLowerCase();
  const textual = /^(text\/csv|text\/plain|application\/csv|application\/octet-stream)(;|$)/.test(contentType)
    || contentType === '';
  if (!textual) throw fail(415, 'DATA_SOURCE_CONTENT_INVALID', `数据源返回了非 CSV 内容: ${contentType}`);

  const text = exchange.bytes.toString('utf8');
  const head = text.trimStart().toLowerCase();
  if (head.startsWith('<!doctype') || head.startsWith('<html')) {
    throw fail(415, 'DATA_SOURCE_CONTENT_INVALID', '数据源返回了 HTML 而不是 CSV');
  }

  let normalized;
  try {
    normalized = normalizeWindow(text, {
      intent: source.defaultIntent || undefined,
      lineId: source.defaultLineId || undefined,
      expectedCadenceS: source.sampleIntervalS || undefined,
      resampleToS: source.resampleToS || undefined,
      resampleMethod: source.resampleMethod,
      strictCadence: source.strictCadence,
      minRows: source.minRows || undefined,
      maxMissingRatio: source.maxMissingRatio,
      units: source.units,
      specLimits: source.specLimits,
      weights: source.weights,
      product: source.product || undefined,
      timezone: source.timezone,
      sourceId: source.id,
      filename: name,
      fetchedAt: new Date().toISOString(),
    });
  } catch (err) {
    if (!err.status) err.status = 422;
    if (!err.code) err.code = 'DATA_SOURCE_VALIDATION_FAILED';
    throw err;
  }

  // Incremental bookkeeping is computed from the VALIDATED window (never from
  // the request): honest duplicate detection even when the source ignores the
  // `from` cursor. A duplicate still stages (callers get a consistent path)
  // but never advances the watermark.
  if (incrementalMeta) {
    const end = normalized.manifest.end;
    if (incrementalMeta.previous_last_ts) {
      const endMs = Date.parse(end);
      const prevMs = Date.parse(incrementalMeta.previous_last_ts);
      incrementalMeta.duplicate = Number.isFinite(endMs) && Number.isFinite(prevMs) && endMs <= prevMs;
      incrementalMeta.new_rows = incrementalMeta.duplicate
        ? 0
        : countRowsAfter(normalized.csv, normalized.manifest.timestamp_column, incrementalMeta.previous_last_ts);
    }
    incrementalMeta.window = { from: normalized.manifest.start, to: end };
    if (autoName) name = `${source.id}-${windowSlug(normalized.manifest.start)}_${windowSlug(end)}.csv`;
  }

  const folderName = cacheFolderName(source.id, user);
  const folderPath = join(ingestDataDir(), folderName);
  ensureFolder(folderName, folderPath, user);

  const base = name.replace(/\.csv$/i, '');
  try {
    writeDataset({ dir: folderPath, base, csv: normalized.csv, context: normalized.context, manifest: normalized.manifest });
  } catch (err) {
    throw toLegacyError(err);
  }
  const finalPath = join(folderPath, `${base}.csv`);
  const contextPath = join(folderPath, `${base}.report_context.json`);
  const manifestPath = join(folderPath, `${base}.manifest.json`);

  const sha256 = createHash('sha256').update(normalized.csv).digest('hex');
  const dataPath = projectPath(finalPath);

  // Advance only now — the window validated and landed on disk. An unchanged
  // (duplicate) window keeps the previous cursor untouched.
  if (incrementalMeta && !incrementalMeta.duplicate) {
    const advanced = await wmStore.advance(source.id, incrementalMeta.line_id, {
      lastTs: normalized.manifest.end,
      sha256,
      at: new Date().toISOString(),
    });
    incrementalMeta.advanced = Boolean(advanced);
    incrementalMeta.last_ts = advanced?.last_ts ?? normalized.manifest.end;
  } else if (incrementalMeta) {
    incrementalMeta.last_ts = incrementalMeta.previous_last_ts;
  }

  logger.info(`Data source pulled: ${source.id} → ${dataPath} (${normalized.manifest.bytes} bytes, ${normalized.manifest.rows} rows, sha256=${sha256.slice(0, 12)}…)${incrementalMeta ? ` [incremental ${incrementalMeta.window.from}..${incrementalMeta.window.to}${incrementalMeta.duplicate ? ', duplicate' : ''}]` : ''}`, { context: 'DataSource' });

  return {
    source_id: source.id,
    folder: folderName,
    filename: name,
    data_path: dataPath,
    absolute_path: finalPath,
    context_path: contextPath,
    manifest_path: manifestPath,
    bytes: normalized.manifest.bytes,
    sha256,
    content_type: contentType || null,
    fetched_at: normalized.context.source.fetched_at,
    validation: normalized.validation,
    ...(incrementalMeta ? { incremental: incrementalMeta } : {}),
    ...(source.defaultLineId ? { default_line_id: source.defaultLineId } : {}),
    ...(source.defaultIntent ? { default_intent: source.defaultIntent } : {}),
  };
}

// ── contract tools ──────────────────────────────────────────────────────────

/** Policy for one pull: an injected guard (test seam) or the deployment allowlist. */
function buildAuthorizer(input) {
  if (typeof input.urlGuard === 'function') {
    return async (url) => { await input.urlGuard(new URL(url)); return null; };
  }
  const settings = lineApiSettings();
  const allowHosts = input.policy?.allowHosts ?? settings.allowHosts;
  const lookup = input.policy?.lookup;
  return (url) => authorizeTarget(url, { allowHosts, ...(lookup ? { lookup } : {}) });
}

function parseJsonBody(bytes) {
  let json;
  try { json = JSON.parse(decodeBytes(bytes, 'auto').text); } catch {
    throw contentInvalid('产线接口返回的 JSON 无法解析');
  }
  return json;
}

function isColumnsObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length > 0 && Object.values(value).every((item) => Array.isArray(item));
}

function checkEnvelope(json, response) {
  if (!response.successPath) return;
  if (isFailureValue(getPath(json, response.successPath))) {
    const message = response.messagePath ? String(getPath(json, response.messagePath) ?? '') : '';
    throw lineApiFail('LINEAPI_UPSTREAM_ERROR', `产线接口报错: ${message || 'success=false'}`);
  }
}

/** `kind: auto` — decide the response shape from content type, body prefix and magic bytes. */
function detectKind({ bytes, contentType, text, response }) {
  if (bytes.length === 0) throw contentInvalid('产线接口返回了空响应体');
  if (JSON_TYPES.test(contentType) || looksLikeJson(text)) return response.urlPath ? 'file_url' : 'json';
  if (looksBinary(bytes) || sniffBinaryType(bytes)) return 'raw';
  return 'csv_file';
}

/** `file_url` second request — same outbound policy; cross-origin downloads carry no credentials. */
async function fetchFile(target, ctx, apiOrigin) {
  const url = new URL(target);
  const headers = { Accept: '*/*' };
  if (url.origin === new URL(apiOrigin).origin) {
    for (const [name, value] of Object.entries(ctx.request.headers)) {
      if (/^(authorization|cookie)$/i.test(name) || ctx.secretHeaders.has(name.toLowerCase())) headers[name] = value;
    }
  }
  return httpExchange({ url: url.toString(), method: 'GET', headers }, {
    authorize: ctx.authorize, timeoutMs: ctx.timeoutMs, maxBytes: ctx.maxBytes,
    fetchImpl: ctx.fetchImpl, lookup: ctx.lookup, tlsInsecureSkipVerify: ctx.tlsInsecureSkipVerify,
  });
}

const lastPathSegment = (url) => {
  try { return decodeURIComponent(new URL(url).pathname.split('/').pop() || ''); } catch { return ''; }
};

/** Bytes → `{ mode: 'file' }` or `{ mode: 'dataset', table }` following the contract's response rules. */
async function adaptResponse(exchange, contract, ctx) {
  const { response } = contract;
  let bytes = exchange.bytes;
  let contentType = exchange.headers.get('content-type') || '';
  let disposition = exchange.headers.get('content-disposition') || '';
  let finalUrl = exchange.url;
  const textOf = (buffer) => (looksBinary(buffer) ? '' : decodeBytes(buffer, 'auto').text);

  // HTML is never data (a login page must not become a "successful" pull).
  if (looksLikeHtml(textOf(bytes))) throw contentInvalid('产线接口返回了 HTML 页面而不是数据');

  if (response.mode === 'file') {
    const types = response.allowedContentTypes || DEFAULT_FILE_TYPES;
    if (contentType && !contentTypeMatches(contentType, types)) {
      throw contentInvalid(`产线接口返回的内容类型不被允许: ${contentType.split(';')[0]}`);
    }
    const name = attachmentFilename(disposition) || lastPathSegment(finalUrl);
    const sniffed = sniffBinaryType(bytes, { contentType, filename: name });
    const ext = sniffed?.ext || (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : 'bin');
    return { mode: 'file', bytes, contentType, filename: name || `response.${ext}`, fileType: sniffed?.type || ext, ext, finalUrl };
  }

  let kind = response.kind;
  if (kind === 'auto') kind = detectKind({ bytes, contentType, text: textOf(bytes), response });

  if (kind === 'file_url') {
    const json = parseJsonBody(bytes);
    checkEnvelope(json, response);
    const target = getPath(json, response.urlPath);
    if (typeof target !== 'string' || !/^https?:\/\//i.test(target)) {
      throw contentInvalid('file_url 响应里没有可用的文件地址', { url_path: response.urlPath });
    }
    const secondary = await fetchFile(target, ctx, exchange.url);
    bytes = secondary.bytes;
    contentType = secondary.headers.get('content-type') || '';
    disposition = secondary.headers.get('content-disposition') || '';
    finalUrl = secondary.url;
    if (looksLikeHtml(textOf(bytes))) throw contentInvalid('文件地址返回了 HTML 页面而不是文件');
    kind = (JSON_TYPES.test(contentType) || looksLikeJson(textOf(bytes))) ? 'json'
      : (looksBinary(bytes) || sniffBinaryType(bytes)) ? 'raw' : 'csv_file';
    if (kind === 'raw') {
      throw contentInvalid('文件地址返回的是二进制文件（xlsx / zip / pdf）；需要原样保存请把 response.mode 设为 file');
    }
  }

  let table;
  let encoding = null;
  let delimiter = ',';
  if (kind === 'json' || kind === 'json_records' || kind === 'json_columns') {
    const json = parseJsonBody(bytes);
    checkEnvelope(json, response);
    const pointed = response.recordsPath ? getPath(json, response.recordsPath) : undefined;
    if (kind === 'json_columns' || (kind === 'json' && isColumnsObject(response.recordsPath ? pointed : json))) {
      const columns = response.recordsPath ? pointed : json;
      if (!isColumnsObject(columns)) throw contentInvalid('records_path 指向的不是列式 JSON', { records_path: response.recordsPath });
      table = columnsToTable(columns);
      kind = 'json_columns';
    } else {
      const records = locateRecords(json, response.recordsPath);
      if (!records) {
        throw contentInvalid(kind === 'json' && !response.recordsPath
          ? '无法判断 JSON 结构：请配置 response.records_path（记录数组）或 response.url_path（文件地址）'
          : 'records_path 指向的不是记录数组', { records_path: response.recordsPath });
      }
      table = recordsToTable(records);
      kind = 'json_records';
    }
    encoding = 'utf-8';
    // JSON sources get the same ISO-8601 time column as CSV ones.
    table = normalizeTimeColumn(table.header, table.rows, response.timeColumn, response.timeFormat, contract.dataset.timezone);
  } else {
    const decoded = decodeBytes(bytes, response.encoding);
    encoding = decoded.encoding;
    table = csvTextToTable(decoded.text, contract);
    delimiter = table.delimiter;
    kind = 'csv_file';
  }
  const rawName = attachmentFilename(disposition) || lastPathSegment(finalUrl) || 'response';
  return { mode: 'dataset', kind, table, encoding, delimiter, contentType, finalUrl, rawBytes: bytes, rawName };
}

function tableToCsv(table) {
  const width = table.header.length;
  table.rows.forEach((row, index) => {
    if (row.length !== width) {
      throw lineApiFail('LINEAPI_DATASET_INVALID', `第 ${index + 2} 行有 ${row.length} 列，表头有 ${width} 列`, { row: index + 2 });
    }
  });
  return toCsv(table.header, table.rows);
}

function prepareDataset(material, contract, { tool, keyLine, fetchedAt }) {
  if (material.table.rows.length === 0) {
    return { empty: true, header: material.table.header };
  }
  if (contract.dataset.profile === 'table') {
    const csv = tableToCsv(material.table);
    return {
      empty: false, csv, profile: 'table', header: material.table.header,
      rows: material.table.rows.length,
      validation: { ok: true, rows: material.table.rows.length, columns: material.table.header, warnings: [] },
      context: null, manifest: null, timestampColumn: null, start: null, end: null,
    };
  }
  const dataset = contract.dataset;
  let normalized;
  try {
    normalized = normalizeWindow(toCsv(material.table.header, material.table.rows), {
      intent: dataset.defaultIntent || undefined,
      lineId: keyLine || undefined,
      expectedCadenceS: dataset.sampleIntervalS || undefined,
      resampleToS: dataset.resampleToS || undefined,
      resampleMethod: dataset.resampleMethod,
      strictCadence: dataset.strictCadence,
      minRows: dataset.minRows || undefined,
      maxMissingRatio: dataset.maxMissingRatio,
      units: dataset.units,
      specLimits: dataset.specLimits,
      weights: dataset.weights,
      product: dataset.product || undefined,
      timezone: dataset.timezone,
      sourceId: tool.tool_id,
      filename: `${tool.tool_id}.csv`,
      fetchedAt,
    });
  } catch (err) {
    throw lineApiFail('LINEAPI_DATASET_INVALID', err.message, {
      reason: err.code || 'DATA_INVALID', ...(err.details ? { detail: err.details } : {}),
    });
  }
  return {
    empty: false, csv: normalized.csv, profile: 'window', header: normalized.manifest.columns,
    rows: normalized.validation.rows, validation: normalized.validation, context: normalized.context,
    manifest: normalized.manifest, timestampColumn: normalized.manifest.timestamp_column,
    start: normalized.validation.start, end: normalized.validation.end,
    sampleIntervalS: normalized.validation.sample_interval_s,
  };
}

/**
 * First rows × leading columns of the landed CSV. A preview is a display
 * surface (console, agent tool result), so a plant that echoed the request's
 * credential into its data never sees that credential repeated back; the
 * landed CSV itself is data and is left byte-for-byte.
 */
function previewOf(csv, secrets = []) {
  try {
    const parsed = parseDelimited(csv, ',');
    return {
      columns: parsed[0].slice(0, PREVIEW_COLUMNS),
      rows: parsed.slice(1, 1 + PREVIEW_ROWS).map((row) => row.slice(0, PREVIEW_COLUMNS).map((cell) => maskSecrets(cell, secrets))),
    };
  } catch {
    return { columns: [], rows: [] };
  }
}

async function pullContractTool(input, tool, keyLine) {
  const contract = tool.contract;
  const {
    incremental = false, watermarkStore = null, purpose = 'api', runId = null, target = null,
    land = true, filename,
  } = input;
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const settings = lineApiSettings();
  const callId = newCallId();
  const startedAt = Date.now();
  const lineId = keyLine || tool.line_id || null;

  if (incremental) {
    if (contract.response.mode === 'file' || contract.dataset.profile === 'table') {
      throw lineApiFail('LINEAPI_INCREMENTAL_UNSUPPORTED', 'table / file 工具没有时间窗口，不支持增量拉取');
    }
    const unresolvable = !contract.timeRange
      && contract.params.some((param) => param.required && param.default === undefined && !param.template);
    if (unresolvable) {
      throw lineApiFail('LINEAPI_INCREMENTAL_UNSUPPORTED', '没有声明 time_range 且有无法取默认值的必填参数，不支持增量拉取');
    }
    if (!keyLine) throw lineApiFail('LINEAPI_LINE_REQUIRED', '增量拉取需要绑定产线');
  }

  // Incremental (contract tools): the watermark never enters the request —
  // every tick asks for the tool's default window (or the given range); the
  // watermark only decides "already seen" and counts new rows.
  const wmStore = incremental ? (watermarkStore || dbWatermarkStore()) : null;
  const previous = incremental ? await wmStore.get(tool.tool_id, keyLine) : null;
  const incrementalMeta = incremental ? {
    line_id: keyLine,
    first_run: !previous?.last_ts,
    previous_last_ts: previous?.last_ts ?? null,
    requested_window: null,
    duplicate: false,
    empty: false,
    new_rows: null,
    advanced: false,
  } : null;

  let audit = { params: input.params ?? {}, range: input.range ?? null };
  let httpStatus = null;
  let builtRequest = null;
  // A completed exchange stays reachable for the test bench when the ENGINE
  // then rejects the body (e.g. LINEAPI_EMPTY): the person still gets the
  // raw response the plant sent, not "no response body".
  let completedExchange = null;
  const auditBase = {
    call_id: callId, tool_id: tool.tool_id, line_id: lineId, purpose, run_id: runId ?? null,
    actor_user_id: input.user?.id ?? null, params_json: audit,
  };
  try {
    const request = buildRequest(contract, { params: input.params, range: input.range, now, env: input.env ?? process.env });
    builtRequest = request;
    audit = request.redacted;
    auditBase.params_json = audit;
    if (incrementalMeta && request.window) {
      incrementalMeta.requested_window = { start: new Date(request.window.start).toISOString(), end: new Date(request.window.end).toISOString() };
    }
    const ctx = {
      authorize: buildAuthorizer(input),
      timeoutMs: contract.response.timeoutMs,
      maxBytes: contract.response.maxBytes,
      fetchImpl: input.fetchImpl ?? null,
      lookup: input.policy?.lookup ?? undefined,
      tlsInsecureSkipVerify: contract.request.tlsInsecureSkipVerify,
      request,
      secretHeaders: request.secretHeaders,
    };
    const exchange = await httpExchange(request, ctx);
    completedExchange = exchange;
    httpStatus = exchange.status;
    const material = await adaptResponse(exchange, contract, ctx);
    const fetchedAt = new Date(now).toISOString();
    // A test call (nothing landed) also reports what it observed — what the
    // console test bench shows. Never attached to a real pull.
    const debug = land ? null : testDebug({ tool, callId, request, exchange, material, startedAt });

    // ── file mode: original bytes, path + size + sha256 only ──
    if (material.mode === 'file') {
      const original = safeName(material.filename, `${tool.tool_id}-${callId}.${material.ext || 'bin'}`);
      const name = `${tool.tool_id}_${original}`.slice(0, 160);
      const sha256 = createHash('sha256').update(material.bytes).digest('hex');
      const manifest = {
        schema_version: '1.0', tool_id: tool.tool_id, line_id: lineId, call_id: callId, kind: 'raw',
        mode: 'file', file_type: material.fileType, filename: name, bytes: material.bytes.length, sha256,
        content_type: material.contentType || null, http_status: exchange.status, source_url: request.redacted.url,
        final_url: material.finalUrl, fetched_at: fetchedAt, request: request.redacted,
      };
      let landed = { data_path: null, absolute_path: null, manifest_path: null, landing: null, folder: null };
      if (land) {
        // Registered like a dataset folder: a run may start on the landed file.
        const targetInfo = landingTarget(input, tool, input.user, true, callId);
        const written = writeFileLanding({ dir: targetInfo.dir, name, bytes: material.bytes, manifest });
        landed = {
          data_path: projectPath(written.finalPath),
          absolute_path: written.finalPath,
          manifest_path: projectPath(written.manifestPath),
          landing: targetInfo.kind,
          folder: targetInfo.folderName,
          run_path: targetInfo.kind === 'run' ? `00_input/data/${name}` : undefined,
        };
        keepRawEvidence({ input, tool, callId, name: material.filename, bytes: material.bytes, retention: settings.rawRetention });
      }
      registry.recordCall({
        ...auditBase, ok: true, http_status: exchange.status, duration_ms: Date.now() - startedAt,
        bytes: material.bytes.length, data_path: landed.data_path, sha256,
      });
      return {
        ok: true, code: 'OK', message: `已获取文件 ${name}（${material.fileType}，${material.bytes.length} 字节）`,
        tool_id: tool.tool_id, source_id: tool.tool_id, line_id: lineId, call_id: callId,
        request: { params: request.values, range: windowView(request.window) },
        format: 'file', kind: 'raw', file_type: material.fileType,
        in_run: landed.landing === 'run', landing: landed.landing,
        folder: landed.folder, filename: name,
        data_path: landed.data_path, absolute_path: landed.absolute_path,
        ...(landed.run_path ? { run_path: landed.run_path } : {}),
        bytes: material.bytes.length, sha256,
        rows: null, columns: null, column_names: [], time_range: null, sample_interval_s: null,
        context_path: null, manifest_path: landed.manifest_path, raw_path: null,
        validation: { ok: true, rows: null, warnings: [] }, warnings: [], stale: false,
        content_type: material.contentType || null, fetched_at: fetchedAt,
        next: landed.landing === 'run'
          ? '文件已在本次运行的 00_input/data/ 下：用数据预处理 skill 把 data_path 转成 CSV 后再分析'
          : '用 stage_to_run 把 data_path 放入 00_input，用数据预处理 skill 转成 CSV 后再分析',
        ...(land ? {} : { test: true, debug }),
      };
    }

    // ── dataset mode ──
    const dataset = prepareDataset(material, contract, { tool, keyLine: lineId, fetchedAt });
    if (dataset.empty) {
      if (incrementalMeta?.previous_last_ts) {
        incrementalMeta.duplicate = true;
        incrementalMeta.empty = true;
        incrementalMeta.new_rows = 0;
        incrementalMeta.window = incrementalMeta.requested_window;
        incrementalMeta.last_ts = incrementalMeta.previous_last_ts;
        registry.recordCall({
          ...auditBase, ok: true, http_status: exchange.status, duration_ms: Date.now() - startedAt, bytes: exchange.bytes.length, rows: 0,
        });
        return {
          ok: true, code: 'OK', empty: true, message: '窗口内没有数据行（空窗口）',
          tool_id: tool.tool_id, source_id: tool.tool_id, line_id: lineId, call_id: callId,
          request: { params: request.values, range: incrementalMeta.requested_window },
          in_run: false, landing: null, folder: null, filename: null, data_path: null, absolute_path: null,
          kind: material.kind, encoding: material.encoding, delimiter: material.delimiter,
          format: 'csv', bytes: 0, sha256: null, rows: 0, columns: dataset.header.length, column_names: dataset.header,
          time_range: null, sample_interval_s: null, context_path: null, manifest_path: null, raw_path: null,
          validation: { ok: true, rows: 0, warnings: ['empty window'] }, warnings: ['empty window'], stale: false,
          incremental: incrementalMeta,
          next: '产线在该窗口没有新数据；值守按空窗口跳过本轮',
        };
      }
      throw lineApiFail('LINEAPI_EMPTY', '产线接口返回了表头但没有数据行');
    }

    // Landing name.
    let base;
    if (filename !== undefined && filename !== null && filename !== '') {
      const name = String(filename).split(/[\\/]/).pop();
      if (!FILENAME.test(name) || name.startsWith('.') || name.includes('..')) {
        throw lineApiFail('LINEAPI_FILENAME_INVALID', 'filename must be a plain *.csv name');
      }
      base = name.replace(/\.csv$/i, '');
    } else if (dataset.profile === 'window') {
      base = `${tool.tool_id}-${windowSlug(dataset.start)}_${windowSlug(dataset.end)}`;
    } else {
      base = `${tool.tool_id}-${compactNow(now)}`;
    }

    const sha256 = createHash('sha256').update(dataset.csv).digest('hex');
    const manifest = {
      ...(dataset.manifest || {}),
      schema_version: '1.0', tool_id: tool.tool_id, line_id: lineId, call_id: callId, kind: material.kind,
      ...(dataset.profile === 'table' ? { tool_name: tool.name, sha256, rows: dataset.rows } : {}),
      profile: dataset.profile, encoding: material.encoding, delimiter: material.delimiter,
      http_status: exchange.status, source_url: request.redacted.url, final_url: material.finalUrl,
      request: request.redacted, fetched_at: fetchedAt,
    };

    let landed = { data_path: null, absolute_path: null, context_path: null, manifest_path: null, landing: null, folder: null, run_path: undefined };
    if (land) {
      const targetInfo = landingTarget(input, tool, input.user, true, callId);
      const written = writeDataset({ dir: targetInfo.dir, base, csv: dataset.csv, context: dataset.context, manifest });
      landed = {
        data_path: projectPath(written.finalPath),
        absolute_path: written.finalPath,
        context_path: dataset.context ? projectPath(written.contextPath) : null,
        manifest_path: projectPath(written.manifestPath),
        landing: targetInfo.kind,
        folder: targetInfo.folderName,
        run_path: targetInfo.kind === 'run' ? `00_input/data/${base}.csv` : undefined,
      };
      // In-run window datasets also expose the context where the analysis skills look for it.
      if (targetInfo.kind === 'run' && dataset.context && targetInfo.runDir) {
        try { writeFileSync(join(targetInfo.runDir, '00_input', 'report_context.json'), `${JSON.stringify(dataset.context, null, 2)}\n`, { mode: 0o600 }); } catch { /* the sidecar next to the CSV is still there */ }
      }
      const rawPath = keepRawEvidence({ input, tool, callId, name: material.rawName, bytes: material.rawBytes, retention: settings.rawRetention });
      landed.raw_path = rawPath ? projectPath(rawPath) : null;
    }

    // Watermark: computed from the VALIDATED window, advanced only after landing.
    if (incrementalMeta) {
      const endMs = Date.parse(dataset.end);
      const prevMs = Date.parse(incrementalMeta.previous_last_ts);
      incrementalMeta.duplicate = Number.isFinite(endMs) && Number.isFinite(prevMs) && endMs <= prevMs;
      incrementalMeta.new_rows = incrementalMeta.duplicate ? 0 : countRowsAfter(dataset.csv, dataset.timestampColumn, incrementalMeta.previous_last_ts);
      incrementalMeta.window = { from: dataset.start, to: dataset.end };
      if (!incrementalMeta.duplicate) {
        const advanced = await wmStore.advance(tool.tool_id, incrementalMeta.line_id, { lastTs: dataset.end, sha256, at: fetchedAt });
        incrementalMeta.advanced = Boolean(advanced);
        incrementalMeta.last_ts = advanced?.last_ts ?? dataset.end;
      } else {
        incrementalMeta.last_ts = incrementalMeta.previous_last_ts;
      }
    }

    const stale = Boolean(contract.dataset.staleAfterS && dataset.end
      && (now - Date.parse(dataset.end)) / 1000 > contract.dataset.staleAfterS);
    const warnings = [...(dataset.validation.warnings || []), ...(stale ? ['data is older than dataset.stale_after_s'] : [])];
    const bytes = Buffer.byteLength(dataset.csv, 'utf8');
    registry.recordCall({
      ...auditBase, ok: true, http_status: exchange.status, duration_ms: Date.now() - startedAt,
      bytes, rows: dataset.rows, data_path: landed.data_path, sha256,
    });
    logger.info(`Line API pulled: ${tool.tool_id} → ${landed.data_path ?? '(not landed)'} (${bytes} bytes, ${dataset.rows} rows, kind=${material.kind}${incrementalMeta ? `, incremental${incrementalMeta.duplicate ? ' duplicate' : ''}` : ''})`, { context: 'LineApi' });

    return {
      ok: true, code: 'OK',
      message: `拉取成功：${dataset.rows} 行 × ${dataset.header.length} 列`,
      tool_id: tool.tool_id, source_id: tool.tool_id, line_id: lineId, call_id: callId,
      request: { params: request.values, range: windowView(request.window) },
      in_run: landed.landing === 'run', landing: landed.landing,
      kind: material.kind, encoding: material.encoding, delimiter: material.delimiter,
      format: 'csv', profile: dataset.profile,
      folder: landed.folder, filename: landed.data_path ? `${base}.csv` : null,
      data_path: landed.data_path, absolute_path: landed.absolute_path,
      ...(landed.run_path ? { run_path: landed.run_path } : {}),
      bytes, sha256,
      rows: dataset.rows, columns: dataset.header.length, column_names: dataset.header,
      time_range: dataset.start ? { start: dataset.start, end: dataset.end } : null,
      sample_interval_s: dataset.sampleIntervalS ?? null,
      context_path: landed.context_path, manifest_path: landed.manifest_path, raw_path: landed.raw_path ?? null,
      validation: dataset.validation, warnings, stale,
      ...(incrementalMeta ? { incremental: incrementalMeta } : {}),
      ...(tool.line_id ? { default_line_id: tool.line_id } : {}),
      ...(contract.dataset.defaultIntent ? { default_intent: contract.dataset.defaultIntent } : {}),
      content_type: material.contentType || null, fetched_at: fetchedAt,
      ...(land ? {} : { test: true, debug }),
      // Both test calls and real pulls expose a short preview (first rows ×
      // leading columns) so an agent/user can verify the schema before reading
      // the landed CSV; the full dataset stays in data_path.
      preview: previewOf(dataset.csv, request.secrets),
      next: !land
        ? '试调用成功；正式取数请调用 fetch_window / pull'
        : landed.landing === 'run'
          ? '数据已落在本次运行的 00_input/data/ 下：把 data_path 作为分析输入（值守快筛需要 00_input/watch_window.csv 时再调用 stage_to_run）'
          : '用 stage_to_run 把 data_path 放入 00_input，再执行分析协议',
    };
  } catch (err) {
    registry.recordCall({
      ...auditBase, ok: false, code: err?.code || 'LINEAPI_CONTENT_INVALID',
      http_status: httpStatus ?? err?.details?.upstream_status ?? null,
      duration_ms: Date.now() - startedAt,
      error_message: err?.message || String(err),
    });
    // A failed test call still shows the request it attempted, the status it
    // died on and — when the plant answered with an error — that answer's
    // headers. Agent- and user-facing envelopes copy `debug` explicitly, so
    // this extra property changes nothing for the other callers.
    if (!land && err && typeof err === 'object') {
      err.debug = testDebug({
        tool, callId, request: builtRequest, startedAt,
        exchange: err.exchange ?? completedExchange,
        errorBody: err?.details?.upstream_body ?? null,
        status: httpStatus ?? err?.details?.upstream_status ?? null,
      });
    }
    throw err;
  }
}

const windowView = (window) => (window
  ? { start: new Date(window.start).toISOString(), end: new Date(window.end).toISOString(), hours: Number(window.hours.toFixed(4)) }
  : null);

/**
 * Where a landed file goes:
 *   run    → the calling run's 00_input/data (in-run agent fetch)
 *   bundle → <cache>/<callId>/  — one dataset per folder, so a run started on
 *            it can take the whole folder (CSV + sidecars) as its input
 *   cache  → <ingest_root>/ingest-<tool>-u<uid>/ (everything else)
 */
function landingTarget(input, tool, user, registerFolder, callId) {
  if (input.target?.kind === 'run' && input.target.runDir) {
    return { kind: 'run', dir: runDataDir(input.target.runDir), folderName: null, runDir: input.target.runDir };
  }
  const folderName = cacheFolderName(tool.tool_id, user);
  const root = join(ingestDataDir(), folderName);
  if (registerFolder) ensureFolder(folderName, root, user, (message) => lineApiFail('LINEAPI_FOLDER_FORBIDDEN', message));
  else mkdirSync(root, { recursive: true });
  if (input.target?.kind === 'bundle' && callId) {
    return { kind: 'bundle', dir: join(root, callId), folderName: `${folderName}/${callId}`, runDir: null };
  }
  return { kind: 'cache', dir: root, folderName, runDir: null };
}

/** Raw evidence lives only in the central cache (count-bounded), never inside a run. */
function keepRawEvidence({ input, tool, callId, name, bytes, retention }) {
  const folderName = cacheFolderName(tool.tool_id, input.user);
  return writeRaw({ dir: join(ingestDataDir(), folderName), callId, filename: name || 'response.bin', bytes, retention });
}
