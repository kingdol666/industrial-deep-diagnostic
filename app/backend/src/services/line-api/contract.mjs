// Tool contract — the schema every registered line API tool must satisfy.
//
// One shape feeds three surfaces: the REST body of the console, the new-style
// YAML entry (`integrations.data_sources.<id>` with a `request` key) and the
// Agent-facing description. Validation is pure (no I/O); credentials appear
// only as `env:VAR` references and never as values.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { lineApiFail } from './errors.mjs';

export const CONTRACT_VERSION = 'line-api-contract/1.0';
export const SOURCE_ID = /^[a-z0-9][a-z0-9_-]{1,40}$/;
export const PARAM_NAME = /^[A-Za-z0-9_.-]{1,40}$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const ENV_REF = /^env:([A-Z_][A-Z0-9_]{0,63})$/;
const TEMPLATE = /^\{\{(start|end|now|now[+-]\d{1,5}[smhd])\}\}$/;
const PATH_PLACEHOLDER = /\{([A-Za-z0-9_.-]{1,40})\}/g;
/** Query parameter names that carry a credential when given a literal value. */
const SECRET_QUERY = /^(access_?token|token|secret|app_?secret|client_?secret|password|passwd|pwd|api_?key|apikey|app_?key)$/i;

/** Headers a contract may never set: transport-owned, or hop-by-hop. */
export const FORBIDDEN_HEADERS = new Set([
  'host', 'content-length', 'transfer-encoding', 'connection', 'keep-alive',
  'upgrade', 'te', 'trailer', 'proxy-authorization', 'expect',
]);
/** Credentials belong in `request.auth` (env: reference), never in a fixed header value. */
const CREDENTIAL_HEADERS = new Set(['authorization', 'cookie']);

const Scalar = z.union([z.string().max(2000), z.number(), z.boolean()]);

// One request parameter. `example` / `unit` / `label` exist for the Agent: a
// parameter the Agent must supply carries a human-readable meaning and a
// sample value, so the model fills it correctly without seeing the contract.
const Param = z.object({
  name: z.string().regex(PARAM_NAME),
  in: z.enum(['query', 'body', 'path', 'header']).default('query'),
  type: z.enum(['string', 'number', 'boolean', 'datetime', 'enum']).default('string'),
  required: z.boolean().default(false),
  default: Scalar.optional(),
  template: z.string().regex(TEMPLATE).optional(),
  format: z.string().min(1).max(40).optional(),
  options: z.array(z.string().min(1).max(80)).min(1).max(50).optional(),
  max_length: z.number().int().min(1).max(4000).optional(),
  description: z.string().max(200).default(''),
  label: z.string().trim().min(1).max(60).optional(),
  unit: z.string().trim().min(1).max(30).optional(),
  example: Scalar.optional(),
}).strict();

const EnvRef = z.string().regex(ENV_REF);

const Auth = z.discriminatedUnion('type', [
  z.object({ type: z.literal('none') }).strict(),
  z.object({ type: z.literal('bearer'), token_ref: EnvRef }).strict(),
  z.object({
    type: z.literal('api_key'), token_ref: EnvRef,
    name: z.string().regex(HEADER_NAME), in: z.enum(['header', 'query']).default('header'),
  }).strict(),
  z.object({ type: z.literal('basic'), username_ref: EnvRef, password_ref: EnvRef }).strict(),
  z.object({ type: z.literal('header'), name: z.string().regex(HEADER_NAME), token_ref: EnvRef }).strict(),
]).default({ type: 'none' });

const Request = z.object({
  method: z.enum(['GET', 'POST']).default('GET'),
  url: z.string().min(8).max(500),
  auth: Auth,
  headers: z.record(z.string().regex(HEADER_NAME), z.string().min(1).max(300)).default({}),
  body: z.object({ encoding: z.enum(['none', 'json', 'form']).optional() }).strict().default({}),
  tls_insecure_skip_verify: z.boolean().optional(),
}).strict();

const TimeRange = z.object({
  start_param: z.string().regex(PARAM_NAME),
  end_param: z.string().regex(PARAM_NAME),
  default_hours: z.number().min(0.1).max(720).default(24),
}).strict();

