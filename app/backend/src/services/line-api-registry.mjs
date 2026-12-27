// Line-API registry — the merged, read-time view of everything that can be
// pulled as a named source:
//   legacy YAML sources   (old syntax, no `request` key)
//   file-managed tools    (new YAML syntax with `request`)
//   UI-managed tools      (rows in `line_api_tools`)
// `tool_id == source_id`. A file entry wins on an id collision; nothing is ever
// copied between the two stores, so the YAML file stays the single source for
// what it declares. This module has no pull logic (the engine imports it).
import { randomUUID } from 'node:crypto';
import { config } from '../../../../config/loader.mjs';
import { db } from '../db/database.mjs';
import logger from '../utils/logger.mjs';
import {
  validateToolSpec, contractFingerprint, contractToSpec, describeTool, describeAuthState, SOURCE_ID,
} from './line-api/contract.mjs';
import { lineApiSettings } from './line-api/settings.mjs';

const CONTRACT_KEYS = ['request', 'params', 'time_range', 'response', 'dataset'];

/** Raw `integrations.data_sources` entries (legacy and new syntax alike). */
export function sourceEntries() {
  const raw = config.integrations?.data_sources;
  return Object.entries(raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {})
    .filter(([id, entry]) => SOURCE_ID.test(id) && entry && typeof entry === 'object' && !Array.isArray(entry));
}

/** New-syntax YAML entries (they carry a `request` key) → validated file-managed tools. */
export function fileTools() {
  const settings = lineApiSettings();
  const tools = [];
  const errors = [];
  for (const [id, raw] of sourceEntries()) {
    if (!Object.hasOwn(raw, 'request')) continue;
    try {
      const spec = Object.fromEntries(CONTRACT_KEYS.filter((key) => raw[key] !== undefined).map((key) => [key, raw[key]]));
      Object.assign(spec, {
        tool_id: id,
        name: raw.name || id,
        description: raw.description || raw.name || id,
        enabled: raw.enabled !== false,
      });
      const { tool, contract } = validateToolSpec(spec, { ...settings, managed: 'file' });
      tools.push({
        ...tool,
        line_id: raw.line_id || raw.default_line_id || null,
        managed: 'file',
        contract,
        fingerprint: contractFingerprint(contract),
        created_at: null,
        updated_at: null,
      });
    } catch (err) {
      // A broken file entry must never take the backend down: skip it and
      // surface the reason through health.
      errors.push({ tool_id: id, message: err.message, issues: err.details?.issues || null });
      logger.error(`Line API file tool "${id}" is invalid and was skipped: ${err.message}`, { context: 'LineApi' });
    }
  }
  return tools;
}

let prepared = null;
function st() {
  if (!prepared) {
    prepared = {
      list: db.prepare('SELECT * FROM line_api_tools ORDER BY created_at'),
      byId: db.prepare('SELECT * FROM line_api_tools WHERE tool_id = ?'),
      insert: db.prepare(`INSERT INTO line_api_tools
        (tool_id, line_id, name, description, enabled, contract_json, contract_fp, created_by, created_at, updated_at)
        VALUES (@tool_id, @line_id, @name, @description, @enabled, @contract_json, @contract_fp, @created_by, datetime('now'), datetime('now'))`),
      update: db.prepare(`UPDATE line_api_tools SET name=@name, description=@description, enabled=@enabled,
        contract_json=@contract_json, contract_fp=@contract_fp, updated_at=datetime('now') WHERE tool_id=@tool_id`),
      remove: db.prepare('DELETE FROM line_api_tools WHERE tool_id = ?'),
      insertCall: db.prepare(`INSERT INTO line_api_calls
        (call_id, tool_id, line_id, purpose, run_id, actor_user_id, params_json, ok, code, http_status, duration_ms,
         bytes, rows, data_path, sha256, error_message, created_at)
        VALUES (@call_id, @tool_id, @line_id, @purpose, @run_id, @actor_user_id, @params_json, @ok, @code, @http_status,
         @duration_ms, @bytes, @rows, @data_path, @sha256, @error_message, datetime('now'))`),
      listCalls: db.prepare('SELECT * FROM line_api_calls WHERE tool_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?'),
      lastCall: db.prepare('SELECT ok, code, created_at FROM line_api_calls WHERE tool_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1'),
      callsSince: db.prepare(`SELECT COUNT(*) AS total, SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS failed
        FROM line_api_calls WHERE created_at >= datetime('now', ?)`),
      deleteCallsBefore: db.prepare('DELETE FROM line_api_calls WHERE created_at < ?'),
      attachRun: db.prepare('UPDATE line_api_calls SET run_id = ? WHERE call_id = ?'),
      resetWatermarks: db.prepare('DELETE FROM source_watermarks WHERE source_id = ?'),
    };
  }
  return prepared;
}

/** The v19 tables may be missing before the migration ran in THIS process. */
function safe(fn, fallback) {
  try { return fn(st()); } catch (err) {
    if (!/no such table/i.test(String(err.message))) throw err;
    return fallback;
  }
}

