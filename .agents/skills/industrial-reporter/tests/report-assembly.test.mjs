import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { embeddedFigures, readerBrief } from '../scripts/report-content.mjs';

const skill = dirname(dirname(fileURLToPath(import.meta.url)));
const template = readFileSync(join(skill, 'templates/report_template.md'), 'utf8');
const complete = template.replace(/\{实际文件名\}/g, 'main').replace(/\{[^}\n]+\}/g, '测试观测')
  .replace('## 3. 诊断结论', '## 3. 诊断结论 NEEDS_DATA');
test('brief requires all four unique statements, actual image links, and no code samples', () => {
  assert.equal(readerBrief(complete).impact, '测试观测');
  assert.equal(readerBrief(complete.replace('**影响**', '**结论**')), null);
  const example = '![x](03_figures/one.png)';
  assert.equal(embeddedFigures('~~~\n' + example + '\n~~~\n<!-- ' + example + ' -->\n03_figures/one.png').size, 0);
  assert.deepEqual([...embeddedFigures(example + '\n' + example)], ['one.png']);
});

test('assemble a real template twice without changing evidence or inventing audit results', t => {
  const dir = mkdtempSync(join(tmpdir(), 'report-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const put = (file, value) => {
    const path = join(dir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  const read = file => readFileSync(join(dir, file), 'utf8');
  const run = () => execFileSync(process.execPath, [join(skill, 'scripts/finish-report.mjs'), dir], {stdio: 'pipe'});
  put('report.md', complete);
  put('run_manifest.json', {run_id:'test', pipeline:{repair_spawn_count:1},created:'2026-01-01T01:23:45Z'});
  put('04_diagnostics/diagnosis.json', {diagnosis_type:'NEEDS_DATA', primary_finding:'无法确认单一根因。'});
  put('04_diagnostics/confidence.json', {overall_confidence:{score:42}});
  put('05_review/judge_feedback.json', {overall_score:94, verdict:'pass'});
  put('00_input/input_manifest.json', {file:'raw.csv', files:[{path:'raw.csv'}], rows:50, columns:2});
  put('optimizer.md', '过期复核');
  put('advisory/step_status.json', {status:'used'});
  put('case_recall/step_status.json', {status:'completed'});
  put('advisory/chapter.md', '## 改善建议与验证计划\n\n原始建议 $&。');
  put('case_recall/chapter.md', '## 历史案例对照（案例回溯）\n\n暂无可比历史。');
  put('03_figures/plot_manifest.json', {plots:[{filename:'main.png'}, {path:'03_figures/a (b)@c.png'}]});
  put('03_figures/main.png', 'file presence for assembly');
  assert.throws(run);
  assert.equal(read('report.md'), complete);
  put('03_figures/a (b)@c.png', 'gallery');
  run();
  const md = read('report.md'), summary = JSON.parse(read('run_summary.json'));
  assert.equal(summary.primary_finding, '无法确认单一根因。');
  assert.equal(summary.reader_brief.next_step, '测试观测');
  assert.equal(summary.confidence_score, 42);
  assert.equal(summary.data_sources[0].rows, 50);
  assert.equal(summary.diagnostic_iterations, 2);
  assert.equal(summary.audit_verdict, undefined);
  assert.equal(summary.figure_count, 2);
  assert.equal(summary.report_stats.figures_referenced, 2);
  assert.ok(md.includes(read('advisory/chapter.md')) && md.includes(read('case_recall/chapter.md')));
  run();
  assert.equal(md, read('report.md'));
  assert.deepEqual(summary, JSON.parse(read('run_summary.json')));
  put('report.md', md.replace('暂无可比历史。', '报告伪造了历史。'));
  assert.throws(run);
});