export const DATASET_PROFILES = Object.freeze(['window', 'table']);

const Response = z.object({
  mode: z.enum(['dataset', 'file']).default('dataset'),
  kind: z.enum(['auto', 'csv_file', 'json_records', 'json_columns', 'file_url', 'raw']).default('auto'),
  encoding: z.enum(['auto', 'utf-8', 'gbk', 'gb18030']).default('auto'),
  delimiter: z.enum(['auto', ',', ';', '\\t', '\t', '|']).default('auto'),
  header_row: z.number().int().min(1).max(20).default(1),
  skip_footer_rows: z.number().int().min(0).max(50).default(0),
  success_path: z.string().min(1).max(80).optional(),
  message_path: z.string().min(1).max(80).optional(),
  records_path: z.string().min(1).max(80).optional(),
  url_path: z.string().min(1).max(80).optional(),
  time_column: z.string().min(1).max(80).optional(),
  time_format: z.string().min(1).max(40).optional(),
  column_map: z.record(z.string().min(1).max(80), z.string().min(1).max(80)).default({}),
  max_bytes: z.number().int().min(1024).max(200 * 1024 * 1024).default(20 * 1024 * 1024),
  timeout_ms: z.number().int().min(500).max(120000).default(30000),
  allowed_content_types: z.array(z.string().min(1).max(100)).min(1).max(30).optional(),
}).strict();

const Dataset = z.object({
  profile: z.enum(DATASET_PROFILES).default('window'),
  stale_after_s: z.number().int().min(1).max(365 * 86400).optional(),
  default_intent: z.string().min(1).max(40).optional(),
  sample_interval_s: z.number().min(0.001).max(86400).optional(),
  resample_to_s: z.number().min(0.001).max(86400).optional(),
  resample_method: z.enum(['mean', 'last']).optional(),
  strict_cadence: z.boolean().optional(),
  min_rows: z.number().int().min(1).max(1000000).optional(),
  max_missing_ratio: z.number().min(0).max(1).optional(),
  units: z.record(z.string().max(80), z.string().max(40)).optional(),
  spec_limits: z.record(z.string().max(80), z.unknown()).optional(),
  weights: z.record(z.string().max(80), z.number()).optional(),
  timezone: z.string().min(1).max(64).optional(),
  product: z.string().max(80).optional(),
}).strict();

/** `contract` is the stored shape; the tool spec wraps it with identity fields. */
const Contract = z.object({
  request: Request,
  params: z.array(Param).max(30).default([]),
  time_range: TimeRange.nullable().optional(),
  response: Response.default({}),
  dataset: Dataset.default({}),
}).strict();

const ToolSpec = Contract.extend({
  tool_id: z.string().regex(SOURCE_ID),
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().min(1).max(400),
  enabled: z.boolean().default(true),
}).strict();
function isJson(value) {
  try { JSON.stringify(value); return true; } catch { return false; }
}

export function isValidTimeZone(tz) {
  try { new Intl.DateTimeFormat(undefined, { timeZone: tz }); return true; } catch { return false; }
}

/** Every `env:VAR` reference a contract holds (auth + fixed headers). */
export function envRefs(contract) {
  const refs = [];
  const auth = contract?.request?.auth || {};
  for (const key of ['token_ref', 'username_ref', 'password_ref']) {
    if (typeof auth[key] === 'string') refs.push(auth[key].slice(4));
  }
  for (const value of Object.values(contract?.request?.headers || {})) {
    if (typeof value === 'string' && value.startsWith('env:')) refs.push(value.slice(4));
  }
  return [...new Set(refs)];
}

function contractInvalid(path, message) {
  return lineApiFail('LINEAPI_CONTRACT_INVALID', message, { path });
}

function schemaErrors(err) {
  return (err?.issues || []).map((issue) => ({
    path: Array.isArray(issue.path) ? issue.path.join('.') : String(issue.path || ''),
    message: issue.message,
  }));
}

