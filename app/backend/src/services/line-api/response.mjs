// Response handling — turn whatever the plant API returned (a CSV body, a
// GBK export, a JSON envelope with records / columns / a file address, or a
// raw binary file) into either a normalized UTF-8 comma CSV or the original
// bytes. `kind: auto` detects the shape; nothing here performs I/O.
import { lineApiFail } from './errors.mjs';
import { parseInstant, timeZoneOffsetMs } from './request.mjs';

const DELIMITERS = [',', ';', '\t', '|'];
const TIMESTAMP_NAMES = ['timestamp', 'time', 'ts', '时间'];
const CSV_TYPES = /^(text\/csv|application\/csv|text\/plain|application\/octet-stream)\b/i;
const JSON_TYPES = /^application\/([\w.]+\+)?json\b/i;

function invalid(message, details) {
  return lineApiFail('LINEAPI_CONTENT_INVALID', message, details);
}

/** Decode bytes to text. `auto` = strict UTF-8 first, GB18030 fallback (covers GBK / GB2312). */
export function decodeBytes(bytes, encoding = 'auto') {
  let buf = bytes;
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) buf = buf.subarray(3);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(buf.subarray(2)), encoding: 'utf-16le' };
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(buf.subarray(2)), encoding: 'utf-16be' };
  }
  if (encoding === 'gbk' || encoding === 'gb18030') {
    return { text: new TextDecoder('gb18030').decode(buf), encoding: 'gb18030' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(buf), encoding: 'utf-8' };
  } catch (err) {
    if (encoding === 'utf-8' || encoding === 'auto') {
      if (encoding === 'utf-8') throw invalid('响应不是合法的 UTF-8 文本');
      try { return { text: new TextDecoder('gb18030').decode(buf), encoding: 'gb18030' }; } catch { throw invalid('响应无法按 UTF-8 或 GBK 解码'); }
    }
    throw err;
  }
}

/** Text vs binary: NUL bytes or a high control-character ratio mean binary. */
export function looksBinary(bytes) {
  const sample = bytes.subarray(0, 4096);
  if (!sample.length) return false;
  let control = 0;
  for (const byte of sample) {
    if (byte === 0) return true;
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0d) control += 1;
  }
  return control / sample.length > 0.1;
}

/** Magic-byte sniff for the file types the pipeline can hand to a preprocessor. */
export function sniffBinaryType(bytes, { contentType = '', filename = '' } = {}) {
  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
    const xlsx = /spreadsheetml|\.xlsx$/i.test(`${contentType} ${filename}`);
    return { type: xlsx ? 'xlsx' : 'zip', ext: xlsx ? 'xlsx' : 'zip' };
  }
  if (bytes.subarray(0, 5).toString('latin1') === '%PDF-') return { type: 'pdf', ext: 'pdf' };
  if (bytes.length >= 8 && bytes.subarray(0, 6).toString('latin1') === '\xd0\xcf\x11\xe0\xa1\xb1') return { type: 'xls', ext: 'xls' };
  return null;
}

export function looksLikeHtml(text) {
  return /^\s*(<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]|<\?xml\s)/i.test(text);
}

export function looksLikeJson(text) {
  const head = text.trimStart().charAt(0);
  return head === '{' || head === '[';
}

export function splitLines(text) {
  const lines = text.split(/\r\n|\n|\r/);
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
  return lines;
}

function countFields(line, delimiter) {
  let count = 0;
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') i += 1; else quoted = !quoted;
    } else if (ch === delimiter && !quoted) count += 1;
  }
  return count + 1;
}

/** Pick the delimiter whose field count is stable across the first lines. */
export function sniffDelimiter(lines) {
  const sample = lines.slice(0, 6).filter((line) => line.trim() !== '');
  if (!sample.length) return ',';
  let best = { delimiter: ',', score: -1 };
  for (const delimiter of DELIMITERS) {
    const counts = sample.map((line) => countFields(line, delimiter));
    if (counts[0] < 2) continue;
    const stable = counts.filter((count) => count === counts[0]).length;
    const score = stable * 1000 + counts[0];
    if (score > best.score) best = { delimiter, score };
  }
  return best.delimiter;
}

