// Request construction — turns (contract, caller params, range, now) into the
// exact outbound request. The model can only name declared parameters; the URL,
// method, headers and body shape all come from the contract.
import { lineApiFail } from './errors.mjs';
import { FORBIDDEN_HEADERS } from './contract.mjs';

const TYPE_EXPECTED = Object.freeze({
  string: '字符串',
  number: '数字',
  boolean: '布尔值 true/false',
  datetime: '时间（ISO 8601，或 YYYY-MM-DD HH:mm:ss）',
  enum: '枚举值',
});
const MAX_RANGE_HOURS = 720;
const WALL_CLOCK = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/;
const SECRET_HEADER_PATTERNS = [/^authorization$/i, /^cookie$/i, /^set-cookie$/i, /token/i, /secret/i, /api[-_]?key/i, /password/i];

const asList = (value) => (Array.isArray(value) ? value : [value]);

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(date);
  const map = {};
  for (const part of parts) map[part.type] = part.value;
  return {
    year: Number(map.year), month: Number(map.month), day: Number(map.day),
    hour: Number(map.hour), minute: Number(map.minute), second: Number(map.second),
  };
}

/** Offset (ms) of `timeZone` from UTC at the given instant. */
export function timeZoneOffsetMs(date, timeZone) {
  const asUTC = zonedParts(date, timeZone);
  const wall = Date.UTC(asUTC.year, asUTC.month - 1, asUTC.day, asUTC.hour, asUTC.minute, asUTC.second);
  return wall - Math.floor(date.getTime() / 1000) * 1000;
}

/**
 * Parse a caller-supplied instant. ISO 8601 (with or without zone), epoch
 * seconds/milliseconds, and wall-clock `YYYY-MM-DD HH:mm:ss` in `timeZone`.
 * Returns an epoch-ms number or null.
 */
export function parseInstant(value, timeZone = 'UTC') {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Epoch seconds below 1e12 (before year 33658 ms / 1973 s) are far more common than ms before 1973.
    return Math.abs(value) < 1e11 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  if (/^-?\d+(\.\d+)?$/.test(text)) return parseInstant(Number(text), timeZone);
  const ms = Date.parse(text);
  if (Number.isFinite(ms)) return ms;
  const wall = WALL_CLOCK.exec(text);
  if (!wall) return null;
  const [, y, mo, d, h = '0', mi = '0', s = '0', frac = ''] = wall;
  const asUTC = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Number(frac.padEnd(3, '0')));
  if (Number.isNaN(asUTC)) return null;
  return asUTC - timeZoneOffsetMs(new Date(asUTC), timeZone);
}

/** Render an instant with the contract's format tokens, in the contract's timezone. */
export function renderInstant(ms, format, timeZone) {
  const date = new Date(ms);
  switch (format) {
    case undefined: case null: case '': case 'iso':
      return date.toISOString();
    case 'unix_s': return String(Math.floor(ms / 1000));
    case 'unix_ms': return String(Math.round(ms));
    case 'iso_local': {
      const p = zonedParts(date, timeZone);
      const pad = (n, w = 2) => String(n).padStart(w, '0');
      return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
    }
    default: {
      const p = zonedParts(date, timeZone);
      const pad = (n, w = 2) => String(n).padStart(w, '0');
      return String(format)
        .replace(/YYYY/g, pad(p.year, 4))
        .replace(/SSS/g, pad(date.getUTCMilliseconds(), 3))
        .replace(/MM/g, pad(p.month))
        .replace(/DD|dd/g, pad(p.day))
        .replace(/HH/g, pad(p.hour))
        .replace(/mm/g, pad(p.minute))
        .replace(/ss/g, pad(p.second));
    }
  }
}

/** Evaluate one whitelisted time template; no expression evaluation. */
export function evaluateTemplate(template, { window, now }) {
  const inner = String(template).replace(/^\{\{|\}\}$/g, '').trim();
  if (inner === 'start' || inner === 'end') {
    if (!window) throw lineApiFail('LINEAPI_PARAM_REQUIRED', `工具没有声明 time_range，无法解析模板 ${template}`, { param: inner });
    return inner === 'start' ? window.start : window.end;
  }
  if (inner === 'now') return now;
  const match = /^now([+-])(\d{1,5})([smhd])$/.exec(inner);
  if (!match) throw lineApiFail('LINEAPI_CONTRACT_INVALID', `未知时间模板: ${template}`, { path: 'params.template' });
  const unitMs = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 }[match[3]];
  const delta = Number(match[2]) * unitMs;
  return now + (match[1] === '+' ? delta : -delta);
}

