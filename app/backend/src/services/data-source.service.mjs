// Data-source pull — server-side fetch from a CONFIGURED production-line API
// into a managed data folder, so an online caller can go
//   pull(source) → data_path → /v1/analyze(dataPath, lineId, knowledgePolicy)
// without handing the service an arbitrary URL.
//
// Security boundaries (all deliberate):
//   - Only named sources from `config.integrations.data_sources` — the caller
//     supplies a source id, never a URL (no SSRF surface).
//   - http/https only; a redirect may not leave the configured host.
//   - Byte cap while streaming; timeout; content-type must look textual/CSV.
//   - The file lands under DATA_DIR/<ingest-folder>/<sanitized>.csv and the
//     folder row belongs to the calling user (line-bound runs re-check it).
import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { config, PROJECT_ROOT } from '../../../../config/loader.mjs';
import { db, stmts } from '../db/database.mjs';
import logger from '../utils/logger.mjs';
import { assertPublicHttpUrl, normalizeWindow } from './dataset-spec.service.mjs';

const SOURCE_ID = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const PARAM_KEY = /^[A-Za-z0-9_.-]{1,40}$/;
const FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.csv$/;
const MAX_PARAMS = 20;

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

function sourcesConfig() {
  const raw = config.integrations?.data_sources;
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function dataDir() {
  const configured = config.integrations?.ingest_root || config.data?.dir || 'data';
  const root = isAbsolute(configured) ? configured : join(PROJECT_ROOT, configured);
  const rel = relative(PROJECT_ROOT, root);
  if (rel.startsWith('..') || rel === '') {
    throw fail(500, 'DATA_SOURCE_CONFIG_INVALID', 'ingest_root 必须在项目目录内');
  }
  return root;
}

/** Project-relative path when possible, otherwise the managed absolute path. */
function projectPath(abs) {
  const rel = relative(PROJECT_ROOT, abs);
  return rel.startsWith('..') ? abs : rel.replace(/\\/g, '/');
}

/** Public metadata only — never URLs, headers or secrets. */
export function listDataSources() {
  return Object.entries(sourcesConfig()).map(([id, source]) => ({
    source_id: id,
    format: source?.format || 'csv',
    max_bytes: Number(source?.max_bytes) > 0 ? Number(source.max_bytes) : 20 * 1024 * 1024,
    default_line_id: source?.default_line_id || null,
    default_intent: source?.default_intent || null,
    sample_interval_s: Number(source?.sample_interval_s) > 0 ? Number(source.sample_interval_s) : null,
    resample_to_s: Number(source?.resample_to_s) > 0 ? Number(source.resample_to_s) : null,
  })).filter((entry) => SOURCE_ID.test(entry.source_id));
}

function resolveSource(sourceId) {
  if (typeof sourceId !== 'string' || !SOURCE_ID.test(sourceId)) {
    throw fail(400, 'DATA_SOURCE_ID_INVALID', 'sourceId must match [a-z0-9][a-z0-9_-]{1,40}');
  }
  const source = sourcesConfig()[sourceId];
  if (!source || typeof source !== 'object') {
    throw fail(404, 'DATA_SOURCE_UNKNOWN', `未配置数据源: ${sourceId}`);
  }
  if (source.enabled === false) throw fail(403, 'DATA_SOURCE_DISABLED', `数据源已停用: ${sourceId}`);
  let url;
  try { url = new URL(String(source.url || '')); } catch { throw fail(500, 'DATA_SOURCE_CONFIG_INVALID', `数据源 URL 无效: ${sourceId}`); }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw fail(500, 'DATA_SOURCE_CONFIG_INVALID', `数据源仅支持 http/https: ${sourceId}`);
  }
  const method = String(source.method || 'GET').toUpperCase();
  if (!['GET', 'POST'].includes(method)) throw fail(500, 'DATA_SOURCE_CONFIG_INVALID', `数据源 method 仅支持 GET/POST: ${sourceId}`);
  return {
    id: sourceId,
    url,
    method,
    format: String(source.format || 'csv').toLowerCase(),
    headers: source.headers && typeof source.headers === 'object' && !Array.isArray(source.headers) ? source.headers : {},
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
    units: source.units && typeof source.units === 'object' && !Array.isArray(source.units) ? source.units : undefined,
    specLimits: source.spec_limits && typeof source.spec_limits === 'object' && !Array.isArray(source.spec_limits) ? source.spec_limits : undefined,
    weights: source.weights && typeof source.weights === 'object' && !Array.isArray(source.weights) ? source.weights : undefined,
    product: source.product || null,
    timezone: source.timezone || 'UTC',
  };
}