function semantic(contract, { managed, secretEnvPrefixes, defaultTimezone, agentParamDescriptions = false }) {
  const fail = (path, message) => { throw contractInvalid(path, message); };
  const options = { agentParamDescriptions };
  const { request, params, time_range: timeRange, response, dataset } = contract;
  if (managed !== 'file' && request.tls_insecure_skip_verify === true) {
    fail('request.tls_insecure_skip_verify', '界面创建的工具不能跳过证书校验');
  }

  // URL: http(s) only, no embedded credentials, path placeholders must be declared.
  let url;
  try { url = new URL(request.url); } catch { fail('request.url', 'URL 无效'); }
  if (!['http:', 'https:'].includes(url.protocol)) fail('request.url', '仅支持 http/https');
  if (url.username || url.password) fail('request.url', 'URL 不能内嵌账号或密钥，凭证请用 request.auth');
  if (url.hash) fail('request.url', 'URL 不能带 # 片段');
  const placeholders = [...decodeURIComponent(url.pathname).matchAll(PATH_PLACEHOLDER)].map((match) => match[1]);
  for (const name of placeholders) {
    const param = params.find((entry) => entry.name === name);
    if (!param) fail('request.url', `路径占位 {${name}} 没有对应的参数声明`);
    if (param.in !== 'path') fail(`params.${name}`, `路径占位参数 {${name}} 的 in 必须是 path`);
    if (!param.required) fail(`params.${name}`, `路径占位参数 {${name}} 必须是必填`);
  }
  if (placeholders.includes('start') || placeholders.includes('end')) {
    fail('request.url', '路径占位请使用声明过的参数名，窗口起止用 time_range 声明');
  }
  // The query string is sent as written: no templates, and no pasted credentials.
  for (const [name, value] of url.searchParams) {
    if (/[{}]/.test(name) || /[{}]/.test(value)) fail('request.url', 'URL 查询串不支持 {占位符}，动态查询参数请声明为 in: query 的参数');
    if (SECRET_QUERY.test(name) && value) {
      fail('request.url', `URL 查询参数 ${name} 看起来是凭证；请删除，并改用 request.auth（api_key + in: query）`);
    }
  }

  const names = new Set();
  // The window start/end parameters are filled by the engine from the time
  // window — never something the Agent has to describe or supply.
  const windowParamNames = new Set(timeRange ? [timeRange.start_param, timeRange.end_param] : []);
  const isWindowParam = (param) => windowParamNames.has(param.name);
  for (const param of params) {
    const at = `params.${param.name}`;
    if (names.has(param.name)) fail(at, '参数名重复');
    names.add(param.name);
    if (param.in === 'body' && request.method === 'GET') fail(at, 'GET 工具的参数不能放在 body');
    if (param.in === 'path' && !placeholders.includes(param.name)) fail(at, 'in: path 的参数必须出现在 URL 路径占位里');
    if (param.type === 'enum' && !(Array.isArray(param.options) && param.options.length)) fail(at, 'enum 类型需要 options');
    if (param.type !== 'enum' && param.options) fail(at, '只有 enum 类型可以有 options');
    if (param.template && param.type !== 'datetime') fail(at, '带时间模板的参数类型必须是 datetime');
    if (param.format && param.type !== 'datetime') fail(at, '只有 datetime 类型可以有 format');
    if (param.required && param.default !== undefined) fail(at, '必填参数不能同时有默认值');
    if (param.type === 'number' && typeof param.default === 'string') fail(at, 'number 参数的默认值必须是数字');
    if (param.type === 'boolean' && typeof param.default === 'string') fail(at, 'boolean 参数的默认值必须是布尔');
    if (param.type === 'datetime' && param.default !== undefined && typeof param.default !== 'string') fail(at, 'datetime 参数的默认值必须是字符串');
    if (param.in === 'header') {
      if (!/^[A-Za-z0-9-]{1,64}$/.test(param.name)) fail(at, 'header 参数名只能是字母、数字和连字符');
      if (FORBIDDEN_HEADERS.has(param.name.toLowerCase()) || CREDENTIAL_HEADERS.has(param.name.toLowerCase())) {
        fail(at, `不允许用参数设置请求头 ${param.name}`);
      }
    }
    // A parameter the Agent must supply needs a meaning it can act on. Enforced
    // only when a definition is SAVED or tested in the console
    // (`agentParamDescriptions: true`): definitions already stored or coming
    // from deployment files keep loading after an upgrade.
    const agentSupplied = param.required && param.default === undefined && param.template === undefined && !isWindowParam(param);
    if (agentSupplied && options.agentParamDescriptions && !String(param.description || '').trim()) {
      fail(`${at}.description`, `参数 ${param.name} 需要 Agent 传入，必须填写参数说明（它是什么、取什么值）`);
    }
    if (param.unit !== undefined && !['number', 'string', 'datetime'].includes(param.type)) fail(`${at}.unit`, '只有 string / number / datetime 参数可以有单位');
    if (param.example !== undefined && param.type === 'number' && typeof param.example !== 'number') fail(`${at}.example`, '示例值必须是数字');
    if (param.example !== undefined && param.type === 'boolean' && typeof param.example !== 'boolean') fail(`${at}.example`, '示例值必须是布尔');
    if (param.example !== undefined && param.type === 'datetime' && typeof param.example !== 'string') fail(`${at}.example`, '示例值必须是时间字符串');
    if (param.example !== undefined && param.type === 'enum' && !param.options.includes(String(param.example))) fail(`${at}.example`, '示例值必须是 options 之一');
    if (param.example !== undefined && param.type === 'string' && param.max_length && String(param.example).length > param.max_length) fail(`${at}.example`, '示例值超过 max_length');
  }

  let resolvedTimeRange = null;
  if (timeRange) {
    const start = params.find((entry) => entry.name === timeRange.start_param);
    const end = params.find((entry) => entry.name === timeRange.end_param);
    if (!start) fail('time_range.start_param', `未声明的参数: ${timeRange.start_param}`);
    if (!end) fail('time_range.end_param', `未声明的参数: ${timeRange.end_param}`);
    if (start && end) {
      if (start.name === end.name) fail('time_range.end_param', '窗口起止必须是两个不同的参数');
      for (const [param, role] of [[start, 'start'], [end, 'end']]) {
        if (param.type !== 'datetime') fail(`params.${param.name}`, '窗口起止参数类型必须是 datetime');
        // The window comes from range / default_hours, so a window parameter is
        // never required on its own.
        if (param.template === undefined) param.template = `{{${role}}}`;
        param.required = false;
      }
      resolvedTimeRange = {
        startParam: start.name, endParam: end.name, defaultHours: timeRange.default_hours,
      };
    }
  }

  const encoding = request.method === 'POST' ? (request.body.encoding || 'json') : 'none';
  if (request.method === 'GET' && request.body.encoding && request.body.encoding !== 'none') {
    fail('request.body.encoding', 'GET 工具不能有请求体');
  }

  for (const [name, value] of Object.entries(request.headers)) {
    const lower = name.toLowerCase();
    if (FORBIDDEN_HEADERS.has(lower)) fail('request.headers', `不允许设置请求头 ${name}`);
    if (CREDENTIAL_HEADERS.has(lower)) fail('request.headers', `凭证请用 request.auth 配置，不要写进固定请求头 ${name}`);
    if (value.includes('${')) fail('request.headers', `${name} 不能使用 \${VAR} 写法，请写 env:VAR`);
    if (value.startsWith('env:') && !ENV_REF.test(value)) fail('request.headers', `${name} 的 env: 引用不合法`);
  }
  const authName = request.auth.type === 'api_key' || request.auth.type === 'header' ? request.auth.name.toLowerCase() : null;
  if (authName && (FORBIDDEN_HEADERS.has(authName) || authName === 'cookie')) {
    fail('request.auth.name', `鉴权头名称不允许为 ${request.auth.name}`);
  }

  for (const ref of envRefs(contract)) {
    if (!secretEnvPrefixes.some((prefix) => ref.startsWith(prefix))) {
      const where = Object.keys(request.headers).find((key) => request.headers[key] === `env:${ref}`);
      fail(where ? `request.headers.${where}` : 'request.auth',
        `环境变量 ${ref} 不在放行前缀内（${secretEnvPrefixes.join(', ')}）`);
    }
  }
  if (JSON.stringify(contract).includes('${')) fail('request', '契约里不能出现 ${VAR} 写法，凭证引用请用 env:VAR');

  // Response.
  if (response.mode === 'file') {
    if (!['auto', 'raw'].includes(response.kind)) fail('response.kind', 'file 模式的返回类型只能是 auto 或 raw');
    response.kind = 'raw';
  } else if (response.kind === 'raw') {
    fail('response.kind', 'raw 只能用于 file 模式');
  }
  if (response.mode !== 'file' && response.allowed_content_types) {
    fail('response.allowed_content_types', '内容类型白名单只用于 file 模式');
  }
  if (response.kind === 'file_url' && !response.url_path) fail('response.url_path', 'file_url 需要 url_path');
  if (response.kind === 'json_records' && !response.records_path) fail('response.records_path', 'json_records 需要 records_path');
  if (response.delimiter === '\t') response.delimiter = '\\t';

  // Dataset.
  dataset.timezone = dataset.timezone || defaultTimezone;
  if (!isValidTimeZone(dataset.timezone)) fail('dataset.timezone', `未知时区: ${dataset.timezone}`);
  if (dataset.profile === 'table' && timeRange === null && response.kind === 'auto') {
    // A table without a window is legitimate (batch lists); nothing to check.
  }
  for (const key of ['units', 'spec_limits', 'weights']) {
    if (dataset[key] !== undefined && !isJson(dataset[key])) fail(`dataset.${key}`, '必须是 JSON 对象');
  }

  const normalized = {
    version: CONTRACT_VERSION,
    legacy: false,
    managed,
    request: {
      method: request.method,
      url: request.url,
      auth: request.auth,
      headers: { ...request.headers },
      body: { encoding },
      tlsInsecureSkipVerify: managed === 'file' && request.tls_insecure_skip_verify === true,
    },
    params: params.map((param) => ({ ...param })),
    timeRange: resolvedTimeRange,
    response: {
      mode: response.mode,
      kind: response.kind,
      encoding: response.encoding,
      delimiter: response.delimiter,
      headerRow: response.header_row,
      skipFooterRows: response.skip_footer_rows,
      successPath: response.success_path ?? null,
      messagePath: response.message_path ?? null,
      recordsPath: response.records_path ?? null,
      urlPath: response.url_path ?? null,
      timeColumn: response.time_column ?? null,
      timeFormat: response.time_format ?? null,
      columnMap: { ...response.column_map },
      maxBytes: response.max_bytes,
      timeoutMs: response.timeout_ms,
      allowedContentTypes: response.allowed_content_types ?? null,
    },
    dataset: {
      profile: dataset.profile,
      staleAfterS: dataset.stale_after_s ?? null,
      defaultIntent: dataset.default_intent ?? null,
      sampleIntervalS: dataset.sample_interval_s ?? null,
      resampleToS: dataset.resample_to_s ?? null,
      resampleMethod: dataset.resample_method || 'mean',
      strictCadence: dataset.strict_cadence !== false,
      minRows: dataset.min_rows ?? null,
      maxMissingRatio: dataset.max_missing_ratio ?? undefined,
      units: dataset.units ?? undefined,
      specLimits: dataset.spec_limits ?? undefined,
      weights: dataset.weights ?? undefined,
      timezone: dataset.timezone,
      product: dataset.product ?? null,
    },
  };
  return normalized;
}