function paramInvalid(param, expected) {
  return lineApiFail('LINEAPI_PARAM_INVALID', `参数 ${param.name} 应为${TYPE_EXPECTED[param.type]}`, {
    param: param.name, expected: TYPE_EXPECTED[param.type],
  });
}

/** Coerce one caller value to the declared parameter type (datetime → epoch ms). */
export function coerceValue(param, value, timeZone) {
  switch (param.type) {
    case 'string': {
      if (typeof value === 'number' && Number.isFinite(value)) value = String(value);
      if (typeof value !== 'string') throw paramInvalid(param);
      const limit = param.max_length || 500;
      if (value.length > limit) throw lineApiFail('LINEAPI_PARAM_INVALID', `参数 ${param.name} 超过长度上限 ${limit}`, { param: param.name, expected: `≤ ${limit} 字符` });
      if (value.includes('\0')) throw paramInvalid(param);
      return value;
    }
    case 'number': {
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isFinite(n)) throw paramInvalid(param);
      return n;
    }
    case 'boolean': {
      if (typeof value === 'boolean') return value;
      if (value === 'true') return true;
      if (value === 'false') return false;
      throw paramInvalid(param);
    }
    case 'datetime': {
      const ms = parseInstant(value, timeZone);
      if (ms === null) throw paramInvalid(param);
      return ms;
    }
    case 'enum': {
      const text = typeof value === 'string' ? value : String(value);
      if (!param.options.includes(text)) {
        throw lineApiFail('LINEAPI_PARAM_INVALID', `参数 ${param.name} 只能取: ${param.options.join(' / ')}`, {
          param: param.name, expected: param.options.join(' / '),
        });
      }
      return text;
    }
    default:
      throw paramInvalid(param);
  }
}

/** `range` → `{ start, end }` epoch ms. `{ hours }` anchors on `now`. */
export function parseRange(range, { now, timeZone }) {
  if (!range || typeof range !== 'object' || Array.isArray(range)) {
    throw lineApiFail('LINEAPI_RANGE_INVALID', 'range 须是 { hours } 或 { start, end }');
  }
  if (range.hours !== undefined && range.start === undefined && range.end === undefined) {
    const hours = Number(range.hours);
    if (!Number.isFinite(hours) || hours <= 0 || hours > MAX_RANGE_HOURS) {
      throw lineApiFail('LINEAPI_RANGE_INVALID', `range.hours 须在 0–${MAX_RANGE_HOURS} 之间`);
    }
    return { start: now - hours * 3_600_000, end: now, hours };
  }
  const start = parseInstant(range.start ?? range.from, timeZone);
  const end = parseInstant(range.end ?? range.to, timeZone);
  if (start === null || end === null) throw lineApiFail('LINEAPI_RANGE_INVALID', 'range 需要可解析的 start 与 end');
  if (start >= end) throw lineApiFail('LINEAPI_RANGE_INVALID', 'range.start 必须早于 range.end');
  if (end - start > MAX_RANGE_HOURS * 3_600_000) throw lineApiFail('LINEAPI_RANGE_INVALID', `range 跨度不能超过 ${MAX_RANGE_HOURS} 小时`);
  return { start, end, hours: (end - start) / 3_600_000 };
}

/**
 * @param {object} contract normalized contract
 * @param {{ params?: object, range?: object, now?: number, env?: object }} input
 * @returns {{ url: string, method: string, headers: Record<string,string>, body?: string,
 *   window: {start:number,end:number,hours:number}|null, values: Record<string,unknown>,
 *   redacted: object, secretHeaders: Set<string>, secretParams: Set<string> }}
 */
