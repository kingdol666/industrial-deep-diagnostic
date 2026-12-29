#!/usr/bin/env node
// Reporter-only composition. No inference, approval, reviewer output or lifecycle event.
import fs from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readerBrief, embeddedFigures } from './report-content.mjs';

const scripts = dirname(fileURLToPath(import.meta.url));
const run = resolve(process.argv[2] || '.');
const text = file => fs.readFileSync(join(run, file), 'utf8');
const json = file => JSON.parse(text(file));
const ensure = (condition, message) => { if (!condition) throw Error(message); };
const plain = s => String(s || '').replace(/\s+/g, ' ').replace(/[<>[\]*_]/g, '').trim();

function finish() {
  ensure(process.argv.length === 3, 'Usage: node finish-report.mjs RUN_DIR');
  const input = text('report.md');
  const diagnosis = json('04_diagnostics/diagnosis.json');
  const judge = json('05_review/judge_feedback.json');
  ensure(judge.verdict === 'pass' && Number.isFinite(judge.overall_score) && judge.overall_score >= 90 &&
    !(judge.blocking_issues?.length), '诊断评分尚未通过或仍有阻断项，请交回主控。');
  const plots = json('03_figures/plot_manifest.json').plots;
  const brief = readerBrief(input);
  ensure(brief, '执行摘要需要四个独立段落，分别以 **结论**、**影响**、**依据**、**先做什么** 开头。');
  ensure(Object.values(brief).every(s => !/[{}]|待填写/.test(s)), '请替换摘要中的模板提示。');
  ensure(diagnosis.diagnosis_type && input.includes(diagnosis.diagnosis_type), '请在诊断结论中列出原始 diagnosis_type。');
  ensure(Array.isArray(plots) && plots.length, '缺少图表清单，请交回数据处理。');

  let output = input;
  for (const [step, ready] of [['advisory', 'used'], ['case_recall', 'completed']]) {
    const { status } = json(step + '/step_status.json');
    const marker = '<!-- ' + step + ' -->';
    const chapter = step + '/chapter.md';
    if (status === ready) {
      const body = text(chapter).trimEnd();
      ensure(body.trim(), chapter + ' is empty');
      if (output.includes(marker)) {
        ensure(output.indexOf(marker) === output.lastIndexOf(marker) && !output.includes(body),
          'Remove duplicate ' + step + ' marker or chapter');
        output = output.replace(marker, () => body);
      }
      ensure(output.replace(/\r\n/g, '\n').includes(body.replace(/\r\n/g, '\n')), '请使用单独一行 ' + marker);
    } else {
      // The writer must review the actual status/reason before narrating an unavailable step.
      ensure(['failed', 'skipped', 'empty'].includes(status) && !output.includes(marker),
        step + ' status=' + status + '，请用独立二级标题及一行如实说明代替占位符。');
    }
  }

  const used = embeddedFigures(output);
  const figures = new Map();
  for (const plot of plots) {
    const file = String(plot.filename || plot.path || '').replace(/^\.?\/?03_figures\//, '');
    ensure(/^[^/\\\r\n<>]+\.png$/i.test(file) && basename(file) === file, 'Invalid figure name ' + file);
    const entry = fs.lstatSync(join(run, '03_figures', file));
    ensure(entry.isFile() && entry.size, 'Empty or invalid figure ' + file);
    figures.set(file, plot);
  }
  ensure([...used].every(file => figures.has(file)), '正文引用了清单外图片，请核对图片来源。');
  ensure(used.size > 0, '请将关键图直接嵌在第 2 节并解读，不要只列文件名。');
  const extra = [];
  for (const [file, plot] of figures) {
    if (used.has(file)) continue;
    const title = plain(plot.title) || plain(file);
    const description = plain(plot.description);
    const url = encodeURI(file).replace(/[()#?]/g, c => '%' + c.charCodeAt(0).toString(16));
    extra.push('#### ' + title + '\n\n![' + title + '](03_figures/' + url + ')' +
      (description && description !== title ? '\n\n' + description : ''));
  }
  const supplement = extra.length ? '### 补充图表\n\n' + extra.join('\n\n') : '';
  const figureMarker = '<!-- figures -->';
  if (output.includes(figureMarker)) output = output.replace(figureMarker, () => supplement);
  else if (supplement) output = output.trimEnd() + '\n\n' + supplement + '\n';
  const original = '<!-- primary_finding -->';
  const finding = diagnosis.primary_finding;
  ensure(typeof finding === 'string' && finding.trim(), 'Missing primary_finding');
  const quoted = finding.replace(/\r?\n/g, '\n> ');
  if (output.includes(original)) output = output.replace(original, () => '### 原始诊断摘录\n\n> ' + quoted);
  ensure(output.replace(/\r\n/g, '\n').includes(quoted) || output.includes(finding),
    '请在附录保留 <!-- primary_finding -->，以便插入原始诊断摘录。');
  ensure(!/<!--\s*(?:advisory|case_recall|figures|primary_finding)\s*-->/.test(output), '存在重复或错误的章节标记。');
  ensure(output.split('\n').filter(s => s.trim()).length >= 40 && (output.match(/^## /gm) || []).length >= 11,
    '请按模板完成十一节内容及附录。');
  const coverage = embeddedFigures(output);
  ensure([...figures.keys()].every(file => coverage.has(file)), '未完整嵌入图表。');
  if (output !== input) fs.writeFileSync(join(run, 'report.md'), output);
  const runNode = (...args) => execFileSync(process.execPath, args, { encoding: 'utf8', stdio: 'pipe' });
  runNode(join(scripts, 'report-section-check.mjs'), run);
  runNode(join(scripts, 'synthesize-run-summary.mjs'), run);
  runNode(resolve(scripts, '../../../shared/scripts/validate.mjs'),
    resolve(scripts, '../schemas/run_summary_schema.json'), join(run, 'run_summary.json'));
  console.log(JSON.stringify({ sections: 11, embedded: coverage.size, summary: 'validated', next: 'CP-7L' }));
}

try { finish(); }
catch (error) {
  console.error((error.stdout || error.stderr || error.message).toString().slice(0, 1800));
  process.exitCode = 1;
}
