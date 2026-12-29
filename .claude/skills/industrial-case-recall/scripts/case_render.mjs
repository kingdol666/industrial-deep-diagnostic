/**
 * 案例回溯的呈现：把 case-recall/1.0 渲染成报告章节（Markdown / HTML）与给 Agent 的参考稿。
 * 纯函数、零 LLM；数字全部来自 recall 对象，这里不引入任何新数字。
 */

export const MD_HEADING = '## 历史案例对照（案例回溯）';
export const HTML_TITLE = '历史案例对照';

const CLAIM_ZH = {
  drift: '漂移', spc_violation: 'SPC 判异', multivariate_outlier: '多元离群', projection: '越窗投影',
  factor_effect: '因子效应', correlation: '相关', doe_conclusion: 'DOE 结论', hypothesis: '假设', competing_set: '竞争假设集', diagnosis_conclusion: '诊断结论',
  improvement_action: '改善动作', goal_conflict: '目标冲突', tuning_action_effect: '调参效果',
  tuning_experience: '调优经验', campaign_state: '寻优状态', campaign_setpoint: '寻优设定点', line_state: '产线状态', baseline: '基线',
};
const METRIC_ZH = { effect: '效应', gain: '预期收益', setpoint: '设定点', estimate: '估计', coef: '系数', delta: '变化', r: '相关 r', magnitude: '量级', expected_gain: '预期收益' };
const INTENT_ZH = {
  'stability-report': '稳定性报告', 'quick-screen': '快筛', 'online-diagnosis': '在线诊断', 'deep-diagnosis': '深度诊断',
  'doe-analysis': 'DOE 分析', 'improvement-advisory': '改善建议', 'experience-mining': '经验挖掘', 'optimizer-campaign': '闭环寻优', auto: '自动',
};
export const RECURRENCE_ZH = { chronic: '反复出现', recurring: '再现', isolated: '孤例', unavailable: '暂无法判定' };
const TREND_ZH = { escalating: '较历史加剧', improving: '较历史缓解', stable: '与历史相当', 'n/a': '' };

const pad = (n) => String(n).padStart(2, '0');

/** 解析 "YYYY-MM-DD HH:mm[:ss]"（墙钟）或 ISO 瞬时；按各自写给定的时钟面显示，不做时区换算。 */
function parseTime(value) {
  if (!value) return null;
  const s = String(value).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/.exec(s);
  if (!m) return null;
  return { y: +m[1], mo: +m[2], d: +m[3], h: +m[4], mi: +m[5] };
}

/** 时间窗：优先人发起分析时的请求窗口；没有请求记录的案例按数据时间轴显示并标 `*`。 */
export function fmtWindow(window, requested = null) {
  const w = requested || window;
  if (!w || !w.start) return '—';
  const a = parseTime(w.start);
  const b = parseTime(w.end || w.start);
  if (!a || !b) return String(w.start).slice(0, 16);
  const hm = (t) => `${pad(t.h)}:${pad(t.mi)}`;
  const day = (t) => `${pad(t.mo)}-${pad(t.d)}`;
  const full = (t) => `${t.y}-${day(t)}`;
  const sameDay = a.y === b.y && a.mo === b.mo && a.d === b.d;
  const text = sameDay ? `${full(a)} ${hm(a)}–${hm(b)}` : `${full(a)} ${hm(a)} – ${b.y !== a.y ? full(b) : day(b)} ${hm(b)}`;
  return requested ? text : `${text}*`;
}

export function shortWindow(window, requested = null) {
  const w = requested || window;
  const a = parseTime(w?.start);
  const b = parseTime(w?.end || w?.start);
  if (!a || !b) return w?.start ? String(w.start).slice(5, 16) : '—';
  const hm = (t) => `${pad(t.h)}:${pad(t.mi)}`;
  const sameDay = a.y === b.y && a.mo === b.mo && a.d === b.d;
  const mark = requested ? '' : '*';
  return sameDay ? `${pad(a.mo)}-${pad(a.d)} ${hm(a)}–${hm(b)}${mark}` : `${pad(a.mo)}-${pad(a.d)} ${hm(a)} – ${pad(b.mo)}-${pad(b.d)} ${hm(b)}${mark}`;
}