/** RFC 4180-ish parser with a configurable delimiter. Keeps ragged rows for the caller to judge. */
export function parseDelimited(text, delimiter = ',') {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === delimiter) { row.push(field); field = ''; continue; }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((value) => value.trim() !== '')) rows.push(row);
      row = [];
      continue;
    }
    field += ch;
  }
  if (quoted) throw invalid('CSV 引号未闭合');
  row.push(field);
  if (row.some((value) => value.trim() !== '')) rows.push(row);
  return rows;
}

function csvField(value) {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** Serialize a table to a comma CSV (header first, LF line endings). */
export function toCsv(header, rows) {
  return `${header.map(csvField).join(',')}\n${rows.map((row) => row.map(csvField).join(',')).join('\n')}\n`;
}

/**
 * Text → table with the contract's layout rules: skip leading note lines
 * (`header_row`), drop trailing summary lines (`skip_footer_rows`), apply
 * `column_map`, and normalize the time column to ISO 8601 (UTC).
 */
export function csvTextToTable(text, contract) {
  const { response, dataset } = contract;
  const lines = splitLines(text);
  const start = Math.max(0, (response.headerRow || 1) - 1);
  const end = Math.max(start, lines.length - (response.skipFooterRows || 0));
  const body = lines.slice(start, end);
  if (!body.length) throw invalid('CSV 没有内容');
  const delimiter = response.delimiter === 'auto' ? sniffDelimiter(body) : (response.delimiter === '\\t' ? '\t' : response.delimiter);
  const parsed = parseDelimited(body.join('\n'), delimiter);
  if (!parsed.length) throw invalid('CSV 没有内容');
  let header = parsed[0].map((name) => name.replace(/\u00a0/g, ' ').trim());
  const mapped = header.map((name) => response.columnMap[name] || name);
  if (mapped.some((name) => !name)) throw invalid('表头存在空列名');
  if (new Set(mapped).size !== mapped.length) throw invalid('表头存在重复列名');
  header = mapped;
  let rows = parsed.slice(1);
  if (dataset.profile === 'window' || response.timeColumn) {
    const normalized = normalizeTimeColumn(header, rows, response.timeColumn, response.timeFormat, dataset.timezone);
    header = normalized.header;
    rows = normalized.rows;
  }
  return { header, rows, delimiter, rawRows: parsed.length - 1, skippedLeadingLines: start, skippedTrailingLines: lines.length - end };
}

export function parseWithTimeFormat(value, format, timeZone) {
  const pattern = String(format).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/YYYY/g, '(?<year>\\d{4})')
    .replace(/SSS/g, '(?<ms>\\d{3})')
    .replace(/MM/g, '(?<month>\\d{1,2})')
    .replace(/DD|dd/g, '(?<day>\\d{1,2})')
    .replace(/HH/g, '(?<hour>\\d{1,2})')
    .replace(/mm/g, '(?<minute>\\d{1,2})')
    .replace(/ss/g, '(?<second>\\d{1,2})');
  const match = new RegExp(`^${pattern}$`).exec(String(value).trim());
  if (!match?.groups?.year) return null;
  const g = match.groups;
  const asUTC = Date.UTC(Number(g.year), Number(g.month || 1) - 1, Number(g.day || 1),
    Number(g.hour || 0), Number(g.minute || 0), Number(g.second || 0), Number((g.ms || '').padEnd(3, '0') || 0));
  if (Number.isNaN(asUTC)) return null;
  return asUTC - timeZoneOffsetMs(new Date(asUTC), timeZone);
}

function parseCell(value, timeFormat, timeZone) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  return timeFormat ? (parseWithTimeFormat(text, timeFormat, timeZone) ?? parseInstant(text, timeZone)) : parseInstant(text, timeZone);
}