function parseWith(schema, input, managed, options) {
  let parsed;
  try { parsed = schema.parse(input ?? {}); } catch (err) {
    throw lineApiFail('LINEAPI_CONTRACT_INVALID', '工具契约不合法', { issues: schemaErrors(err) });
  }
  return semantic(parsed, { managed, ...options });
}

/**
 * Validate and normalize a contract (`{ request, params, time_range, response, dataset }`).
 * @param {object} input
 * @param {{ managed?: 'file'|'ui', secretEnvPrefixes?: string[], defaultTimezone?: string }} [options]
 */
export function validateContract(input, options = {}) {
  return parseWith(Contract, input, options.managed === 'file' ? 'file' : 'ui', {
    secretEnvPrefixes: options.secretEnvPrefixes || ['LINE_API_'],
    defaultTimezone: options.defaultTimezone || 'Asia/Shanghai',
  });
}

/** Validate a tool spec (identity + contract) and return `{ tool, contract }`. */
export function validateToolSpec(input, options = {}) {
  const common = {
    secretEnvPrefixes: options.secretEnvPrefixes || ['LINE_API_'],
    defaultTimezone: options.defaultTimezone || 'Asia/Shanghai',
  };
  let spec;
  try { spec = ToolSpec.parse(input ?? {}); } catch (err) {
    throw lineApiFail('LINEAPI_CONTRACT_INVALID', '工具定义不合法', { issues: schemaErrors(err) });
  }
  const { tool_id, name, description, enabled, ...contractInput } = spec;
  // `managed` decides the few things a deployment file may declare and the
  // console may not (today: skipping TLS verification).
  const contract = semantic(contractInput, {
    managed: options.managed === 'file' ? 'file' : 'ui', ...common,
    // Console saves and bench drafts: a parameter the Agent must supply carries a description.
    agentParamDescriptions: options.agentParamDescriptions === true,
  });
  return { tool: { tool_id, name, description, enabled }, contract };
}

