import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Accept explicit decisions in a heading, list, table or standalone line.
// Instructions, quotes and fenced examples never supply an audit verdict.
function* decisionLines(markdown) {
  let fence = '';
  for (const raw of markdown.split(/\r?\n/)) {
    if (fence) {
      const marker = raw.trim();
      if (marker.startsWith(fence) && [...marker].every(c => c === fence[0])) fence = '';
      continue;
    }
    const opening = raw.match(/^\s*(```+|~~~+)/);
    if (opening) { fence = opening[1]; continue; }
    if (/^\s*>/.test(raw)) continue;
    yield raw.replace(/[*`]/g, '').replace(/^[\s#|+-]+/, '').replace(/^\d+[.、]\s*/, '');
  }
}

const finalLabel = /^(?:(?:cp-?8|step\s*7)\s*)?(?:(?:最终|终态|终审|物理|审计|审核|复核|总体|总)*(?:裁决|裁定|判定|结论|终审|结果)|(?:final[ _-]*)?(?:audit(?:or)?[ _-]*)?(?:verdict|decision|status))\s*[:：=|—-]?\s*/i;
const preLabel = /^(?:(?:cp-?6|step\s*5b)\s*)?(?:(?:最终|预审|审计|复核|预检|总体|综合|检查)*(?:判定|裁决|结论|结果)|(?:(?:pre[ _-]*(?:report[ _-]*audit|audit|flight))[ _-]*)?(?:verdict|decision|status))\s*[:：=|—-]?\s*/i;

export function hasFinalEndorsement(markdown) {
  let endorsed = false;
  for (const line of decisionLines(markdown)) {
    const body = line.replace(finalLabel, '');
    if (/^(?:not\b|未|不|非|否)[^。；，]{0,24}\bENDORSED\b/i.test(body)) return false;
    if (!/^(?:ENDORSED|CONDITIONAL|REJECTED)\b/i.test(body)) continue;
    if (/\b(?:CONDITIONAL|REJECTED)\b/i.test(body)) return false;
    if (/^ENDORSED\s*(?:$|[—–:：.。|（(-])/i.test(body)) endorsed = true;
  }
  return endorsed;
}

export function hasPreflightPass(markdown) {
  let passed = false;
  for (const line of decisionLines(markdown)) {
    if (/\bFATAL\s*[:：=|]\s*[1-9]/i.test(line)) return false;
    const body = line.replace(preLabel, '');
    if (/^(?:not\b|未|不|非|否)[^。；，]{0,24}\bPREFLIGHT_PASS\b/i.test(body)) return false;
    if (!/^PREFLIGHT_(?:PASS|NEEDS_REPAIR|BLOCKED)\b/i.test(body)) continue;
    if (/\bPREFLIGHT_(?:NEEDS_REPAIR|BLOCKED)\b/i.test(body)) return false;
    if (/^PREFLIGHT_PASS\s*(?:$|[—–:：.。|（(-])/i.test(body)) passed = true;
  }
  return passed;
}

// A previous approval cannot follow a changed diagnosis into a new round.
export function currentPreflightPassed(runDir) {
  try {
    if (!hasPreflightPass(readFileSync(join(runDir,'05_review/optimizer_preflight.md'),'utf8'))) return false;
    let approved = true;
    let log;
    try { log = readFileSync(join(runDir,'.pipeline_events.jsonl'),'utf8'); }
    catch (err) { return err.code === 'ENOENT'; } // Standalone checks have no event stream.
    for (const line of log.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const e = JSON.parse(line);
      if (e.event === 'repair_spawn' && e.agent === 'main-agent' && e.step === 'diagnostician') approved = false;
      if (e.agent === 'report-reviewer' && (e.audit_mode === 'pre_report' || e.PRE_REPORT_AUDIT === true)) {
        if (e.event === 'agent_start') approved = false;
        if (e.event === 'agent_complete') approved = !e.errors;
      }
    }
    return approved;
  } catch { return false; }
}