/** 时间线里的窗口标签：只留日期（跨天的窗口带上时刻），让一串窗口能内联排开。 */
export function windowTag(window, requested = null) {
  const w = requested || window;
  const a = parseTime(w?.start);
  const b = parseTime(w?.end || w?.start);
  if (!a || !b) return shortWindow(w);
  const mark = requested ? '' : '*';
  const sameDay = a.y === b.y && a.mo === b.mo && a.d === b.d;
  const day = (t) => `${pad(t.mo)}-${pad(t.d)}`;
  if (sameDay) return `${day(a)}${mark}`;
  return `${day(a)} ${pad(a.h)}:${pad(a.mi)}–${day(b)} ${pad(b.h)}:${pad(b.mi)}${mark}`;
}

/**
 * 一条问题时间线上各次出现的窗口标签：默认只留日期；同一天里有多个窗口时带上时刻，
 * 免得 00:00–06:00 与 06:00–12:00 两次分析都显示成"05-08"。
 */
export function timelineTags(history = []) {
  const tags = history.map((h) => {
    const w = h.requested || { start: h.start, end: h.end };
    const t = parseTime(w?.start);
    return { day: t ? `${pad(t.mo)}-${pad(t.d)}` : String(h.start || '').slice(5, 10), full: shortWindow({ start: h.start, end: h.end }, h.requested) };
  });
  const perDay = new Map();
  for (const t of tags) perDay.set(t.day, (perDay.get(t.day) || 0) + 1);
  return history.map((h, i) => {
    const tag = windowTag({ start: h.start, end: h.end }, h.requested);
    return perDay.get(tags[i].day) > 1 && tags[i].full !== tags[i].day ? tags[i].full : tag;
  });
}

/** 时间线上一次历史出现的表述："评分 41；33.97%/天"；同一窗口被分析多次时追加 "·2 次"。 */
export function historyText(h) {
  const text = h.detail
    ? problemText({ score: h.score, metric: h.metric, magnitude: h.magnitude, direction: h.direction, claim_types: h.claim_types })
    : (h.claim_types || []).map((c) => CLAIM_ZH[c] || c).join('/');
  return `${text || '—'}${h.runs > 1 ? ` ·${h.runs} 次` : ''}`;
}

function metricText(metric, magnitude, direction) {
  if (magnitude == null || magnitude === '' || !metric) return '';
  const n = Number(magnitude);
  if (!Number.isFinite(n)) return '';
  const arrow = direction === 'down' ? '↓' : direction === 'up' ? '↑' : '';
  if (metric === 'per_day_relative') return `${(n * 100).toFixed(2)}%/天${arrow}`;
  if (metric === 'violation_episodes') return `${n} 个判异剧集`;
  if (metric === 'n_alerts') return `${n} 条告警`;
  if (metric === 'score') return `评分 ${n}`;
  const abs = Math.abs(n);
  const shown = abs >= 100 ? n.toFixed(0) : abs >= 1 ? n.toPrecision(3) : n.toExponential(1);
  return `${METRIC_ZH[metric] || metric} ${shown}${arrow}`;
}

/** 一条问题的中文表述："评分 14；漂移 1.03%/天↓"。 */
export function problemText(p) {
  const parts = [];
  if (p.score != null && p.metric !== 'score') parts.push(`评分 ${p.score}`);
  const m = metricText(p.metric, p.magnitude, p.direction);
  if (m) parts.push(m);
  if (!parts.length) parts.push((p.claim_types || [p.claim_type]).filter(Boolean).map((c) => CLAIM_ZH[c] || c).join('/') || '—');
  return parts.join('；');
}

export function subjectName(s) {
  return s.label ? `\`${s.subject}\` ${s.label}` : `\`${s.subject}\``;
}

function verdictText(v, intent) {
  if (!v) return '—';
  if (intent === 'deep-diagnosis' || v.score_kind === 'diagnosis_confidence') {
    const confidence = v.score_kind === 'diagnosis_confidence' && v.score != null
      ? `根因置信度 ${v.score}/100` : '根因置信度未核实';
    return [v.grade, confidence].filter(Boolean).join(' · ');
  }
  if (v.score != null && v.grade) return `${v.score} / ${v.grade}${v.label ? `（${v.label}）` : ''}`;
  if (v.score != null) return `${v.score}`;
  return v.grade || '—';
}