function rowToTool(row) {
  let contract;
  try { contract = JSON.parse(row.contract_json); } catch { return null; }
  return {
    tool_id: row.tool_id,
    line_id: row.line_id,
    name: row.name,
    description: row.description,
    enabled: row.enabled === 1,
    managed: 'ui',
    contract,
    fingerprint: row.contract_fp || contractFingerprint(contract),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function dbTools() {
  return safe((s) => s.list.all().map(rowToTool).filter(Boolean), []);
}

export function dbTool(toolId) {
  return safe((s) => rowToTool(s.byId.get(String(toolId || ''))), null);
}

/** File tools first; a UI tool whose id collides with a file or legacy entry is shadowed. */
export function allTools() {
  const taken = new Set(sourceEntries().map(([id]) => id));
  const file = fileTools();
  for (const tool of file) taken.add(tool.tool_id);
  const ui = dbTools().filter((tool) => {
    if (!taken.has(tool.tool_id)) return true;
    logger.warn(`Line API tool "${tool.tool_id}" exists both as a file source and in the registry; the file source wins`, { context: 'LineApi' });
    return false;
  });
  return [...file, ...ui];
}

export function findTool(toolId) {
  return allTools().find((tool) => tool.tool_id === toolId) || null;
}

/** REST-safe list view — metadata only, never a credential value. */
export function toolListView(tool, { withContract = false } = {}) {
  const { contract } = tool;
  const described = describeTool(tool);
  const last = safe((s) => s.lastCall.get(tool.tool_id), null);
  return {
    tool_id: tool.tool_id,
    line_id: tool.line_id,
    name: tool.name,
    description: tool.description,
    enabled: tool.enabled !== false,
    auto_default: tool.enabled !== false && Boolean(tool.line_id)
      && contract.response.mode !== 'file'
      && contract.dataset.profile === 'window'
      && !contract.params.some((param) => param.required),
    managed: tool.managed,
    method: contract.request.method,
    url: contract.request.url,
    auth_type: contract.request.auth.type,
    response_mode: contract.response.mode,
    response_kind: contract.response.kind,
    profile: contract.response.mode === 'file' ? 'file' : contract.dataset.profile,
    params: described.params,
    time_range: described.time_range || null,
    // The calling standard as the Agent reads it (list_sources): what it must
    // pass, what is fixed on the tool, what the window fills, and a call example.
    agent_params: described.agent_params,
    required_params: described.required_params,
    fixed: described.fixed,
    auto: described.auto,
    body_encoding: described.body_encoding,
    call: described.call,
    default_intent: contract.dataset.defaultIntent,
    sample_interval_s: contract.dataset.sampleIntervalS,
    auth_state: describeAuthState(contract),
    last_call: last ? { ok: last.ok === 1, code: last.code, created_at: last.created_at } : null,
    created_at: tool.created_at,
    updated_at: tool.updated_at,
    // `contract` is the normalized form the engine runs; `spec` is the same
    // definition in the snake_case shape the editor form reads and writes.
    ...(withContract ? { contract, spec: contractToSpec(contract), fingerprint: tool.fingerprint } : {}),
  };
}

export function insertTool({ tool, lineId, contract, fingerprint, createdBy }) {
  const s = st();
  s.insert.run({
    tool_id: tool.tool_id,
    line_id: lineId,
    name: tool.name,
    description: tool.description,
    enabled: tool.enabled ? 1 : 0,
    contract_json: JSON.stringify(contract),
    contract_fp: fingerprint,
    created_by: createdBy ?? null,
  });
  return dbTool(tool.tool_id);
}

export function updateToolRow(toolId, { tool, contract, fingerprint }) {
  st().update.run({
    tool_id: toolId,
    name: tool.name,
    description: tool.description,
    enabled: tool.enabled ? 1 : 0,
    contract_json: JSON.stringify(contract),
    contract_fp: fingerprint,
  });
  return dbTool(toolId);
}

export function removeTool(toolId) {
  st().remove.run(toolId);
}

export function resetWatermarks(toolId) {
  safe((s) => s.resetWatermarks.run(toolId), undefined);
}

/** One audit row per call — failures and test calls included. Never throws into the pull path. */
export function recordCall({ call_id = null, tool_id, line_id, purpose, run_id = null, actor_user_id = null, params_json, ok, code = null,
  http_status = null, duration_ms = null, bytes = null, rows = null, data_path = null, sha256 = null, error_message = null }) {
  const id = call_id || `c_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
  try {
    st().insertCall.run({
      call_id: id, tool_id, line_id, purpose, run_id, actor_user_id,
      params_json: typeof params_json === 'string' ? params_json.slice(0, 4000) : JSON.stringify(params_json ?? {}),
      ok: ok ? 1 : 0, code, http_status, duration_ms, bytes, rows, data_path, sha256, error_message: error_message ? String(error_message).slice(0, 500) : null,
    });
  } catch (err) {
    logger.warn(`Line API call not audited: ${err.message}`, { context: 'LineApi' });
  }
  return id;
}

export function listCalls(toolId, limit = 50) {
  return safe((s) => s.listCalls.all(String(toolId || ''), Math.min(Math.max(Number(limit) || 50, 1), 200)), []);
}

/**
 * Attach the run created from a pre-pull to its audit row. A pull happens
 * before the run exists, so the audit row starts with run_id NULL; once the
 * run is created the caller backfills it here (prepull / schedule / watch).
 */
export function attachRun(callId, runId) {
  if (!callId || !runId) return false;
  return safe((s) => s.attachRun.run(String(runId), String(callId)).changes > 0, false);
}

export function auditCleanup(retentionDays, now = new Date()) {
  if (!(retentionDays > 0)) return 0;
  const cutoff = new Date(now.getTime() - retentionDays * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
  return safe((s) => s.deleteCallsBefore.run(cutoff).changes, 0);
}

export function callsHealth() {
  return safe((s) => {
    const row = s.callsSince.get('-1 day');
    return { total: row?.total ?? 0, failed: row?.failed ?? 0 };
  }, { total: 0, failed: 0 });
}

export { contractFingerprint };
