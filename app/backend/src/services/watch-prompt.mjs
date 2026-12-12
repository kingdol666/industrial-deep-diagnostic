// Watch prompt construction (watchdog plan PR3).
//
// Unattended runs must never park on human input: the fixed discipline block
// below is appended to EVERY watch question, and the runner refuses to wait on
// ask-blocks (the engine side simply never receives an answer). The task brief
// is the operator's own text — template variables are substituted, unknown
// names survive verbatim (the policy API already flags them as hints).
const TEMPLATE_RE = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;

export const WATCH_NO_ASK_DISCIPLINE = [
  '【无人值守纪律（必须遵守）】',
  '1) 禁止调用 AskUserQuestion 或任何需要人工等待的工具/块；遇到不确定之处按保守假设继续，并在报告的“假设与保守项”小节逐条声明。',
  '2) 结论中的每个数字必须来自脚本输出，禁止编造或沿用未验证的旧数字。',
  '3) 先读 .claude/skills/industrial-watch-dispatch/SKILL.md 并按其协议 W 执行快筛：记忆检索 → profile/baseline/watch → 告警与漂移结论 → 固定报告结构。',
  '4) 本轮完成后，用 idd_memory 的 memory_propose 提交 1–2 条本轮观察（由产线工程师人工审核后才可复用）。',
].join('\n');

/** Substitute known {{var}} placeholders; unknown placeholders are left intact. */
export function renderWatchTaskBrief(brief, vars = {}) {
  return String(brief ?? '').replace(TEMPLATE_RE, (match, name) => (
    Object.hasOwn(vars, name) ? String(vars[name] ?? '') : match
  ));
}

/**
 * Build the watch run's `question`: rendered task brief + unattended discipline.
 * `window` carries the validated pull window ({from,to,rows}) — the digest
 * arrives in PR4 and is labelled when absent.
 */
export function buildWatchQuestion({ taskBrief, lineName, window, date, sessionDigest }) {
  const vars = {
    line_name: lineName ?? '',
    window_from: window?.from ?? '',
    window_to: window?.to ?? '',
    window_rows: window?.rows ?? '',
    date: date ?? '',
    session_digest: sessionDigest ?? '（暂无值班会话摘要）',
  };
  return `${renderWatchTaskBrief(taskBrief, vars)}\n\n${WATCH_NO_ASK_DISCIPLINE}`;
}