export function buildRequest(contract, { params, range, now = Date.now(), env = process.env } = {}) {
  const timeZone = contract.dataset.timezone;
  const supplied = params && typeof params === 'object' && !Array.isArray(params) ? params : {};
  const declared = new Map(contract.params.map((param) => [param.name, param]));
  for (const key of Object.keys(supplied)) {
    if (!declared.has(key)) {
      throw lineApiFail('LINEAPI_PARAM_UNKNOWN', `未知参数: ${key}`, { param: key, allowed: contract.params.map((p) => p.name).join(', ') || '(无)' });
    }
  }
  const values = {};
  const coerced = {};
  for (const [key, value] of Object.entries(supplied)) {
    if (value === undefined || value === null) continue;
    coerced[key] = coerceValue(declared.get(key), value, timeZone);
  }

  // Window: explicit start/end params → range → the tool's default window.
  let window = null;
  if (contract.timeRange) {
    const { startParam, endParam, defaultHours } = contract.timeRange;
    if (coerced[startParam] !== undefined && coerced[endParam] !== undefined) {
      window = { start: coerced[startParam], end: coerced[endParam] };
      if (window.start >= window.end) throw lineApiFail('LINEAPI_RANGE_INVALID', `${startParam} 必须早于 ${endParam}`);
      window.hours = (window.end - window.start) / 3_600_000;
    } else {
      window = range ? parseRange(range, { now, timeZone }) : { start: now - defaultHours * 3_600_000, end: now, hours: defaultHours };
    }
    if (window.hours > MAX_RANGE_HOURS) throw lineApiFail('LINEAPI_RANGE_INVALID', `窗口跨度不能超过 ${MAX_RANGE_HOURS} 小时`);
  } else if (range) {
    // No time_range: a range cannot be mapped onto any parameter — refuse rather
    // than ignore it (the caller would believe it asked for a specific window).
    throw lineApiFail('LINEAPI_RANGE_INVALID', '该工具没有声明 time_range，请直接给出参数值（不支持 range）');
  }

  // Where each value came from — the console test bench shows it so a person
  // can see whether a parameter was typed, templated or defaulted.
  const resolutions = [];
  const note = (param, source, value, extra = {}) => resolutions.push({
    name: param.name, in: param.in, type: param.type, required: Boolean(param.required), source, value, ...extra,
  });
  // Every required parameter nobody answered is named in ONE refusal, so the
  // Agent completes its call in a single retry instead of one per parameter.
  const missing = [];
  for (const param of contract.params) {
    if (coerced[param.name] !== undefined) {
      values[param.name] = param.type === 'datetime' ? renderInstant(coerced[param.name], param.format, timeZone) : coerced[param.name];
      note(param, 'supplied', values[param.name]);
      continue;
    }
    if (param.template) {
      values[param.name] = renderInstant(evaluateTemplate(param.template, { window, now }), param.format, timeZone);
      note(param, 'template', values[param.name], { template: param.template });
      continue;
    }
    if (param.default !== undefined) {
      values[param.name] = param.default;
      note(param, 'default', values[param.name]);
      continue;
    }
    if (param.required) {
      missing.push(param);
      continue;
    }
    note(param, 'empty', null);
  }
  if (missing.length) {
    const names = missing.map((param) => param.name);
    const where = Object.fromEntries(missing.map((param) => [param.name, param.in]));
    throw lineApiFail('LINEAPI_PARAM_REQUIRED', `缺少必填参数: ${names.join('、')}`, {
      param: names.join(' / '), missing: names, in: where,
    });
  }

  // Assemble. Path placeholders are substituted on the URL template itself —
  // `new URL()` percent-encodes braces in the pathname, which would hide them.
  let urlText = contract.request.url;
  const headers = {};
  const secretHeaders = new Set();
  const secretParams = new Set();
  const bodyValues = {};
  for (const param of contract.params) {
    if (!(param.name in values)) continue;
    const text = String(values[param.name]);
    if (param.in === 'path') {
      urlText = urlText.split(`{${param.name}}`).join(encodeURIComponent(text));
    }
  }
  let url;
  try { url = new URL(urlText); } catch { throw lineApiFail('LINEAPI_CONTRACT_INVALID', '工具 URL 无效', { path: 'request.url' }); }
  for (const param of contract.params) {
    if (!(param.name in values) || param.in === 'path') continue;
    const text = String(values[param.name]);
    if (param.in === 'query') {
      url.searchParams.set(param.name, text);
    } else if (param.in === 'header') {
      const lower = param.name.toLowerCase();
      if (FORBIDDEN_HEADERS.has(lower)) continue;
      headers[param.name] = text;
    } else {
      bodyValues[param.name] = values[param.name];
    }
  }

  // Every resolved credential value, kept only so response text can be masked
  // before it is shown; never part of `redacted` and never returned as-is.
  const secrets = [];
  const resolveEnv = (ref, where) => {
    const name = String(ref).slice(4);
    const value = env?.[name];
    if (typeof value !== 'string' || value === '') {
      throw lineApiFail('LINEAPI_AUTH_UNRESOLVED', `凭证环境变量 ${name} 未设置`, { path: where });
    }
    secrets.push(value);
    return value;
  };

  const auth = contract.request.auth || { type: 'none' };
  if (auth.type === 'bearer') {
    headers.Authorization = `Bearer ${resolveEnv(auth.token_ref, 'request.auth.token_ref')}`;
    secretHeaders.add('authorization');
  } else if (auth.type === 'api_key') {
    const token = resolveEnv(auth.token_ref, 'request.auth.token_ref');
    if (auth.in === 'query') {
      url.searchParams.set(auth.name, token);
      secretParams.add(auth.name);
    } else {
      headers[auth.name] = token;
      secretHeaders.add(auth.name.toLowerCase());
    }
  } else if (auth.type === 'basic') {
    const user = resolveEnv(auth.username_ref, 'request.auth.username_ref');
    const pass = resolveEnv(auth.password_ref, 'request.auth.password_ref');
    headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    secretHeaders.add('authorization');
  } else if (auth.type === 'header') {
    headers[auth.name] = resolveEnv(auth.token_ref, 'request.auth.token_ref');
    secretHeaders.add(auth.name.toLowerCase());
  }

  for (const [name, value] of Object.entries(contract.request.headers || {})) {
    const lower = name.toLowerCase();
    if (FORBIDDEN_HEADERS.has(lower)) continue;
    if (value.startsWith('env:')) {
      headers[name] = resolveEnv(value, `request.headers.${name}`);
      secretHeaders.add(lower);
    } else {
      headers[name] = value;
    }
  }

  const encoding = contract.request.body.encoding;
  let body;
  if (encoding === 'json') {
    headers['Content-Type'] = headers['Content-Type'] || 'application/json';
    body = JSON.stringify(bodyValues);
  } else if (encoding === 'form') {
    headers['Content-Type'] = headers['Content-Type'] || 'application/x-www-form-urlencoded';
    const form = new URLSearchParams();
    for (const [key, value] of Object.entries(bodyValues)) form.set(key, String(value));
    body = form.toString();
  }
  headers.Accept = headers.Accept
    || 'text/csv, application/json, text/plain;q=0.9, application/octet-stream;q=0.8, */*;q=0.5';

  const target = url.toString();
  return {
    url: target,
    method: contract.request.method,
    headers,
    ...(body !== undefined ? { body } : {}),
    window,
    values,
    resolutions,
    secretHeaders,
    secretParams,
    secrets,
    redacted: redactRequest({ url: target, method: contract.request.method, headers, body }, { secretHeaders, secretParams }),
  };
}