/** Stable hash of the normalized contract — a change resets the tool's watermark. */
export function contractFingerprint(contract) {
  const stable = (value) => {
    if (Array.isArray(value)) return value.map(stable);
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stable(value[key])]));
    }
    return value;
  };
  return createHash('sha256').update(JSON.stringify(stable(contract))).digest('hex').slice(0, 16);
}

/**
 * Old-style YAML source (`url` + flat `method`/`headers`/window hints, no
 * `request` key) → a legacy contract. The engine then runs it through the same
 * path while keeping its observable behaviour: free-form flat params, CSV
 * passed through byte-for-byte, `DATA_SOURCE_*` error codes.
 */
export function legacyContract(source, sourceId) {
  const method = String(source.method || 'GET').toUpperCase();
  const num = (key) => (Number(source[key]) > 0 ? Number(source[key]) : null);
  const obj = (key) => (source[key] && typeof source[key] === 'object' && !Array.isArray(source[key]) ? source[key] : undefined);
  return {
    version: CONTRACT_VERSION,
    legacy: true,
    managed: 'legacy',
    sourceId,
    request: {
      method,
      url: String(source.url || ''),
      auth: { type: 'none' },
      headers: source.headers && typeof source.headers === 'object' && !Array.isArray(source.headers) ? { ...source.headers } : {},
      body: { encoding: method === 'POST' ? 'json' : 'none' },
      tlsInsecureSkipVerify: false,
    },
    params: [],
    timeRange: null,
    response: {
      mode: 'dataset', kind: 'csv_file', encoding: 'utf-8', delimiter: ',',
      headerRow: 1, skipFooterRows: 0, successPath: null, messagePath: null,
      recordsPath: null, urlPath: null, timeColumn: null, timeFormat: null,
      columnMap: {},
      maxBytes: num('max_bytes') || 20 * 1024 * 1024,
      timeoutMs: Number(source.timeout_ms) > 0 ? Number(source.timeout_ms) : 30000,
      allowedContentTypes: null,
    },
    dataset: {
      profile: 'window',
      staleAfterS: null,
      defaultIntent: source.default_intent || null,
      sampleIntervalS: num('sample_interval_s'),
      resampleToS: num('resample_to_s'),
      resampleMethod: String(source.resample_method || 'mean'),
      strictCadence: source.strict_cadence !== false,
      minRows: num('min_rows'),
      maxMissingRatio: Number.isFinite(Number(source.max_missing_ratio)) ? Number(source.max_missing_ratio) : undefined,
      units: obj('units'),
      specLimits: obj('spec_limits'),
      weights: obj('weights'),
      timezone: source.timezone || 'UTC',
      product: source.product || null,
    },
  };
}