/** ISO-8601 (UTC) timestamps in the time column so every downstream check agrees on one shape. */
export function normalizeTimeColumn(header, rows, timeColumn, timeFormat, timeZone) {
  const lower = header.map((name) => name.toLowerCase());
  const index = timeColumn ? lower.indexOf(timeColumn.toLowerCase())
    : lower.findIndex((name) => TIMESTAMP_NAMES.includes(name));
  if (index < 0) return { header, rows };
  const nextRows = rows.map((row) => {
    if (row.length !== header.length) return row;
    const ms = parseCell(row[index], timeFormat, timeZone);
    return ms === null ? row : row.map((cell, at) => (at === index ? new Date(ms).toISOString() : cell));
  });
  return { header, rows: nextRows };
}

/** Dot path lookup (`data.records.0.id`); arrays are indexed numerically. */
export function getPath(value, path) {
  if (!path) return value;
  let current = value;
  for (const key of String(path).split('.')) {
    if (current === null || current === undefined) return undefined;
    if (Array.isArray(current)) current = current[Number(key)];
    else current = current[key];
  }
  return current;
}

const FAILURE_VALUES = new Set(['false', 'fail', 'failed', 'error', 'failure']);

export function isFailureValue(value) {
  if (value === false) return true;
  return typeof value === 'string' && FAILURE_VALUES.has(value.trim().toLowerCase());
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Array of objects → table. Column order = first appearance; nested values are JSON-encoded. */
export function recordsToTable(records) {
  const header = [];
  const seen = new Set();
  for (const record of records) {
    for (const key of Object.keys(isRecord(record) ? record : { value: record })) {
      if (!seen.has(key)) { seen.add(key); header.push(key); }
    }
  }
  const rows = records.map((record) => header.map((key) => (isRecord(record) ? record[key] ?? '' : record)));
  return { header, rows };
}

/** `{ col: [v1, v2, …], … }` → table; every column must have the same length. */
export function columnsToTable(columns) {
  const header = Object.keys(columns);
  if (!header.length) return { header, rows: [] };
  const length = columns[header[0]].length;
  for (const key of header) {
    if (!Array.isArray(columns[key]) || columns[key].length !== length) {
      throw invalid('列式 JSON 的各列长度不一致', { column: key });
    }
  }
  const rows = Array.from({ length }, (_, index) => header.map((key) => columns[key][index] ?? ''));
  return { header, rows };
}

/**
 * Find the record array inside a JSON body: the declared `records_path`, a
 * top-level array, or the single array-of-objects value of an envelope such as
 * `{ code: 0, data: [ … ] }`. Anything else is ambiguous and refused.
 */
export function locateRecords(json, recordsPath) {
  const at = recordsPath ? getPath(json, recordsPath) : undefined;
  const candidates = [];
  if (recordsPath) candidates.push(at);
  else {
    if (Array.isArray(json)) candidates.push(json);
    else if (isRecord(json)) {
      for (const value of Object.values(json)) if (Array.isArray(value)) candidates.push(value);
    }
  }
  const usable = candidates.filter((list) => Array.isArray(list) && list.every(isRecord));
  if (usable.length === 1) return usable[0];
  if (usable.length > 1 && recordsPath) return usable[0];
  return null;
}

/** Content-Disposition → filename (RFC 5987 `filename*` first). */
export function attachmentFilename(headerValue) {
  if (!headerValue) return null;
  const extended = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/i.exec(headerValue);
  if (extended) {
    try { return decodeURIComponent(extended[1].trim().replace(/^"|"$/g, '')); } catch { /* fall through */ }
  }
  const plain = /filename\s*=\s*"([^"]+)"/i.exec(headerValue) || /filename\s*=\s*([^;]+)/i.exec(headerValue);
  return plain ? plain[1].trim() : null;
}

export function contentTypeMatches(contentType, patterns) {
  const base = String(contentType || '').split(';')[0].trim().toLowerCase();
  return patterns.some((pattern) => {
    const target = String(pattern).toLowerCase().trim();
    if (target.endsWith('/*')) return base.startsWith(target.slice(0, -1));
    return base === target;
  });
}

export { TIMESTAMP_NAMES, CSV_TYPES, JSON_TYPES, DELIMITERS };