/** Model/audit-safe copy of a request: every secret becomes `***`. */
export function redactRequest({ url, method, headers, body }, { secretHeaders = new Set(), secretParams = new Set() } = {}) {
  const safeHeaders = {};
  for (const [name, value] of Object.entries(headers || {})) {
    const lower = name.toLowerCase();
    const secret = secretHeaders.has(lower) || SECRET_HEADER_PATTERNS.some((re) => re.test(name));
    safeHeaders[name] = secret ? '***' : value;
  }
  let safeUrl = url;
  try {
    const parsed = new URL(url);
    for (const key of [...secretParams, ...parsed.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (secretParams.has(key) || /token|key|secret|sign|password|auth/i.test(lower)) parsed.searchParams.set(key, '***');
    }
    safeUrl = parsed.toString();
  } catch { /* leave as-is */ }
  let safeBody = body;
  if (typeof body === 'string' && body.length > 4000) safeBody = `${body.slice(0, 4000)}…`;
  return { method, url: safeUrl, headers: safeHeaders, ...(safeBody !== undefined ? { body: safeBody } : {}) };
}

/**
 * Legacy free-form request (old-style YAML source): flat params → query string
 * (GET) or a flat JSON body (POST); CSV negotiated exactly as before.
 */
export function buildLegacyRequest(contract, params) {
  const url = new URL(contract.request.url);
  const entries = Object.entries(params || {});
  let body;
  if (contract.request.method === 'GET') {
    for (const [key, value] of entries) url.searchParams.set(key, String(value));
  } else {
    body = JSON.stringify(Object.fromEntries(entries));
  }
  const headers = {
    Accept: 'text/csv, text/plain;q=0.9, application/octet-stream;q=0.5',
    ...(contract.request.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
    ...(contract.request.headers || {}),
  };
  return {
    url: url.toString(),
    method: contract.request.method,
    headers,
    ...(body !== undefined ? { body } : {}),
    window: null,
    values: Object.fromEntries(entries),
    resolutions: [],
    secretHeaders: new Set(),
    secretParams: new Set(),
    secrets: [],
    redacted: redactRequest({ url: url.toString(), method: contract.request.method, headers, body }),
  };
}

export { MAX_RANGE_HOURS };
