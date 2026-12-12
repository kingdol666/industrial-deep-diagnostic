// 值班会话压缩器 (watchdog plan PR4) — deterministic, zero-LLM.
//
// `compactSession(entries, options)` reduces the line's append-only session
// log to a budgeted digest injected into the NEXT watch run's question. The
// compacted digest is also snapshotted next to the run so "what the model saw
// at round N" stays auditable.
//
// Invariants (plan I7):
//   - Same entries + same options ⇒ byte-identical {digest, text}. No clock,
//     no randomness: every time value comes from the entries themselves.
//   - The stats skeleton (counts / open incidents / dispatch totals) is never
//     trimmed away — the next round always knows what is outstanding.
//   - Trimming order is fixed: tail count → tail item text → rule histogram →
//     advisories → (final) raw clamp.
export const DIGEST_VERSION = 1;

const KINDS = ['cycle', 'dispatch', 'incident', 'system', 'compaction'];
const TAIL_TEXT_MAX = 200;
const HIST_LIMITS = [5, 3, 1];

function parseContent(entry) {
  const raw = entry.content;
  if (raw && typeof raw === 'object') return raw;
  const text = entry.content_json;
  if (typeof text === 'string') {
    try { return JSON.parse(text); } catch { return {}; }
  }
  return {};
}

/**
 * @param {Array<{seq:number,kind:string,title:string,created_at:string,content_text?:string,content?:object,content_json?:string}>} entries
 *   ascending seq order.
 */
export function compactSession(entries, { maxChars = 1600, tailEntries = 8 } = {}) {
  const sorted = [...entries].sort((a, b) => a.seq - b.seq);
  const stats = {
    total: sorted.length,
    by_kind: Object.fromEntries(KINDS.map((k) => [k, 0])),
    first_at: sorted[0]?.created_at ?? null,
    last_at: sorted[sorted.length - 1]?.created_at ?? null,
    cycles: { total: 0, last_at: null },
    alerts: { high_total: 0, warn_total: 0, by_rule: {} },
    incidents: {},
    dispatch: { total: 0, started: 0, skipped: 0, suppressed: 0, failed: 0, dispatched: 0 },
    last_advisories: [],
  };
  for (const entry of sorted) {
    if (Object.hasOwn(stats.by_kind, entry.kind)) stats.by_kind[entry.kind] += 1;
    const content = parseContent(entry);
    if (entry.kind === 'cycle') {
      stats.cycles.total += 1;
      stats.cycles.last_at = entry.created_at;
      const alerts = content.alerts;
      if (alerts && typeof alerts === 'object') {
        stats.alerts.high_total += Number(alerts.high) || 0;
        stats.alerts.warn_total += Number(alerts.warn) || 0;
        for (const [rule, n] of Object.entries(alerts.by_rule || {})) {
          stats.alerts.by_rule[rule] = (stats.alerts.by_rule[rule] || 0) + (Number(n) || 0);
        }
      }
    } else if (entry.kind === 'dispatch') {
      stats.dispatch.total += 1;
      const status = String(content.status || '');
      if (Object.hasOwn(stats.dispatch, status)) stats.dispatch[status] += 1;
      const advisory = content.advisory;
      if (advisory?.title) {
        stats.last_advisories.push({ decision_id: content.decision_id ?? null, title: String(advisory.title).slice(0, 120) });
        if (stats.last_advisories.length > 3) stats.last_advisories.shift();
      }
    } else if (entry.kind === 'incident') {
      const id = String(content.incident_id || entry.title || '');
      if (id) stats.incidents[id] = { status: String(content.status || 'open'), title: String(content.title || '').slice(0, 60) };
    }
  }

  const tailAll = sorted.slice(-Math.max(0, tailEntries)).map((entry) => ({
    seq: entry.seq,
    kind: entry.kind,
    title: String(entry.title || '').slice(0, 80),
    at: entry.created_at,
    text: String(entry.content_text || '').slice(0, TAIL_TEXT_MAX),
  }));

  const input = {
    from_seq: sorted.find((e) => e.kind !== 'compaction')?.seq ?? sorted[0]?.seq ?? 0,
    to_seq: sorted[sorted.length - 1]?.seq ?? 0,
    count: sorted.length,
  };

  // Deterministic rendering under a character budget with the fixed trim order.
  const trimmed = [];
  let tail = tailAll;
  let histLimit = HIST_LIMITS[0];
  let advisoryLimit = 3;
  let dropTailText = false;

  const histRows = () => Object.entries(stats.alerts.by_rule)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, histLimit);

  const openIncidents = () => Object.entries(stats.incidents)
    .filter(([, v]) => ['open', 'analyzing', 'advised'].includes(v.status))
    .map(([id, v]) => `${id}(${v.status})`);

  const render = () => {
    const lines = [];
    lines.push(`[值班会话摘要 v${DIGEST_VERSION}] 共 ${stats.total} 条（cycle ${stats.by_kind.cycle} / dispatch ${stats.by_kind.dispatch} / incident ${stats.by_kind.incident} / compaction ${stats.by_kind.compaction}）`);
    lines.push(`周期：首个 ${stats.first_at ?? '-'}，最近 cycle ${stats.cycles.last_at ?? '-'}`);
    const hist = histRows();
    lines.push(`告警累计：high ${stats.alerts.high_total} / warn ${stats.alerts.warn_total}${hist.length ? `；高频规则 ${hist.map(([r, n]) => `${r}×${n}`).join(', ')}` : ''}`);
    const open = openIncidents();
    lines.push(`进行中 incident：${open.length ? open.join(', ') : '无'}`);
    lines.push(`派单：总 ${stats.dispatch.total}（started ${stats.dispatch.started}/dispatched ${stats.dispatch.dispatched}/skipped ${stats.dispatch.skipped}/suppressed ${stats.dispatch.suppressed}/failed ${stats.dispatch.failed}）`);
    if (stats.last_advisories.length) {
      lines.push(`最近处方：${stats.last_advisories.slice(-advisoryLimit).map((a) => a.title).join('；')}`);
    }
    if (tail.length) {
      lines.push('最近动态：');
      for (const item of tail) {
        lines.push(`- #${item.seq} ${item.kind} ${item.at} ${item.title}${dropTailText || !item.text ? '' : ` — ${item.text}`}`);
      }
    }
    return lines.join('\n');
  };

  let text = render();
  const shrink = () => {
    if (tail.length > 0) { tail = tail.slice(1); trimmed.push('tail_drop'); return true; }
    if (!dropTailText && tailAll.some((t) => t.text)) { dropTailText = true; trimmed.push('tail_text'); return true; }
    if (histLimit > 1) { histLimit = HIST_LIMITS[HIST_LIMITS.indexOf(histLimit) + 1] ?? 1; trimmed.push('hist'); return true; }
    if (advisoryLimit > 1) { advisoryLimit = 1; trimmed.push('advisories'); return true; }
    return false;
  };
  let guard = 0;
  while (text.length > maxChars && guard < 10000) {
    if (!shrink()) break;
    text = render();
    guard += 1;
  }
  if (text.length > maxChars) text = text.slice(0, maxChars); // skeleton leads, so it survives

  return {
    digest: {
      v: DIGEST_VERSION,
      stats: {
        ...stats,
        alerts: { ...stats.alerts, by_rule: Object.fromEntries(histRows()) },
        last_advisories: stats.last_advisories.slice(-advisoryLimit),
      },
      tail,
      input,
      budget: { max_chars: maxChars, used_chars: text.length, tail_entries: tailEntries, trimmed },
    },
    text,
    input,
    trimmed,
  };
}
