// Dataset contract for online line-data ingest.
//
// One deterministic implementation for: CSV parsing, timestamp/cadence/row
// validation, optional downsampling, unit inference, and the
// `report_context.json` / `manifest.json` sidecars the analysis skills read.
// No network, no LLM, no file writes here — data-source.service owns I/O.
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { lookup as dnsLookup } from 'node:dns/promises';

export const TIMESTAMP_COLUMNS = Object.freeze(['timestamp', 'time', 'ts', '时间']);
export const RESAMPLE_METHODS = Object.freeze(['mean', 'last']);
export const MIN_ROWS_BY_INTENT = Object.freeze({
  'quick-screen': 120,
  'stability-report': 50,
  'deep-diagnosis': 50,
  'online-diagnosis': 120,
});

const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;
const UNIT_SUFFIX = /_([A-Za-z][A-Za-z0-9]*(?:_[A-Za-z0-9]+)*)$/;

function contractError(code, message, details = undefined) {
  return Object.assign(new Error(message), { code, status: 422, details });
}

/** Minimal RFC-4180-ish parser: quotes, escaped quotes, CRLF. */
export function parseCsv(text) {
  if (typeof text !== 'string' || text.length === 0) throw contractError('DATA_CSV_EMPTY', 'CSV 为空');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((value) => value !== '')) rows.push(row);
      row = [];
      continue;
    }
    field += ch;
  }
  if (quoted) throw contractError('DATA_CSV_INVALID', 'CSV 引号未闭合');
  row.push(field);
  if (row.some((value) => value !== '')) rows.push(row);
  if (rows.length < 2) throw contractError('DATA_CSV_EMPTY', 'CSV 至少需要表头和一行数据');
  const header = rows[0].map((value) => value.trim());
  if (header.some((name) => !name)) throw contractError('DATA_CSV_INVALID', 'CSV 表头存在空列名');
  if (new Set(header).size !== header.length) throw contractError('DATA_CSV_INVALID', 'CSV 表头存在重复列名');
  return { header, rows: rows.slice(1) };
}

