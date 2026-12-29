import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

// Old alerts identify a file. Only examine known artifacts inside this run,
// never an arbitrary path from agent-authored content.
function readText(root, name) {
  try {
    const file = realpathSync(join(root, name));
    if (!file.startsWith(root + sep) || statSync(file).size > 32 * 1024 * 1024) return null;
    return readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  } catch { return null; }
}

function readArtifact(root, name) {
  try { return JSON.parse(readText(root, name)); } catch { return null; }
}

export function sameWatchInput(alert, baseline) {
  if (alert?.mode !== 'watch' || alert.baseline?.mode !== 'prior') return false;
  const input = alert.source?.sha256;
  return Boolean(input && [
    alert.baseline.history_csv_sha256,
    baseline?.generated_from?.history_csv_sha256,
    baseline?.provenance?.input_sha256,
  ].includes(input));
}

export function watchEvidenceIssue(runDir) {
  const root = realpathSync(runDir);
  const alert = readArtifact(root, 'sentinel/alert.json');
  if (!alert?.source || !Array.isArray(alert.alerts) || !['prior', 'self'].includes(alert.baseline?.mode)) {
    return 'invalid_watch_alert';
  }
  if (alert.mode !== 'watch' || alert.baseline.mode !== 'prior') return null;
  const known = ['sentinel/watch_baseline.json', 'watch_baseline.json'];
  const named = String(alert.baseline.path || '').replaceAll('\\', '/');
  const matching = known.find(file => named.endsWith('/' + file) || named === file);
  if (sameWatchInput(alert, matching && readArtifact(root, matching))) return 'baseline_reuses_watch_input';
  return null;
}

