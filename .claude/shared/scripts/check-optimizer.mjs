#!/usr/bin/env node
// Read-only check of the final audit before starting HTML generation.
import { existsSync, readFileSync } from 'node:fs';
import { summaryDrift } from '../../skills/industrial-reporter/scripts/report-content.mjs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasFinalEndorsement } from './audit-verdict.mjs';

// Shared by CP-8 and finalization, including the report summary cross-check.
export function checkOptimizerContent(markdown) {
  const content = markdown.toLowerCase();
  const patterns = [
    { name: 'audit overview', re: [/audit overview/i, /审计总览|独立验算|判定/] },
    { name: 'statistical verification', re: [/statistical verification/i, /统计.*(核验|基础|验证|抽验|复算)/, /独立复算|数字抽验/] },
    { name: 'physics verification', re: [/physics verification/i, /物理.*(核验|真实|验证|真相|链|机制)/] },
    { name: 'verdict', re: [/verdict/i, /判定|终审|ENDORSED|CONDITIONAL|REJECTED/] },
  ];
  const missingSections = patterns.filter(p => !p.re.some(r => r.test(content))).map(p => p.name);
  const evidenceTerms = ['evidence', 'diagnosis', 'ontology', 'physics', 'visual', '数据', '诊断', '本体', '物理', '证据', '图像'];
  const hasGrounding = evidenceTerms.filter(t => content.includes(t.toLowerCase())).length >= 3;
  const reasons = [];
  if (missingSections.length > 0) reasons.push(`missing sections: ${missingSections.join(', ')}`);
  if (!hasGrounding) reasons.push('insufficient evidence grounding terms');
  return { missingSections, hasGrounding, reasons };
}

export function checkOptimizer(markdown) {
  const { missingSections, hasGrounding, reasons } = checkOptimizerContent(markdown);
  const endorsed = hasFinalEndorsement(markdown);
  if (!endorsed) reasons.push('ENDORSED missing');
  return { ok: reasons.length === 0, endorsed, missingSections, hasGrounding, reasons };
}

export function checkOptimizerFile(runDir) {
  let markdown;
  try {
    markdown = readFileSync(join(runDir, 'optimizer.md'), 'utf8');
  } catch (err) {
    return { ...checkOptimizer(''), reasons: [`optimizer.md: ${err.code || err.message}`] };
  }
  const result = checkOptimizer(markdown);
  const summary = join(runDir,'run_summary.json');
  if (!existsSync(summary)) return result;
  try {
    const data = JSON.parse(readFileSync(summary,'utf8'));
    if (data.reader_brief) {
      const plots = JSON.parse(readFileSync(join(runDir,'03_figures/plot_manifest.json'),'utf8')).plots;
      const drift = summaryDrift(readFileSync(join(runDir,'report.md'),'utf8'), data, plots);
      if (drift.length) result.reasons.push('Stale run_summary.json (' + drift.join(', ') +
        '). Return to reporter. Run finish-report.mjs RUN_DIR, pre_audit_lint.mjs and independent final audit again.');
    }
  } catch (err) {
    result.reasons.push('Cannot verify report summary: ' + err.message);
  }
  return {...result,ok:result.reasons.length===0};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) {
    console.error('Usage: node check-optimizer.mjs RUN_DIR');
    process.exitCode = 2;
  } else {
    const result = checkOptimizerFile(process.argv[2]);
    console.log(JSON.stringify(result));
    process.exitCode = result.ok ? 0 : 1;
  }
}
