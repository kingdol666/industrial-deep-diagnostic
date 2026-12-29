// These fields belong to the reporter. B4 keeps the original diagnosis separately.
const fields = new Map([
  ['结论', 'conclusion'], ['影响', 'impact'], ['依据', 'evidence'], ['先做什么', 'next_step'],
]);

export function readerBrief(markdown) {
  const section = markdown.split(/^##\s+/m).slice(1).find(s => /^[^\n]*执行摘要/.test(s));
  const result = {};
  for (const line of (section || '').split(/\r?\n/)) {
    const match = line.trim().match(/^(?:[-*]\s+)?\*\*(结论|影响|依据|先做什么)[：:]?\*\*[：:]?\s*(.+)$/);
    if (!match) continue;
    const field = fields.get(match[1]);
    if (field in result || !match[2].trim()) return null;
    result[field] = match[2].trim();
  }
  return Object.keys(result).length === fields.size ? result : null;
}

export function summaryDrift(markdown, summary, plots) {
  // Legacy summaries predate the four reading lines.
  if (!summary?.reader_brief) return [];
  const brief = readerBrief(markdown);
  const changed = Array.from(fields.values()).filter(k => !brief || brief[k] !== summary.reader_brief[k]);
  if (Array.isArray(plots) && summary.figure_count !== plots.length) changed.push('figure_count');
  return changed;
}

export function embeddedFigures(markdown) {
  const names = new Set();
  const content = markdown.replace(/^\s*(?:\x60{3}|~{3})[^\n]*\n[\s\S]*?^\s*(?:\x60{3}|~{3})\s*$/gm, '')
    .replace(/<!--[\s\S]*?-->/g, '').replace(/\x60[^\x60\n]*\x60/g, '');
  for (const [, file] of content.matchAll(/!\[[^\]\n]*\]\(\s*<?(?:\.\/)?03_figures\/([^>\n]+?\.png)>?(?:\s+"[^"\n]*")?\s*\)/gi)) {
    try { names.add(decodeURIComponent(file)); } catch { names.add(file); }
  }
  return names;
}