// Shape checks only for explicit whole-window claims. Per-rule counts, raw
// input width and historical windows have different denominators.
const TOTALS = [
  /(?:^|[,:·(]|本窗(?:口)?|本次(?:快筛|筛查)?|全窗|本班)\s*(?:但)?(?:总告警数|告警总(?:数|量|计)|告警条数|告警数量|告警数|告警合计|告警量(?:很大)?)\s*(?:为|是|:|=)?\s*(\d+)(?!\d|\.\d|%)/gi,
  /(?:^|[,:·(]|本窗(?:口)?|本次(?:快筛|筛查)?|全窗|本班)\s*(?:共计?|总计|合计|完整|累计)?\s*(?:发现|产生|触发|检出|记录)?\s*(\d+)\s*条告警/g,
  /(?:^|[,:·(]|本窗(?:口)?|本次|全窗|本班)\s*告警\s*(?:共计?|:|=|为)?\s*(\d+)\s*条/g,
  /(?:^alerts?\s*[:=]|\b(?:total alerts?|alert (?:count|total)|alerts? in total)\s*(?:is|were|:|=)?)\s*(\d+)(?!\d|\.\d|%)/gi,
  /^(?:(?:this window|we|the screen)\s+)?(?:(?:detected|recorded|generated|found|total:|in total,?)\s+)?(?:a total of\s+)?(\d+)\s+(?:total )?alerts?\b/gi,
];
const PARAMETERS = [
  /(?:告警(?:涉及)?(?:参数|测点|通道)(?:数量|数)?|涉及告警的(?:测点|参数|通道)数|按非空\s*parameter\s*去重)\s*(?:为|:|=)\s*(\d+)(?!\d|\.\d|%)/gi,
  /\b(?:affected|alerting|flagged)\s+(?:parameters?|sensors?|channels?|tags?)\s*(?:count)?\s*[:=]\s*(\d+)(?!\d|\.\d|%)/gi,
];
const COVERAGE = [
  /(?:涉及|覆盖|来自|影响)\s*(?:共|了)?\s*(\d+)\s*(?:路|个|项)?\s*(?:不同|唯一|去重)?\s*(?:参数|测点|通道|传感器)/g,
  /\b(?:across|affecting|involving|covering|on|from)\s+(\d+)\s+(?:(?:unique|distinct|different|affected)\s+)?(?:parameters?|sensors?|channels?|tags?)\b/gi,
];

function checkClaims(text, alerts, issues) {
  const parameters = new Set(alerts.map(a => a?.parameter)
    .filter(p => typeof p === 'string' && p.trim()).map(p => p.trim()));
  function check(line, patterns, kind, expected) {
    let first;
    for (const pattern of patterns) {
      for (const match of line.matchAll(pattern)) {
        if (!first || match.index < first.index) first = match;
        const reported = Number(match[1]);
        if (reported !== expected) issues.add('watch_' + kind + '_count_mismatch: expected=' + expected + ' reported=' + reported);
      }
    }
    return first;
  }
  for (const raw of text.split(/\r?\n/)) {
    if (/^\s*\|/.test(raw)) continue; // per-signal and timeline tables
    const plain = raw.normalize('NFKC').replace(/[*\x60]/g, '').replace(/\s+/g, ' ').replace(/^\s*(?:[-+>#]+|\d+[.)、])\s*/, '')
      .replace(/(\d),(?=\d{3}\b)/g, '$1');
    for (const sentence of plain.split(/[。;!?]|\.\s+/)) {
      const line = sentence.trim();
      if (/(?:上次|上窗|上个窗口|历史|此前|\b(?:historical|previous|prior|past)\b)/i.test(line)) continue;
      if (/^(?:(?:high|critical|warn|info)\b|高[级危]|预警级|其中)/i.test(line)) continue;
      check(line, PARAMETERS, 'parameter', parameters.size);
      if (!/(?:告警|\balerts?\b)/i.test(line)) continue;
      const total = check(line, TOTALS, 'alert', alerts.length);
      // Only bind a coverage phrase to an alert summary, not "input covers
      // 44 channels", or "the high-severity subset involves 14 channels".
      const start = total ? total.index + total[0].length : line.search(
        /^(?:(?:本窗(?:口)?|本次|全部)?告警\s*(?:涉及|覆盖|来自|影响)|alerts?\s+(?:across|affecting|involving|covering|on|from))/i);
      if (start >= 0) {
        const clause = line.slice(start).split(/其中|分别|输入|数据覆盖|(?:高级别|预警级)告警|\b(?:including|of which|input)\b/i)[0];
        check(clause, COVERAGE, 'parameter', parameters.size);
      }
    }
  }
}

export function watchNarrativeIssues(runDir) {
  let root;
  try { root = realpathSync(runDir); } catch { return ['invalid_watch_run']; }
  const alert = readArtifact(root, 'sentinel/alert.json');
  if (!Array.isArray(alert?.alerts)) return ['invalid_watch_alert'];
  const normalize = value => (value ?? '').replace(/\r\n/g, '\n').trim();
  let report = normalize(readText(root, 'report.md'));
  if (!report) return ['watch_report_missing'];
  const issues = new Set();
  const chapter = normalize(readText(root, 'case_recall/chapter.md'));
  if (chapter) {
    const sections = report.split(chapter);
    if (sections.length !== 2) issues.add('watch_case_chapter_mismatch: expected=1 found=' + (sections.length - 1));
    report = sections.join('\n');
    const html = (readText(root, 'sentinel/quick_screen_report.html') ?? '')
      .replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    if (!/<[a-z][^<>]*\sid\s*=\s*["']case-recall["']/i.test(html)) issues.add('watch_case_html_anchor_missing');
  }
  if (!report.trim()) issues.add('watch_narrative_empty');
  checkClaims(report, alert.alerts, issues);
  // Only reject a contradiction within the same statement. A historical
  // statement, quotation, or an explicit warning is not a compliance claim.
  for (const line of report.split(/[。！!?\n]/)) {
    if (!/(?:无规格限|未提供规格限|spec_limits\s*为空)/i.test(line)) continue;
    if (/(?:不能|无法|不得|不可|禁止|历史|上窗|不应|“|「|")/.test(line)) continue;
    if (/(?:没有越规格|未越规格|均符合规格|全部合规)/.test(line)) issues.add('watch_unverified_spec_compliance');
  }
  return [...issues];
}
