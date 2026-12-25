// Line-API error contract — one catalog decides the HTTP status, the retry
// flag and the self-correction hint for every failure the engine can raise.
// The Agent tool surface and the REST layer read the same table, so a code
// never means two things on two surfaces.
const HINT = {
  LINEAPI_ID_INVALID: 'source_id 须匹配 [a-z0-9][a-z0-9_-]{1,40}',
  LINEAPI_PARAM_UNKNOWN: '只能传 list_sources 列出的参数：{allowed}',
  LINEAPI_PARAM_REQUIRED: '补充 {param}，或提供 range',
  LINEAPI_PARAM_INVALID: '{param} 应为 {expected}',
  LINEAPI_RANGE_INVALID: 'range.hours 取 0.1–720，或给出 start / end',
  LINEAPI_FILENAME_INVALID: 'filename 须是纯 *.csv 文件名',
  LINEAPI_TOOL_UNKNOWN: '先 list_sources，不要猜测 id',
  LINEAPI_TOOL_DISABLED: '改用其他工具，或报告"数据源已停用"',
  LINEAPI_UNAUTHORIZED: '说明本次作业无法自取数',
  LINEAPI_FOLDER_FORBIDDEN: '目标目录归属其他用户',
  LINEAPI_BUDGET_EXCEEDED: '基于已落地数据继续',
  LINEAPI_AUTH_UNRESOLVED: '配置问题，联系管理员；不要重试',
  LINEAPI_URL_BLOCKED: '配置问题（内网地址需管理员放行）；不要重试',
  LINEAPI_REDIRECT_BLOCKED: '配置问题；不要重试',
  LINEAPI_DNS_FAILED: '稍后重试一次',
  LINEAPI_UPSTREAM_UNREACHABLE: '产线接口无法连接；稍后重试一次',
  LINEAPI_TIMEOUT: '缩小 range 后重试一次',
  LINEAPI_UPSTREAM_AUTH: '凭证问题，联系管理员；不要重试',
  LINEAPI_UPSTREAM_4XX: '核对参数；不要原样重试',
  LINEAPI_RATE_LIMITED: '等待后重试一次',
  LINEAPI_UPSTREAM_5XX: '稍后重试一次',
  LINEAPI_UPSTREAM_ERROR: '按接口返回的 message 核对请求',
  LINEAPI_TOO_LARGE: '缩小 range',
  LINEAPI_CONTENT_INVALID: '配置的返回类型可能与实际不符',
  LINEAPI_EMPTY: '扩大 range，或确认产线是否有数据',
  LINEAPI_DATASET_INVALID: 'details 给出具体列 / 行原因',
  LINEAPI_WRITE_FAILED: '稍后重试一次',
  LINEAPI_CONTRACT_INVALID: '按 details.path 修正',
  LINEAPI_TOOL_FILE_MANAGED: '改配置文件，或另建界面工具',
  LINEAPI_TOOL_IN_USE: '先停用，或改指其他工具',
  LINEAPI_INCREMENTAL_UNSUPPORTED: '去掉 incremental，或改用 window profile 工具',
  LINEAPI_CADENCE_TOO_LARGE: '调大 default_hours 或缩短周期',
  LINEAPI_LINE_REQUIRED: '增量拉取需要绑定产线',
  LINEAPI_SOURCES_INVALID: 'sourceIds/sources 需为 1–8 个不重复的启用数据源 id',
  LINEAPI_SOURCE_LINE_MISMATCH: '多源预拉取的数据源必须都属于目标产线',
};

const STATUS = {
  400: ['ID_INVALID', 'PARAM_UNKNOWN', 'PARAM_REQUIRED', 'PARAM_INVALID', 'RANGE_INVALID', 'FILENAME_INVALID',
    'URL_BLOCKED', 'CONTRACT_INVALID', 'INCREMENTAL_UNSUPPORTED', 'CADENCE_TOO_LARGE', 'LINE_REQUIRED',
    'SOURCES_INVALID'],
  403: ['UNAUTHORIZED', 'FOLDER_FORBIDDEN'],
  404: ['TOOL_UNKNOWN'],
  409: ['TOOL_DISABLED', 'TOOL_FILE_MANAGED', 'TOOL_IN_USE', 'SOURCE_LINE_MISMATCH'],
  413: ['TOO_LARGE'],
  422: ['CONTENT_INVALID', 'EMPTY', 'DATASET_INVALID'],
  429: ['BUDGET_EXCEEDED'],
  500: ['AUTH_UNRESOLVED', 'WRITE_FAILED'],
  502: ['REDIRECT_BLOCKED', 'DNS_FAILED', 'UPSTREAM_UNREACHABLE', 'UPSTREAM_AUTH', 'UPSTREAM_4XX', 'RATE_LIMITED',
    'UPSTREAM_5XX', 'UPSTREAM_ERROR'],
  504: ['TIMEOUT'],
};

const RETRYABLE = new Set(['DNS_FAILED', 'UPSTREAM_UNREACHABLE', 'TIMEOUT', 'RATE_LIMITED', 'UPSTREAM_5XX', 'WRITE_FAILED']);

/** code → { status, retryable, hint } */
export const LINE_API_ERROR_CATALOG = Object.freeze(Object.fromEntries(
  Object.entries(STATUS).flatMap(([status, names]) => names.map((name) => {
    const code = `LINEAPI_${name}`;
    return [code, Object.freeze({ status: Number(status), retryable: RETRYABLE.has(name), hint: HINT[code] })];
  })),
));

export const LINE_API_ERROR_CODES = Object.freeze(Object.keys(LINE_API_ERROR_CATALOG));

function fillHint(hint, details) {
  if (!details || typeof details !== 'object') return hint;
  return hint.replace(/\{(\w+)\}/g, (whole, key) => (details[key] === undefined || details[key] === null ? whole : String(details[key])));
}

export function errorEntry(code) {
  return LINE_API_ERROR_CATALOG[code] || null;
}

export function isLineApiError(err) {
  return Boolean(err) && typeof err === 'object' && Object.hasOwn(LINE_API_ERROR_CATALOG, err.code);
}

/** Raise a typed engine error. `details` is model-safe: never put secrets in it. */
export function lineApiFail(code, message, details = undefined) {
  const entry = LINE_API_ERROR_CATALOG[code];
  if (!entry) throw new Error(`unknown line-api error code: ${code}`);
  const err = new Error(message || code);
  err.code = code;
  err.status = entry.status;
  err.retryable = entry.retryable;
  err.hint = fillHint(entry.hint, details);
  if (details !== undefined) err.details = details;
  return err;
}

/** Model-facing failure envelope (flat; `ok:false` is the only failure signal). */
export function failureEnvelope(err) {
  const entry = errorEntry(err?.code);
  return {
    ok: false,
    code: err?.code || 'LINEAPI_CONTENT_INVALID',
    message: String(err?.message || err?.code || '产线接口调用失败'),
    retryable: entry ? entry.retryable : false,
    hint: entry ? (err.hint || entry.hint) : HINT[err?.code] || '核对工具配置后重试',
    ...(err?.details ? { details: err.details } : {}),
  };
}