function validateParams(params) {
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

function safeFilename(source, requested) {
  if (requested === undefined || requested === null || requested === '') {
    return `${source.id}-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
  }
  const name = basename(String(requested));
  if (!FILENAME.test(name) || name.startsWith('.') || name.includes('..')) {
    throw fail(400, 'DATA_SOURCE_FILENAME_INVALID', 'filename must be a plain *.csv name');
  }
  return name;
}

function folderNameFor(sourceId, user) {
  const uid = user?.id ?? 'anon';
  return `ingest-${sourceId}-u${uid}`;
}

function ensureFolder(folderName, folderPath, user) {
  const ensure = db.transaction(() => {
    const row = stmts.getFolderByName.get(folderName);
    if (row) {
      const owner = row.owner_user_id;
      if (owner != null && user?.id != null && Number(owner) !== Number(user.id) && user.role !== 'admin') {
        throw fail(403, 'DATA_SOURCE_FOLDER_FORBIDDEN', '目标目录归属其他用户');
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

async function readCapped(res, maxBytes) {
  if (!res.body) throw fail(502, 'DATA_SOURCE_FETCH_FAILED', '响应没有正文');
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      try { await reader.cancel(); } catch { /* already gone */ }
      throw fail(413, 'DATA_SOURCE_TOO_LARGE', `数据超过上限 ${maxBytes} 字节`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * @param {{ user: object, sourceId: string, params?: object, filename?: string,
 *   urlGuard?: Function, fetchImpl?: Function }} input
 * @returns {Promise<{source_id, folder, filename, data_path, absolute_path, bytes, sha256,
 *   content_type, fetched_at, default_line_id, default_intent, validation,
 *   context_path, manifest_path}>}
 */
export async function pullDataSource({
  user, sourceId, params, filename,
  urlGuard = assertPublicHttpUrl, fetchImpl = fetch,
}) {
  const source = resolveSource(sourceId);
  if (source.format !== 'csv') throw fail(500, 'DATA_SOURCE_CONFIG_INVALID', 'only format=csv is supported');
  const query = validateParams(params);
  const name = safeFilename(source, filename);

  const target = new URL(source.url);
  let body;
  if (source.method === 'GET') {
    for (const [key, value] of Object.entries(query)) target.searchParams.set(key, String(value));
  } else {
    body = JSON.stringify(query);
  }

  // Named source is the only URL the caller can reach; still validate the
  // configured target so a misconfigured source cannot hit loopback/private.
  await urlGuard(target);

  let res;
  try {
    res = await fetchImpl(target, {
      method: source.method,
      headers: {
        Accept: 'text/csv, text/plain;q=0.9, application/octet-stream;q=0.5',
        ...(source.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
        ...source.headers,
      },
      ...(body !== undefined ? { body } : {}),
      redirect: 'follow',
      signal: AbortSignal.timeout(source.timeoutMs),
    });
  } catch (err) {
    throw fail(502, 'DATA_SOURCE_FETCH_FAILED', `拉取失败: ${err.message}`);
  }

  // A redirect must not move the fetch to another host (SSRF pivot).
  try {
    const final = new URL(res.url);
    if (final.host !== source.url.host) {
      throw fail(502, 'DATA_SOURCE_REDIRECT_BLOCKED', '数据源重定向到其他主机，已拒绝');
    }
  } catch (err) {
    if (err.code) throw err;
    throw fail(502, 'DATA_SOURCE_FETCH_FAILED', '无法解析最终响应地址');
  }
  if (!res.ok) throw fail(502, 'DATA_SOURCE_FETCH_FAILED', `数据源返回 HTTP ${res.status}`);

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  const textual = /^(text\/csv|text\/plain|application\/csv|application\/octet-stream)(;|$)/.test(contentType)
    || contentType === '';
  if (!textual) {
    try { await res.body?.cancel(); } catch { /* already gone */ }
    throw fail(415, 'DATA_SOURCE_CONTENT_INVALID', `数据源返回了非 CSV 内容: ${contentType}`);
  }

  const bytes = await readCapped(res, source.maxBytes);
  const text = bytes.toString('utf8');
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

  const folderName = folderNameFor(source.id, user);
  const folderPath = join(dataDir(), folderName);
  ensureFolder(folderName, folderPath, user);

  const tempPath = join(folderPath, `.tmp-${process.pid}-${Date.now()}.csv`);
  const finalPath = join(folderPath, name);
  const contextPath = join(folderPath, `${name.replace(/\.csv$/i, '')}.report_context.json`);
  const manifestPath = join(folderPath, `${name.replace(/\.csv$/i, '')}.manifest.json`);
  try {
    writeFileSync(tempPath, normalized.csv, { mode: 0o600 });
    renameSync(tempPath, finalPath);
    writeFileSync(contextPath, `${JSON.stringify(normalized.context, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(manifestPath, `${JSON.stringify(normalized.manifest, null, 2)}\n`, { mode: 0o600 });
  } catch (err) {
    rmSync(tempPath, { force: true });
    throw fail(500, 'DATA_SOURCE_WRITE_FAILED', `写入失败: ${err.message}`);
  }

  const sha256 = createHash('sha256').update(normalized.csv).digest('hex');
  const dataPath = projectPath(finalPath);
  logger.info(`Data source pulled: ${source.id} → ${dataPath} (${normalized.manifest.bytes} bytes, ${normalized.manifest.rows} rows, sha256=${sha256.slice(0, 12)}…)`, { context: 'DataSource' });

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
    ...(source.defaultLineId ? { default_line_id: source.defaultLineId } : {}),
    ...(source.defaultIntent ? { default_intent: source.defaultIntent } : {}),
  };
}