const compact = (obj) => Object.fromEntries(Object.entries(obj).filter(([, value]) => value !== null && value !== undefined));

/** Normalized contract → the snake_case spec the validators accept (used to merge a PATCH). */
export function contractToSpec(contract) {
  const r = contract.request;
  const s = contract.response;
  const d = contract.dataset;
  return {
    request: compact({
      method: r.method,
      url: r.url,
      auth: r.auth,
      headers: r.headers,
      body: r.body.encoding === 'none' ? {} : { encoding: r.body.encoding },
      ...(r.tlsInsecureSkipVerify ? { tls_insecure_skip_verify: true } : {}),
    }),
    params: contract.params.map((param) => compact({
      name: param.name, in: param.in, type: param.type,
      required: param.required ? true : undefined,
      default: param.default, template: param.template, format: param.format,
      options: param.options, max_length: param.max_length, description: param.description || undefined,
      // Agent-facing meaning: survives the round trip to the editor and the registry.
      label: param.label, unit: param.unit, example: param.example,
    })),
    time_range: contract.timeRange
      ? { start_param: contract.timeRange.startParam, end_param: contract.timeRange.endParam, default_hours: contract.timeRange.defaultHours }
      : null,
    response: compact({
      mode: s.mode, kind: s.kind, encoding: s.encoding, delimiter: s.delimiter,
      header_row: s.headerRow, skip_footer_rows: s.skipFooterRows,
      success_path: s.successPath, message_path: s.messagePath, records_path: s.recordsPath, url_path: s.urlPath,
      time_column: s.timeColumn, time_format: s.timeFormat, column_map: s.columnMap,
      max_bytes: s.maxBytes, timeout_ms: s.timeoutMs, allowed_content_types: s.allowedContentTypes,
    }),
    dataset: compact({
      profile: d.profile, stale_after_s: d.staleAfterS, default_intent: d.defaultIntent,
      sample_interval_s: d.sampleIntervalS, resample_to_s: d.resampleToS, resample_method: d.resampleMethod,
      ...(d.strictCadence === false ? { strict_cadence: false } : {}),
      min_rows: d.minRows, max_missing_ratio: d.maxMissingRatio, units: d.units, spec_limits: d.specLimits,
      weights: d.weights, timezone: d.timezone, product: d.product,
    }),
  };
}

