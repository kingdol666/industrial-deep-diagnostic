#!/usr/bin/env node
// case_recall.mjs — 历史案例回溯 / 入库 的命令行入口（零 LLM）。
//
//   node case_recall.mjs recall  --run-dir <RUN_DIR> [--run-id ID] [--intent INTENT] [--line-id ID]
//                                 [--scene NAME] [--top N] [--store-dir DIR] [--source HOST] [--json]
//   node case_recall.mjs record  --run-dir <RUN_DIR> [--run-id ID] [--intent INTENT] [--line-id ID]
//                                 [--scene NAME] [--observed-at ISO] [--harness H] [--score N] [--grade G]
//                                 [--requested-intent INTENT] [--store-dir DIR] [--allow-mock]
//
// recall 把结果写进 <RUN_DIR>/case_recall/：
//   prior_cases.json   契约 case-recall/1.0（相近案例 + 每个问题的再现时间线）
//   prior_cases.md     给 Agent 的参考稿（怎么引用 + 章节 + 统计）
//   chapter.md         报告章节（Markdown，逐字追加）
//   chapter.html       报告章节（自带样式的 HTML 片段，宿主报告直接嵌入）
//   step_status.json   completed | skipped | empty（诚实记录，任何状态都不阻断宿主）
//
// 退出码：0 已写出（含案例库为空）· 2 无可回溯的结果（分析还没产出）· 3 入参错误。
// 本脚本永不因案例库问题让宿主 run 失败。

import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { recallCases, recordCase, detectIntent, detectRunId } from '../../../shared/scripts/case_library.mjs';
import { renderChapterMd, renderChapterHtml, renderReferenceMd, RECURRENCE_ZH } from './case_render.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, '..', '..', '..', '..');
const STEP_CONTRACT = 'case-recall-step/1.0';

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) { out[key] = true; } else { out[key] = next; i += 1; }
    } else out._.push(a);
  }
  return out;
}