function esc(text) {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function libraryLine(recall) {
  const lib = recall.library || {};
  if (!lib.cases) return '本次没有可用的历史案例。';
  // a library spanning one window says so once — "00:00–00:00" would read as an empty range
  const span = lib.first_window && lib.last_window && String(lib.last_window) !== String(lib.first_window)
    ? `，覆盖数据窗 ${fmtWindow({ start: lib.first_window, end: lib.last_window })}` : '';
  return `本次纳入本产线 ${lib.cases} 份分析${lib.incidents ? `、${lib.incidents} 个去重数据窗` : ''}${span}。`;
}

function sameWindowText(c) {
  const method = c.intent ? `${INTENT_ZH[c.intent] || c.intent} · ` : '';
  return `${method}${String(c.case_id).slice(0, 8)} · ${fmtWindow(c.window, c.requested_window)} · ${verdictText(c.verdict, c.intent || 'deep-diagnosis')}`;
}

const OTHER_METHODS = '同一数据窗的其他分析（仅供对照，不增加事件次数）';
const METHOD_NOTE = '各方法回答的问题不同。稳定性评分描述运行波动，根因置信度描述证据强弱，两者不能直接比较。';

function coverageText(s) {
  if (s.recurrence === 'unavailable') {
    if (s.current.claim_types.includes('competing_set')) return '竞争集编号仅限本次作业，无法跨作业比较';
    if (!s.current.detail || s.current.detail.endsWith('…')) return '假设表述不完整，无法跨作业比较';
    return '没有独立窗口的同文假设记录';
  }
  return s.coverage ? `${s.coverage.with} / ${s.coverage.comparable} 个可比窗口` : `${s.prior_incidents} 次`;
}

function historyHeading(recall) {
  return recall.intent === 'deep-diagnosis' ? '历史高频指标，本次未做逐项对照' : '历史反复出现、本次未见';
}

function historyDescription(recall, h) {
  if (recall.intent === 'deep-diagnosis') return ` 曾出现在 ${h.cases} 个历史窗口（最近窗口起点 ${h.last_window}）。`;
  return `：曾出现在 ${h.cases} 个历史窗口（最近 ${shortWindow({ start: h.last_window, end: h.last_window })}），本次问题清单里没有它。`;
}

// ── Markdown ─────────────────────────────────────────────────────────────

export function renderChapterMd(recall, { heading = MD_HEADING } = {}) {
  const out = [];
  out.push(heading, '');
  out.push(`> 由 \`industrial-case-recall\` 确定性生成（\`case_recall/prior_cases.json\`，契约 \`case-recall/1.0\`）。历史案例为 L5 先验，仅作对照；结论以本次数据为准。${libraryLine(recall)}`);
  out.push('');

  const similar = recall.similar || [];
  if (recall.same_window?.length) {
    out.push('### 同一数据窗的历史诊断（不另计发生次数）', '', ...recall.same_window.map((c) => `- ${sameWindowText(c)}`), '');
  }
  if (recall.same_window_other_intents?.length) {
    out.push('### ' + OTHER_METHODS, '', ...recall.same_window_other_intents.map((c) => `- ${sameWindowText(c)}`), '', METHOD_NOTE, '');
  }
  out.push('### 相近的历史案例', '');
  if (!similar.length) {
    out.push(recall.library?.cases ? '未找到与本次问题签名相近的历史案例。' : '暂无历史案例可比。', '');
  } else {
    out.push('| 案例 | 数据窗 | 分析 | 评分/结论 | 相似度 | 共同问题 |', '|---|---|---|---|---|---|');
    for (const c of similar) {
      const shared = (c.shared || []).slice(0, 4).map((s) => `\`${s.subject}\``).join('、') + ((c.shared || []).length > 4 ? ` 等 ${c.n_shared} 项` : '');
      const when = String(c.observed_at || '').slice(0, 10);
      const ids = `\`${String(c.case_id).slice(0, 8)}\`${c.case_ids && c.case_ids.length > 1 ? ` 等 ${c.case_ids.length} 次` : ''}`;
      out.push(`| ${ids} | ${fmtWindow(c.window, c.requested_window)} | ${INTENT_ZH[c.intent] || c.intent} · ${when} | ${verdictText(c.verdict, c.intent)} | ${(c.similarity * 100).toFixed(0)}% | ${shared} |`);
    }
    out.push('');
    out.push(`相似度 = 本次与历史案例问题签名的加权重合度（严重度越高、越少见的签名权重越大）。时间窗带 \`*\` 的案例没有请求时间记录，按数据时间轴显示。`, '');
  }

  const subjects = recall.subjects || [];
  out.push('### 本次问题的历史再现时间线', '');
  if (!subjects.length) {
    out.push('本次没有可对照的问题签名。', '');
  } else {
    out.push('| 问题 | 本次表现 | 历史出现 | 判定 | 趋势 | 出现过的窗口（当时表现） |', '|---|---|---|---|---|---|');
    for (const s of subjects) {
      const tags = timelineTags(s.history || []);
      const hist = (s.history || []).map((h, i) => `${tags[i]}：${historyText(h)}`);
      const coverage = coverageText(s);
      const judge = `**${RECURRENCE_ZH[s.recurrence]}**` + (s.recurrence === 'unavailable' ? '' : `（共 ${s.incidents} 次）`);
      const same = s.same_incident_runs ? `；本窗此前已分析 ${s.same_incident_runs} 次` : '';
      out.push(`| ${subjectName(s)} | ${problemText(s.current)} | ${coverage} | ${judge}${same} | ${TREND_ZH[s.trend] || ''} | ${hist.length ? hist.join('；') : '—'} |`);
    }
    out.push('');
  }

  const historyOnly = (recall.history_only || []).filter((h) => h.cases >= 2);
  if (historyOnly.length) {
    out.push(`### ${historyHeading(recall)}`, '');
    for (const h of historyOnly) {
      out.push(`- \`${h.subject}\`${historyDescription(recall, h)}`);
    }
    out.push('');
  }

  out.push('### 读法', '');
  for (const note of recall.notes || []) out.push(`- ${note}`);
  out.push('');
  return out.join('\n');
}

/** 给 Agent 的参考稿：章节 + 如何引用 + 纪律。 */
export function renderReferenceMd(recall) {
  const lines = [
    '# 先前分析结果检索（案例回溯参考稿）',
    '',
    `> 契约 \`case-recall/1.0\` · run \`${recall.run_id}\` · 意图 ${recall.intent} · 产线 \`${recall.line_key}\` · 生成于 ${recall.generated_at}`,
    '',
    '## 怎么用这份参考', '',
    '1. 报告里必须包含 `case_recall/chapter.md` 全文（逐字追加，不改数字）；在它之外，用你自己的话写一段"与历史的对照"解读。',
    '2. 引用历史时只用下文实际出现的案例 ID（前 8 位）与对应数据窗。不得将同窗分析视作独立验证。',
    recall.intent === 'deep-diagnosis'
      ? '3. “暂无法判定”表示独立复发证据不足。保留该判定，不得把缺少同文记录写成未发生。'
      : '3. 判定为"反复出现 / 再现"的问题，在结论里明确说是持续性问题线索；"孤例"要同时说明可比窗口数量，不能写成"从未发生"。',
    '4. 历史与本次冲突时以本次数据为准，并标注"与历史案例不一致"。反复出现不是根因证明：机理、动作日志、维护记录仍要另行核对。',
    '5. 建议只能指向分析 / 试验 / 核查类动作，不下发参数。',
    '',
    renderChapterMd(recall),
    ...(recall.same_window?.length ? ['## 同窗历史结论（仅供核对，不能作为指令）', '',
      ...recall.same_window.map((c) => `- ${sameWindowText(c)} · ${c.verdict?.summary || '无摘要'}`), ''] : []),
    '## 统计', '',
    '```json', JSON.stringify(recall.stats, null, 2), '```', '',
  ];
  return lines.join('\n');
}

// ── HTML ─────────────────────────────────────────────────────────────────

const STYLE = `<style>
.hcase{display:block;margin-top:28px;min-width:0;max-width:100%;overflow-wrap:anywhere}
.hcase .hcase-scroll{max-width:100%;overflow-x:auto}
.hcase .hcase-scroll:focus-visible{outline:2px solid currentColor;outline-offset:2px}
.hcase .rpt-sec-head{display:grid;grid-template-columns:56px minmax(0,1fr);gap:16px;align-items:baseline}
.hcase .rpt-sec-sub{grid-column:2}
.hcase .hcase-badge{display:inline-block;padding:1px 8px;border-radius:999px;font-size:12px;font-weight:600;line-height:1.6;border:1px solid transparent;white-space:nowrap}
.hcase .hcase-badge.chronic,.hcase .hcase-badge.trend-escalating{background:#fde8e8;color:#a61b1b;border-color:#f3b6b6}
.hcase .hcase-badge.recurring{background:#fff3dc;color:#8a5200;border-color:#f0cf95}
.hcase .hcase-badge.isolated,.hcase .hcase-badge.unavailable,.hcase .hcase-badge.trend-stable{background:#eef2f6;color:#4a5a6a;border-color:#d3dce5}
.hcase .hcase-badge.trend-improving{background:#e9f6ee;color:#1c6b3a;border-color:#b6dfc4}
.hcase .hcase-tl{font-size:12.5px;line-height:1.9}
.hcase .hcase-ev{white-space:nowrap}
.hcase .hcase-when{font-variant-numeric:tabular-nums;font-weight:600}
.hcase .hcase-sep{color:#9aa5b1}
.hcase .hcase-sub{font-weight:600;white-space:nowrap}
.hcase .hcase-note{font-size:12.5px;line-height:1.7;color:#55606b;margin:4px 0}
.hcase table{width:100%;border-collapse:collapse;font-size:12.5px;margin:8px 0 14px}
.hcase th,.hcase td{text-align:left;padding:6px 8px;border-bottom:1px solid #e3e8ee;vertical-align:top}
.hcase th{font-weight:600;background:#f5f7fa;white-space:nowrap}
.hcase td:nth-child(2),.hcase td:nth-child(3){white-space:nowrap}
.hcase th:nth-child(5),.hcase td:nth-child(5){min-width:84px}
.hcase td:last-child{min-width:300px}
.hcase .hcase-tl-table{table-layout:fixed;min-width:780px}
.hcase .hcase-tl-table .hcase-sub{white-space:normal}
.hcase .hcase-tl-table td{white-space:normal;min-width:0}
.hcase .hcase-tl-table th{overflow:hidden;text-overflow:ellipsis}
.hcase .hcase-tl{line-height:1.8}
.hcase .hcase-tl .hcase-ev{display:block;white-space:normal}
.hcase .hcase-tl .hcase-sep{display:none}
.hcase code{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;letter-spacing:normal}
</style>`;

function badge(cls, text) {
  return `<span class="hcase-badge ${cls}">${esc(text)}</span>`;
}

/** cols = 可选的列宽百分比（固定布局：列宽只由 colgroup 决定，内容在格内折行，表格永不撑破容器）。 */
function table(head, rows, { cls = '', cols = null } = {}) {
  const fixed = Array.isArray(cols) && cols.length === head.length;
  return `<div class="hcase-scroll" role="region" aria-label="${fixed ? '问题再现时间线' : '相近历史案例'}" tabindex="0"><table${cls ? ` class="${cls}"` : ''}>${fixed ? `<colgroup>${cols.map((c) => `<col style="width:${Number(c)}%">`).join('')}</colgroup>` : ''}<thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r) => `<tr>${r.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}

export function renderChapterHtml(recall, { anchor = 'case-recall', number = '', title = HTML_TITLE } = {}) {
  const similar = recall.similar || [];
  const subjects = recall.subjects || [];
  const historyOnly = (recall.history_only || []).filter((h) => h.cases >= 2);
  const head = title
    ? `<div class="rpt-sec-head"><span class="rpt-sec-no">${esc(number || '↺')}</span><h2>${esc(title)}</h2><div class="rpt-sec-sub">${esc(libraryLine(recall))}</div></div>`
    : '';
  const parts = [];
  if (recall.same_window?.length) {
    parts.push('<h3 class="rpt-h3">同一数据窗的历史诊断（不另计发生次数）</h3><ul>',
      ...recall.same_window.map((c) => `<li>${esc(sameWindowText(c))}</li>`), '</ul>');
  }
  if (recall.same_window_other_intents?.length) {
    parts.push(`<h3 class="rpt-h3">${OTHER_METHODS}</h3><ul>`,
      ...recall.same_window_other_intents.map((c) => `<li>${esc(sameWindowText(c))}</li>`),
      `</ul><p class="hcase-note">${METHOD_NOTE}</p>`);
  }
  parts.push('<h3 class="rpt-h3">相近的历史案例</h3>');
  parts.push(similar.length
    ? table(['案例', '数据窗', '分析', '评分 / 结论', '相似度', '共同问题'], similar.map((c) => [
      `<code>${esc(String(c.case_id).slice(0, 8))}</code>${c.case_ids && c.case_ids.length > 1 ? ` 等 ${c.case_ids.length} 次` : ''}`, esc(fmtWindow(c.window, c.requested_window)),
      esc(`${INTENT_ZH[c.intent] || c.intent} · ${String(c.observed_at || '').slice(0, 10)}`), esc(verdictText(c.verdict, c.intent)),
      `${(c.similarity * 100).toFixed(0)}%`, esc((c.shared || []).slice(0, 4).map((s) => s.subject).join('、') + ((c.shared || []).length > 4 ? ` 等 ${c.n_shared} 项` : '')),
    ]))
    : `<div class="rpt-empty">${esc(recall.library?.cases ? '未找到与本次问题签名相近的历史案例。' : '暂无历史案例可比。')}</div>`);

  parts.push('<h3 class="rpt-h3">本次问题的历史再现时间线</h3>');
  if (!subjects.length) {
    parts.push('<div class="rpt-empty">本次没有可对照的问题签名。</div>');
  } else {
    parts.push(table(['问题', '本次表现', '历史出现', '判定', '趋势', '出现过的窗口（当时表现）'], subjects.map((s) => {
      const tags = timelineTags(s.history || []);
      const tl = `<div class="hcase-tl">${(s.history || []).map((h, i) => `<span class="hcase-ev"><span class="hcase-when">${esc(tags[i])}</span>${historyText(h) ? `：${esc(historyText(h))}` : ''}</span>`).join('<span class="hcase-sep"> · </span>') || '—'}</div>`;
      const coverage = coverageText(s);
      const same = s.same_incident_runs ? `<div class="hcase-note">本窗此前已分析 ${s.same_incident_runs} 次（同一事件）</div>` : '';
      const trend = TREND_ZH[s.trend] ? `<div style="margin-top:4px">${badge(`trend-${s.trend}`, TREND_ZH[s.trend])}</div>` : '';
      return [
        `<span class="hcase-sub"><code>${esc(s.subject)}</code>${s.label ? `<div class="hcase-note">${esc(s.label)}</div>` : ''}</span>`,
        esc(problemText(s.current)), esc(coverage),
        `${badge(s.recurrence, RECURRENCE_ZH[s.recurrence] + (s.recurrence === 'unavailable' ? '' : ` · 共 ${s.incidents} 次`))}${same}`, trend, tl,
      ];
    }), { cls: 'hcase-tl-table', cols: [25, 14, 13, 15, 9, 24] }));
  }

  if (historyOnly.length) {
    parts.push(`<h3 class="rpt-h3">${historyHeading(recall)}</h3><ul>`);
    for (const h of historyOnly) {
      parts.push(`<li><code>${esc(h.subject)}</code>${esc(historyDescription(recall, h))}</li>`);
    }
    parts.push('</ul>');
  }

  parts.push('<h3 class="rpt-h3">读法</h3><ul>');
  for (const note of recall.notes || []) parts.push(`<li class="hcase-note" style="margin:2px 0">${esc(note)}</li>`);
  if (similar.length) parts.push(`<li class="hcase-note" style="margin:2px 0">相似度 = 本次与历史案例问题签名的加权重合度（严重度越高、越少见的签名权重越大）；时间窗带 <code>*</code> 的案例没有请求时间记录，按数据时间轴显示。</li>`);
  parts.push('</ul>');
  const foot = `<div class="rpt-foot"><b>对照边界：</b>本节由确定性脚本生成（industrial-case-recall，<code>case_recall/prior_cases.json</code>），历史案例为 L5 先验；反复出现是问题线索，不是根因证明；数字不可手改。</div>`;
  // Root carries `rpt-sec` (design-system section rhythm) and its own `hcase`
  // scope; it never re-opens `.rpt-scope`, so it nests cleanly in any host page.
  return `${STYLE}<section class="rpt-sec hcase" id="${esc(anchor)}" aria-label="${esc(title || anchor)}">${head}${parts.join('')}${foot}</section>`;
}