/** `env:VAR` references with their resolved flag — the UI shows set/unset, never the value. */
export function describeAuthState(contract, env = process.env) {
  return envRefs(contract).map((name) => ({ ref: `env:${name}`, set: typeof env[name] === 'string' && env[name] !== '' }));
}

/**
 * How ONE parameter is presented to the Agent.
 *   fixed  — set on the tool (default / time template / fixed header): the Agent never passes it.
 *   auto   — filled by the engine from the time window (`range`): pass `range`, not the parameter.
 *   agent  — the Agent supplies it: `required` says whether it must.
 */
export function describeParam(param, windowNames = new Set()) {
  const card = { name: param.name, in: param.in, type: param.type };
  if (param.label) card.label = param.label;
  if (param.description) card.description = param.description;
  if (param.unit) card.unit = param.unit;
  if (param.options) card.options = param.options;
  if (param.max_length) card.max_length = param.max_length;
  if (windowNames.has(param.name)) {
    return { ...card, origin: 'auto', required: false, filled_by: 'range' };
  }
  if (param.template !== undefined) return { ...card, origin: 'fixed', filled_by: 'template', template: param.template };
  if (param.default !== undefined) return { ...card, origin: param.required ? 'agent' : 'fixed', required: Boolean(param.required), ...(param.default !== undefined ? { default: param.default } : {}) };
  return { ...card, origin: 'agent', required: Boolean(param.required), ...(param.example !== undefined ? { example: param.example } : {}) };
}

/**
 * The Agent-facing calling standard of one tool. The Agent cares about the
 * tool name and the `agent` parameters only; everything fixed is listed so it
 * knows what is already taken care of, and `call` is a ready-to-copy example.
 */