function atomicWrite(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function writeStatus(runDir, status) {
  const file = join(runDir, 'case_recall', 'step_status.json');
  const payload = { schema: STEP_CONTRACT, step: 'case_recall', at: new Date().toISOString(), ...status };
  try { atomicWrite(file, JSON.stringify(payload, null, 2)); } catch { /* never fatal */ }
  return payload;
}

/** 记一条流水线事件（仅当 run 清单存在；与改善建议步骤同形，永不致命）。 */
function appendEvent(runDir, event, summary, files) {
  const manifest = join(runDir, 'run_manifest.json');
  if (!existsSync(manifest)) return;
  let runId = null;
  try { runId = JSON.parse(readFileSync(manifest, 'utf-8')).run_id || null; } catch { runId = null; }
  try {
    const log = join(runDir, '.pipeline_events.jsonl');
    const previous = existsSync(log) ? readFileSync(log, 'utf-8') : '';
    const line = JSON.stringify({
      event, step: 'case_recall', agent: 'main-agent', timestamp: new Date().toISOString(), status: 'completed',
      run_id: runId, run_dir: runDir, files_written: files, summary,
    });
    appendFileSync(log, (previous && !previous.endsWith('\n') ? '\n' : '') + line + '\n');
  } catch { /* never fatal */ }
}

function summarize(recall) {
  return {
    ok: true, status: 'completed', run_id: recall.run_id, intent: recall.intent, line_key: recall.line_key,
    library_cases: recall.library.cases, library_incidents: recall.library.incidents,
    similar: recall.stats.similar, subjects: recall.stats.subjects,
    chronic: recall.stats.chronic, recurring: recall.stats.recurring, isolated: recall.stats.isolated, unavailable: recall.stats.unavailable,
    out_dir: 'case_recall',
    recurring_subjects: recall.subjects.filter((s) => s.recurrence === 'chronic' || s.recurrence === 'recurring')
      .slice(0, 12).map((s) => `${s.subject}:${RECURRENCE_ZH[s.recurrence]}×${s.incidents}`),
  };
}

function cmdRecall(args) {
  const runDir = resolve(args['run-dir'] || '');
  if (!args['run-dir'] || !existsSync(runDir) || !existsSync(join(runDir, '.'))) {
    console.error('usage: node case_recall.mjs recall --run-dir <RUN_DIR> [--run-id ID] [--intent INTENT] [--line-id ID] [--top N]');
    return 3;
  }
  const outDir = join(runDir, 'case_recall');
  const disabled = process.env.IDD_CASE_RECALL === '0';
  if (disabled || existsSync(join(runDir, '00_input', 'case_recall_opt_out'))) {
    const reason = disabled ? 'disabled' : 'opt_out';
    const note = disabled ? 'IDD_CASE_RECALL=0，本次不做历史案例对照。' : '00_input/case_recall_opt_out 存在，本次不做历史案例对照。';
    writeStatus(runDir, { status: 'skipped', reason, note });
    appendEvent(runDir, 'case_recall_skipped', reason, ['case_recall/step_status.json']);
    console.log(JSON.stringify({ ok: true, status: 'skipped', reason, run_dir: runDir }));
    return 0;
  }
  let recall;
  try {
    recall = recallCases({
      runDir,
      runId: args['run-id'] || null,
      intent: args.intent || null,
      lineId: args['line-id'] || null,
      sceneName: args.scene || null,
      top: Number(args.top) || 8,
      ...(args['store-dir'] ? { storeDir: resolve(args['store-dir']) } : {}),
    });
  } catch (error) {
    writeStatus(runDir, { status: 'failed', reason: 'error', error: String(error && error.message ? error.message : error).slice(0, 300) });
    appendEvent(runDir, 'case_recall_failed', String(error && error.message ? error.message : error).slice(0, 200), ['case_recall/step_status.json']);
    console.log(JSON.stringify({ ok: false, status: 'failed', error: String(error && error.message ? error.message : error).slice(0, 300) }));
    return 0;
  }
  if (!recall) {
    writeStatus(runDir, { status: 'empty', reason: 'run_dir_unreadable' });
    return 2;
  }
  // 还没有可回溯的结果（分析尚未产出）：如实记录，不写空章节
  if (!recall.current.n_problems && !recall.current.verdict) {
    writeStatus(runDir, {
      status: 'empty', reason: 'no_result_yet', intent: recall.intent, run_id: recall.run_id, line_key: recall.line_key,
      note: '本次还没有可识别的问题或结论产物，待分析产物生成后重跑 recall。',
    });
    appendEvent(runDir, 'case_recall_skipped', 'no_result_yet', ['case_recall/step_status.json']);
    console.log(JSON.stringify({ ok: true, status: 'empty', reason: 'no_result_yet', intent: recall.intent, run_id: recall.run_id }));
    return 2;
  }
  const files = ['case_recall/prior_cases.json', 'case_recall/prior_cases.md', 'case_recall/chapter.md', 'case_recall/chapter.html', 'case_recall/step_status.json'];
  try {
    atomicWrite(join(outDir, 'prior_cases.json'), JSON.stringify(recall, null, 2));
    atomicWrite(join(outDir, 'prior_cases.md'), renderReferenceMd(recall));
    atomicWrite(join(outDir, 'chapter.md'), renderChapterMd(recall));
    atomicWrite(join(outDir, 'chapter.html'), renderChapterHtml(recall));
  } catch (error) {
    writeStatus(runDir, { status: 'failed', reason: 'write_error', error: String(error && error.message ? error.message : error).slice(0, 300) });
    console.log(JSON.stringify({ ok: false, status: 'failed', error: 'write_error' }));
    return 0;
  }
  const summary = summarize(recall);
  const payload = writeStatus(runDir, { ...summary, artifacts: files, notes: recall.notes });
  appendEvent(runDir, 'case_recall_completed', `${summary.library_cases} cases · ${summary.similar} similar · chronic ${summary.chronic} / recurring ${summary.recurring} / isolated ${summary.isolated} / unavailable ${summary.unavailable}`, files);
  console.log(args.json ? JSON.stringify({ ...summary, subjects_detail: recall.subjects, similar_detail: recall.similar, notes: recall.notes }, null, 2) : JSON.stringify(summary));
  return 0;
}

function cmdRecord(args) {
  const runDir = resolve(args['run-dir'] || '');
  if (!args['run-dir'] || !existsSync(runDir)) {
    console.error('usage: node case_recall.mjs record --run-dir <RUN_DIR> [--run-id ID] [--intent INTENT] [--line-id ID] [--harness H] [--observed-at ISO]');
    return 3;
  }
  const result = recordCase({
    runDir,
    runId: args['run-id'] || null,
    intent: args.intent || null,
    lineId: args['line-id'] || null,
    sceneName: args.scene || null,
    observedAt: args['observed-at'] || null,
    allowMock: Boolean(args['allow-mock']),
    ...(args['store-dir'] ? { storeDir: resolve(args['store-dir']) } : {}),
    extra: {
      harness: args.harness || null,
      score: args.score ?? null,
      grade: args.grade || null,
      requested_intent: args['requested-intent'] || null,
      source: 'cli',
    },
  });
  console.log(JSON.stringify({
    recorded: result.recorded, reason: result.reason || null, replaced: result.replaced || false, unchanged: result.unchanged || false,
    line_key: result.lineKey || (result.case && result.case.line_key) || null, case_id: result.case ? result.case.case_id : null,
    n_problems: result.n_problems ?? null, intent: result.case ? result.case.intent : null,
    window: result.case ? (result.case.requested_window || result.case.window) : null,
  }));
  return result.recorded ? 0 : 2;
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest);
  if (command === 'recall') process.exitCode = cmdRecall(args);
  else if (command === 'record') process.exitCode = cmdRecord(args);
  else if (command === 'intent') {
    const runDir = resolve(args['run-dir'] || '');
    if (!args['run-dir'] || !existsSync(runDir)) { console.error('usage: node case_recall.mjs intent --run-dir <RUN_DIR>'); process.exitCode = 3; return; }
    console.log(JSON.stringify({ intent: detectIntent(runDir, args.intent || null), run_id: detectRunId(runDir, args['run-id'] || null) }));
  } else {
    console.error('usage: node case_recall.mjs <recall|record|intent> --run-dir <RUN_DIR> [options]');
    process.exitCode = 3;
  }
}

const invokedDirectly = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) main();