export function parseTimestamp(value) {
  if (typeof value !== 'string' || !ISO_TS.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function inferUnits(header) {
  const units = {};
  for (const name of header) {
    const match = name.match(UNIT_SUFFIX);
    if (match) units[name] = match[1];
  }
  return units;
}

function quantile(sorted, q) {
  if (sorted.length === 0) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

export function estimateCadence(timestamps) {
  if (timestamps.length < 2) return null;
  const diffs = [];
  for (let i = 1; i < timestamps.length; i += 1) {
    const diff = timestamps[i] - timestamps[i - 1];
    if (diff <= 0) return { invalid: true, reason: 'timestamps must strictly increase' };
    diffs.push(diff);
  }
  const sorted = [...diffs].sort((a, b) => a - b);
  const median = quantile(sorted, 0.5);
  const tolerance = Math.max(1000, median * 0.1);
  const off = diffs.filter((diff) => Math.abs(diff - median) > tolerance).length;
  return {
    median_ms: median,
    sample_interval_s: Math.round((median / 1000) * 1000) / 1000,
    off_cadence: off,
    off_ratio: off / diffs.length,
    diffs,
  };
}

/**
 * @param {string} csvText
 * @param {{ intent?: string, lineId?: string, expectedCadenceS?: number,
 *   minRows?: number, maxMissingRatio?: number, strictCadence?: boolean,
 *   timestampColumn?: string }} [options]
 */
export function validateWindow(csvText, options = {}) {
  const parsed = parseCsv(csvText);
  const header = parsed.header;
  const timestampColumn = options.timestampColumn
    || header.find((name) => TIMESTAMP_COLUMNS.includes(name.toLowerCase()))
    || null;
  if (!timestampColumn) {
    throw contractError('DATA_TIMESTAMP_COLUMN_MISSING', `缺少时间列（支持 ${TIMESTAMP_COLUMNS.join('/')}）`);
  }
  const tsIndex = header.indexOf(timestampColumn);
  const signalIndexes = header.map((name, index) => ({ name, index })).filter(({ index }) => index !== tsIndex);
  if (signalIndexes.length === 0) throw contractError('DATA_SIGNAL_COLUMNS_MISSING', '至少需要一个数值信号列');

  const maxMissingRatio = Number.isFinite(options.maxMissingRatio) ? options.maxMissingRatio : 0.2;
  const timestamps = [];
  const numeric = new Map(signalIndexes.map(({ name }) => [name, []]));
  const missing = new Map(signalIndexes.map(({ name }) => [name, 0]));
  let malformed = 0;
  for (const row of parsed.rows) {
    if (row.length !== header.length) { malformed += 1; continue; }
    const ts = parseTimestamp(row[tsIndex]);
    if (ts === null) { malformed += 1; continue; }
    timestamps.push(ts);
    for (const { name, index } of signalIndexes) {
      const raw = String(row[index] ?? '').trim();
      if (raw === '') { missing.set(name, missing.get(name) + 1); numeric.get(name).push(null); continue; }
      const value = Number(raw);
      if (!Number.isFinite(value)) { malformed += 1; numeric.get(name).push(null); continue; }
      numeric.get(name).push(value);
    }
  }
  if (timestamps.length === 0) throw contractError('DATA_ROWS_INVALID', '没有可解析的数据行');
  if (malformed > 0) throw contractError('DATA_ROWS_INVALID', `${malformed} 行格式/时间戳/数值无效`, { malformed });

  const minRows = Number.isFinite(options.minRows)
    ? options.minRows
    : (MIN_ROWS_BY_INTENT[options.intent] ?? 1);
  if (timestamps.length < minRows) {
    throw contractError('DATA_TOO_FEW_ROWS', `有效行数 ${timestamps.length} < 最小值 ${minRows}`);
  }

  const cadence = estimateCadence(timestamps);
  if (cadence?.invalid) throw contractError('DATA_TIMESTAMPS_UNORDERED', '时间戳必须严格递增且无重复');
  if (cadence && Number.isFinite(options.expectedCadenceS) && options.expectedCadenceS > 0) {
    const delta = Math.abs(cadence.sample_interval_s - options.expectedCadenceS);
    if (delta > Math.max(1, options.expectedCadenceS * 0.2)) {
      throw contractError('DATA_CADENCE_MISMATCH',
        `cadence ${cadence.sample_interval_s}s 与期望 ${options.expectedCadenceS}s 不一致`, { cadence });
    }
  }
  if (cadence && options.strictCadence !== false && cadence.off_ratio > 0.2) {
    throw contractError('DATA_CADENCE_UNSTABLE', `cadence 不稳定（${Math.round(cadence.off_ratio * 100)}% 间隔偏离中位数）`, { cadence });
  }

  for (const { name } of signalIndexes) {
    const ratio = missing.get(name) / timestamps.length;
    if (ratio > maxMissingRatio) {
      throw contractError('DATA_MISSING_RATIO', `列 ${name} 缺失率 ${(ratio * 100).toFixed(1)}% 超过 ${(maxMissingRatio * 100)}%`);
    }
  }

  return {
    header, timestampColumn, timestamps, signalIndexes, numeric,
    rows: timestamps.length,
    start: new Date(timestamps[0]).toISOString(),
    end: new Date(timestamps[timestamps.length - 1]).toISOString(),
    sample_interval_s: cadence?.sample_interval_s ?? null,
    cadence_ok: !cadence || cadence.off_ratio <= 0.2,
    cadence,
    units: inferUnits(header),
    warnings: (cadence && cadence.off_ratio > 0.05 ? ['cadence has minor irregularities'] : []),
  };
}

function formatNumber(value) {
  if (!Number.isFinite(value)) return '';
  return String(Math.round(value * 1e6) / 1e6);
}

/** Downsample only. Buckets by epoch floor; `mean` or `last` per signal. */
export function resampleWindow(validated, targetSeconds, method = 'mean') {
  if (!RESAMPLE_METHODS.includes(method)) throw contractError('DATA_RESAMPLE_METHOD_INVALID', `不支持的重采样方法: ${method}`);
  const targetMs = Number(targetSeconds) * 1000;
  if (!Number.isFinite(targetMs) || targetMs <= 0) throw contractError('DATA_RESAMPLE_TARGET_INVALID', '重采样目标间隔无效');
  if (validated.sample_interval_s && targetMs < validated.sample_interval_s * 1000 * 0.9) {
    throw contractError('DATA_RESAMPLE_UPSAMPLE', '不允许上采样；目标间隔必须不小于源间隔');
  }
  const buckets = new Map();
  for (let i = 0; i < validated.timestamps.length; i += 1) {
    const bucket = Math.floor(validated.timestamps[i] / targetMs) * targetMs;
    if (!buckets.has(bucket)) buckets.set(bucket, []);
    buckets.get(bucket).push(i);
  }
  const lines = [validated.header.join(',')];
  const tsIndex = validated.header.indexOf(validated.timestampColumn);
  const columns = [];
  for (const [bucket, indexes] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    const row = new Array(validated.header.length).fill('');
    row[tsIndex] = new Date(bucket).toISOString();
    for (const { name, index } of validated.signalIndexes) {
      const values = indexes.map((i) => validated.numeric.get(name)[i]).filter((v) => Number.isFinite(v));
      if (!values.length) continue;
      row[index] = method === 'last' ? formatNumber(values[values.length - 1]) : formatNumber(values.reduce((a, b) => a + b, 0) / values.length);
    }
    lines.push(row.join(','));
    columns.push(bucket);
  }
  return { csv: `${lines.join('\n')}\n`, rows: columns.length, target_interval_s: targetSeconds, method };
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * Validate, optionally resample, and build the sidecars. Returns the CSV text
 * that should be written plus context/manifest objects.
 */
export function normalizeWindow(csvText, options = {}) {
  let validated = validateWindow(csvText, options);
  let outputCsv = csvText;
  let resample = null;
  if (options.resampleToS && validated.sample_interval_s) {
    const target = Number(options.resampleToS);
    if (target < validated.sample_interval_s * 0.9) {
      throw contractError('DATA_RESAMPLE_UPSAMPLE', '不允许上采样；目标间隔必须不小于源间隔');
    }
    if (target > validated.sample_interval_s * 1.05) {
      const resampled = resampleWindow(validated, target, options.resampleMethod || 'mean');
      outputCsv = resampled.csv;
      resample = {
        method: resampled.method,
        source_interval_s: validated.sample_interval_s,
        target_interval_s: resampled.target_interval_s,
      };
      validated = validateWindow(outputCsv, { ...options, expectedCadenceS: resampled.target_interval_s, strictCadence: true });
    }
  }
  const hash = sha256(outputCsv);
  const units = { ...validated.units, ...(options.units && typeof options.units === 'object' ? options.units : {}) };
  const context = {
    schema_version: '1.0',
    line_id: options.lineId ?? null,
    product: options.product ?? null,
    window: {
      from: validated.start,
      to: validated.end,
      timezone: options.timezone || 'UTC',
    },
    sample_interval_s: validated.sample_interval_s,
    units,
    spec_limits: options.specLimits && typeof options.specLimits === 'object' ? options.specLimits : {},
    weights: options.weights && typeof options.weights === 'object' ? options.weights : {},
    source: {
      source_id: options.sourceId ?? null,
      fetched_at: options.fetchedAt || new Date().toISOString(),
      sha256: hash,
    },
    ...(resample ? { resample } : {}),
  };
  const manifest = {
    schema_version: '1.0',
    source_id: options.sourceId ?? null,
    line_id: options.lineId ?? null,
    filename: options.filename ?? null,
    bytes: Buffer.byteLength(outputCsv, 'utf8'),
    sha256: hash,
    rows: validated.rows,
    columns: validated.header,
    timestamp_column: validated.timestampColumn,
    sample_interval_s: validated.sample_interval_s,
    start: validated.start,
    end: validated.end,
    cadence_ok: validated.cadence_ok,
    warnings: validated.warnings,
  };
  return {
    csv: outputCsv,
    context,
    manifest,
    validation: {
      ok: true, rows: validated.rows, columns: validated.header,
      sample_interval_s: validated.sample_interval_s,
      start: validated.start, end: validated.end,
      cadence_ok: validated.cadence_ok, warnings: validated.warnings,
    },
  };
}

// ── SSRF guard: http(s) only; reject localhost/loopback/private/reserved ──

const PRIVATE_V4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function ipv4ToInt(ip) {
  return ip.split('.').reduce((n, part) => ((n << 8) | Number(part)) >>> 0, 0);
}

function inV4Range(ip, base, bits) {
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToInt(ip) & mask) === (ipv4ToInt(base) & mask);
}

export function isPrivateAddress(address) {
  const family = isIP(address);
  if (family === 4) return PRIVATE_V4.some(([base, bits]) => inV4Range(address, base, bits));
  if (family !== 6) return true;
  const ip = address.toLowerCase();
  if (ip === '::' || ip === '::1') return true;
  if (ip.startsWith('fe8') || ip.startsWith('fe9') || ip.startsWith('fea') || ip.startsWith('feb')) return true;
  if (ip.startsWith('fc') || ip.startsWith('fd')) return true;
  if (ip.startsWith('::ffff:')) {
    const v4 = ip.slice(7);
    return isIP(v4) === 4 ? isPrivateAddress(v4) : true;
  }
  return false;
}

/**
 * @param {string|URL} input
 * @param {{ lookup?: Function }} [options] DNS lookup injection for tests.
 */
export async function assertPublicHttpUrl(input, options = {}) {
  let url;
  try { url = input instanceof URL ? input : new URL(String(input)); } catch {
    throw Object.assign(new Error('URL 无效'), { code: 'DATA_SOURCE_URL_INVALID', status: 500 });
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw Object.assign(new Error('仅支持 http/https'), { code: 'DATA_SOURCE_URL_INVALID', status: 500 });
  }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost')) {
    throw Object.assign(new Error('不允许 localhost/回环地址'), { code: 'DATA_SOURCE_SSRF_BLOCKED', status: 400 });
  }
  if (isIP(host)) {
    if (isPrivateAddress(host)) {
      throw Object.assign(new Error('不允许私有/保留地址'), { code: 'DATA_SOURCE_SSRF_BLOCKED', status: 400 });
    }
    return;
  }
  const resolver = options.lookup || dnsLookup;
  let addresses;
  try {
    addresses = await resolver(host, { all: true, verbatim: true });
  } catch {
    throw Object.assign(new Error('数据源域名解析失败'), { code: 'DATA_SOURCE_DNS_FAILED', status: 502 });
  }
  if (!Array.isArray(addresses) || addresses.length === 0) {
    throw Object.assign(new Error('数据源域名无解析结果'), { code: 'DATA_SOURCE_DNS_FAILED', status: 502 });
  }
  for (const entry of addresses) {
    const address = typeof entry === 'string' ? entry : entry?.address;
    if (!address || isPrivateAddress(address)) {
      throw Object.assign(new Error('数据源解析到私有/保留地址'), { code: 'DATA_SOURCE_SSRF_BLOCKED', status: 400 });
    }
  }
}