export function callingStandard(tool) {
  const { contract } = tool;
  const windowNames = new Set(contract.timeRange ? [contract.timeRange.startParam, contract.timeRange.endParam] : []);
  const cards = contract.params.map((param) => describeParam(param, windowNames));
  const agentParams = cards.filter((card) => card.origin === 'agent');
  const requiredNames = agentParams.filter((card) => card.required).map((card) => card.name);
  const exampleParams = Object.fromEntries(agentParams.map((card) => {
    const param = contract.params.find((p) => p.name === card.name);
    const value = param.example !== undefined ? param.example : (param.options ? param.options[0] : undefined);
    return value === undefined ? [card.name, `<${card.type}>`] : [card.name, value];
  }));
  const encoding = contract.request.method === 'POST' ? (contract.request.body.encoding || 'json') : 'none';
  const fixedHeaders = [
    ...Object.keys(contract.request.headers || {}),
    ...(contract.request.auth.type === 'bearer' ? ['Authorization'] : []),
    ...(contract.request.auth.type === 'basic' ? ['Authorization'] : []),
    ...(['api_key', 'header'].includes(contract.request.auth.type) && contract.request.auth.in !== 'query' ? [contract.request.auth.name] : []),
  ];
  return {
    source_id: tool.tool_id,
    name: tool.name,
    description: tool.description,
    method: contract.request.method,
    body_encoding: encoding,
    returns: contract.response.mode === 'file'
      ? '原文件（由预处理 skill 转换）'
      : ((contract.dataset.profile === 'window' && contract.response.mode === 'dataset') ? 'CSV 时间序列窗口' : '普通数据表（CSV）'),
    profile: contract.dataset.profile,
    // What the Agent must / may pass, with meaning, unit, options and a sample.
    agent_params: agentParams,
    required_params: requiredNames,
    // Set on the tool — listed so the Agent does not try to pass them.
    fixed: {
      headers: fixedHeaders,
      params: cards.filter((card) => card.origin === 'fixed').map((card) => ({ name: card.name, in: card.in, filled_by: card.filled_by ?? 'default', ...(card.default !== undefined ? { value: card.default } : {}) })),
    },
    auto: cards.filter((card) => card.origin === 'auto').map((card) => ({ name: card.name, in: card.in, filled_by: 'range' })),
    ...(contract.timeRange ? { time_range: { start_param: contract.timeRange.startParam, end_param: contract.timeRange.endParam, default_hours: contract.timeRange.defaultHours } } : {}),
    call: {
      tool: 'fetch_window',
      source_id: tool.tool_id,
      ...(agentParams.length ? { params: exampleParams } : {}),
      ...(contract.timeRange ? { range: { start: '<YYYY-MM-DD HH:mm:ss>', end: '<YYYY-MM-DD HH:mm:ss>' } } : {}),
    },
  };
}

/** Compact, model-facing description used by the catalog index and `list_sources`. */
export function describeTool(tool) {
  const { contract } = tool;
  const standard = callingStandard(tool);
  const windowNames = new Set(contract.timeRange ? [contract.timeRange.startParam, contract.timeRange.endParam] : []);
  const params = contract.params.map((param) => ({
    name: param.name,
    in: param.in,
    type: param.type,
    required: param.required,
    // The origin tells the model whether it has to pass this parameter.
    origin: describeParam(param, windowNames).origin,
    ...(param.default !== undefined ? { default: param.default } : {}),
    ...(param.options ? { options: param.options } : {}),
    ...(param.label ? { label: param.label } : {}),
    ...(param.unit ? { unit: param.unit } : {}),
    ...(param.example !== undefined ? { example: param.example } : {}),
    description: param.description || '',
  }));
  const isWindow = contract.dataset.profile === 'window' && contract.response.mode === 'dataset';
  return {
    source_id: tool.tool_id,
    name: tool.name,
    description: tool.description,
    params,
    ...(contract.timeRange ? {
      time_range: {
        start_param: contract.timeRange.startParam,
        end_param: contract.timeRange.endParam,
        default_hours: contract.timeRange.defaultHours,
      },
    } : {}),
    returns: contract.response.mode === 'file'
      ? '原文件（由预处理 skill 转换）'
      : (isWindow ? 'CSV 时间序列窗口' : '普通数据表（CSV）'),
    profile: contract.dataset.profile,
    response_mode: contract.response.mode,
    response_kind: contract.response.kind,
    sample_interval_s: contract.dataset.sampleIntervalS,
    default_intent: contract.dataset.defaultIntent,
    // The calling standard (one walk): what the Agent passes, what is fixed, what is automatic.
    ...standard,
  };
}
