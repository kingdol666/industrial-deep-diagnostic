// Dispatch routing rules (watchdog plan PR5) — PURE functions, zero I/O.
//
// Inputs are the existing sentinel alert fields only (check_type, rule_name,
// severity, parameter, evidence.contributing_params). Same alert + same policy
// overrides ⇒ same route, and every step appends a trace entry so a decision
// can always answer "why was it routed there" (plan I2).
import { createHash } from 'node:crypto';

// Sentinel emits info/warn/high for drift projection and `critical` for
// WINDOW_OUT_OF_RANGE; an unranked severity would sort below warn and could
// never satisfy a `>= high` gate.
const SEVERITY_RANK = { info: 0, warn: 1, high: 2, critical: 3 };
export { SEVERITY_RANK };

function sha1(text) {
  return createHash('sha1').update(text).digest('hex');
}

/** Alert identity: rule|group|params|direction (stable under param reordering). */
export function alertSignature(alert) {
  const rule = String(alert?.rule_name ?? 'UNKNOWN');
  const group = String(alert?.group ?? '__ALL__');
  const contributing = (alert?.evidence?.contributing_params ?? []).map((p) => p?.name).filter(Boolean);
  const params = contributing.length ? contributing : (alert?.parameter ? [alert.parameter] : []);
  const sorted = [...new Set(params.map(String))].sort();
  const direction = directionOf(alert);
  return sha1([rule, group, sorted.join(','), direction].join('|'));
}

/**
 * Direction comes from the z-signs of the contributing parameters (deterministic
 * order by name) — mirror pairs would otherwise cancel in a raw sum.
 */
export function directionOf(alert) {
  const cps = [...(alert?.evidence?.contributing_params ?? [])]
    .filter((p) => p && p.name !== undefined)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const z = cps.find((p) => Number.isFinite(p.z_robust))?.z_robust;
  if (Number.isFinite(z)) return z > 0 ? 'up' : z < 0 ? 'down' : 'flat';
  return '';
}

export function severityAtLeast(alert, min) {
  return (SEVERITY_RANK[alert?.severity] ?? 0) >= (SEVERITY_RANK[min] ?? 0);
}

/** Default route table (plan §5). Each entry returns the winning rule. */
export const DEFAULT_ROUTES = Object.freeze([
  {
    id: 'R1',
    when: (a) => a?.check_type === 'multivariate' && severityAtLeast(a, 'high'),
    intent: 'deep-diagnosis',
    reason: 'R1 多变量联合超限 → 根因分析',
  },
  {
    id: 'R2',
    when: (a) => a?.check_type === 'spc'
      && ['NELSON_R1', 'NELSON_R5', 'NELSON_R6'].includes(a?.rule_name)
      && severityAtLeast(a, 'high'),
    intent: 'quick-screen',
    reason: 'R2 单变量形态告警首发 → 立即加密快筛观察',
  },
  {
    id: 'R4',
    // The sentinel contract emits check_type `window_projection` (never
    // `projection`); info-level projections stay on the board via R5.
    when: (a) => a?.check_type === 'window_projection' && severityAtLeast(a, 'warn'),
    intent: 'improvement-advisory',
    reason: 'R4 漂移投影触限 → 提前处方',
  },
  {
    id: 'R5',
    when: () => true,
    intent: null,
    reason: 'R5 低严重度 → 仅入看板不派单',
  },
]);

function matchesRule(match, alert) {
  if (!match || typeof match !== 'object') return true;
  if (match.rule_name !== undefined && match.rule_name !== alert?.rule_name) return false;
  if (match.check_type !== undefined && match.check_type !== alert?.check_type) return false;
  if (match.parameter !== undefined && match.parameter !== alert?.parameter) return false;
  if (match.severity_min !== undefined && !severityAtLeast(alert, match.severity_min)) return false;
  return true;
}

/**
 * @param {object} alert sentinel alert
 * @param {{overrides?: Array<{match?:object,intent:string,priority?:number}>,
 *          escalated?: boolean, escalateTo?: string|null}} options
 * @returns {{rule:string,intent:string|null,reason:string,trace:object[]}}
 */
export function routeAlert(alert, { overrides = [], escalated = false, escalateTo = null } = {}) {
  const trace = [];
  if (escalated && escalateTo) {
    trace.push({ rule: 'R3', matched: true, intent: escalateTo, reason: '复发告警（第 2+ 窗仍 high）→ 升级处方' });
    return { rule: 'R3', intent: escalateTo, reason: trace[0].reason, trace };
  }
  const ordered = overrides
    .map((entry, index) => ({ ...entry, _index: index }))
    .sort((a, b) => (Number(b.priority) || 50) - (Number(a.priority) || 50) || a._index - b._index);
  for (const override of ordered) {
    const matched = matchesRule(override.match, alert);
    trace.push({ rule: 'override', matched, intent: override.intent, match: override.match ?? {} });
    if (matched) {
      return {
        rule: 'override',
        intent: override.intent,
        reason: `策略覆盖命中（priority ${override.priority ?? 50}）`,
        trace,
      };
    }
  }
  for (const rule of DEFAULT_ROUTES) {
    if (rule.when(alert)) {
      trace.push({ rule: rule.id, matched: true, intent: rule.intent, reason: rule.reason });
      return { rule: rule.id, intent: rule.intent, reason: rule.reason, trace };
    }
  }
  // Unreachable (R5 is the catch-all), but keep the contract total.
  trace.push({ rule: 'R5', matched: true, intent: null, reason: '无匹配规则' });
  return { rule: 'R5', intent: null, reason: '无匹配规则', trace };
}
