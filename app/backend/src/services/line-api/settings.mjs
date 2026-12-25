// `integrations.line_api.*` — outbound policy and defaults. File-managed only:
// the allowlist and the secret-prefix list are deployment decisions and are
// deliberately not writable through any API or UI.
import { config } from '../../../../../config/loader.mjs';

function numberOr(value, fallback, { min = -Infinity, max = Infinity, integer = false } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) return fallback;
  return n;
}

function stringList(value, fallback) {
  if (!Array.isArray(value)) return fallback;
  const list = value.map((item) => String(item).trim()).filter(Boolean);
  return list.length ? list : fallback;
}

export function lineApiSettings() {
  const raw = config.integrations?.line_api && typeof config.integrations.line_api === 'object'
    ? config.integrations.line_api
    : {};
  return {
    enabled: raw.enabled !== false,
    allowHosts: stringList(raw.allow_hosts, []),
    secretEnvPrefixes: stringList(raw.secret_env_prefixes, ['LINE_API_']),
    rawRetention: numberOr(raw.raw_retention, 10, { min: 0, max: 1000, integer: true }),
    // 0 disables age-based cleanup of landed windows.
    windowRetentionDays: numberOr(raw.window_retention_days, 7, { min: 0, max: 3650 }),
    auditRetentionDays: numberOr(raw.audit_retention_days, 90, { min: 0, max: 3650, integer: true }),
    defaultTimezone: typeof raw.default_timezone === 'string' && raw.default_timezone.trim()
      ? raw.default_timezone.trim()
      : 'Asia/Shanghai',
    // 0 disables the periodic sweep (startup sweep still runs).
    sweepIntervalHours: numberOr(raw.cache_sweep_interval_hours, 24, { min: 0, max: 720 }),
  };
}
