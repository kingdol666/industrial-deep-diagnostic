#!/usr/bin/env node
// append-pipeline-event.mjs — Append structured pipeline events and keep
// run_manifest.json in sync with execution state.
//
// Robustness contract (2026-10-17):
//   - run_manifest.json is written atomically (temp file + rename) — a crash
//     mid-write can no longer leave a truncated manifest that hard-blocks the
//     repair loop.
//   - If run_manifest.json is corrupt/unreadable, the manifest is rebuilt from
//     .pipeline_events.jsonl (which is the append-only source of truth), the
//     corrupt file is backed up as run_manifest.json.corrupt-<ts>, and the
//     rebuilt manifest carries `rebuilt_from_events: true`. Only when the JSONL
//     is ALSO missing/unreadable does the script keep its hard exit.
//   - Corrupt JSONL lines are skipped with a warning on read paths — never fatal.
//
// Usage examples:
//   node append-pipeline-event.mjs <run_dir> --event agent_start --agent data-processor
//   node append-pipeline-event.mjs <run_dir> --event agent_complete --agent reporter --files report.md,run_summary.json
//   node append-pipeline-event.mjs <run_dir> --event repair_spawn --agent main-agent --step diagnostician --data '{"source":"judge","diag_iters_total":1}'
//   node append-pipeline-event.mjs <run_dir> --event report_repair --agent main-agent --step reporter --data '{"reason":"chapter mismatch"}'
//   node append-pipeline-event.mjs <run_dir> --event artifact_check_complete --agent main-agent --step present --status PASS

import fs from 'fs';
import { join, resolve, basename } from 'path';
import { createHash } from 'node:crypto';
import { currentPreflightPassed, hasFinalEndorsement } from './audit-verdict.mjs';
import { validateFiles } from './validate.mjs';
import { checkReviewCycle } from './review-cycle.mjs';

const args = process.argv.slice(2);
const runDir = args[0];

const VALID_EVENTS = new Set([
  'run_initialized',
  'step_start',
  'step_complete',
  'agent_start',
  'agent_complete',
  'dependency_wait',
  'dependency_ready',
  'clarification_auto_inferred',
  'clarification_user_confirmed',
  'repair_spawn',
  'report_repair',
  'repair_cap_reached',
  'artifact_finalize_start',
  'artifact_finalize_complete',
  'artifact_check_complete',
  // documented conditional-stage skips (SKILL.md Step 9.5 / Step 10):
  // non-blocking degrade markers — never gate run_completed
  'experience_skipped',
  'enhance_skipped',
  // integrated improvement-advisory step (Step 5c, conditional/non-blocking)
  'advisory_step_completed',
  'advisory_step_skipped',
  'advisory_step_failed',
  'run_completed',
  'run_failed'
]);

const AGENT_TO_STEP = {
  'context-builder': 'context_builder',
  'data-processor': 'data_processor',
  diagnostician: 'diagnostician',
  judge: 'judge',
  reporter: 'reporter',
  'report-reviewer': 'audit',
  'main-agent': null
};

const STEP_PREREQUISITES = {
  inspect: ['setup'],
  context_builder: ['inspect'],
  clarification_gate: ['context_builder'],
  data_processor: ['context_builder'],
  diagnostician: ['data_processor'],
  judge: ['diagnostician'],
  reporter: ['judge'],
  audit: ['reporter'],
  present: ['audit']
};

function flag(name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

function readJson(pathLike, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(pathLike, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

/** 读取原始文本（区分「读不到文件」与「内容不是 JSON」——重建逻辑需要两者）。 */
function readText(pathLike) {
  try {
    return { ok: true, text: fs.readFileSync(pathLike, 'utf8') };
  } catch (error) {
    return { ok: false, error };
  }
}

/** 原子写 JSON：同目录唯一后缀临时文件 → renameSync 覆盖目标。
 *  崩溃/并发只会留下一个孤儿 tmp，目标文件永远是完整的一代。 */
function writeJson(pathLike, data) {
  const tmp = `${pathLike}.tmp-${process.pid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  try {
    fs.renameSync(tmp, pathLike);
  } catch (error) {
    try { fs.unlinkSync(tmp); } catch (_) { /* ignore */ }
    throw error;
  }
}

function timestampSuffix() {
  return new Date().toISOString().replace(/[:.]/g, '-'); // Windows 文件名安全
}

/** 事件日志读取：损坏行跳过并告警（单行损坏绝不能中断重建/审计）。 */
function readEventsFile(logPath) {
  const read = readText(logPath);
  if (!read.ok) return { events: [], corruptLines: 0, unreadable: true, error: read.error };
  const events = [];
  let corruptLines = 0;
  const lines = read.text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const ev = JSON.parse(line);
      if (ev && typeof ev === 'object' && !Array.isArray(ev)) events.push(ev);
      else { corruptLines += 1; console.error(`WARNING: skipping non-object .pipeline_events.jsonl line ${i + 1} in ${logPath}`); }
    } catch (_) {
      corruptLines += 1;
      console.error(`WARNING: skipping corrupt .pipeline_events.jsonl line ${i + 1} in ${logPath}`);
    }
  }
  return { events, corruptLines, unreadable: false };
}

// 标准管线步骤清单（与 setup.mjs 的 pipelineSteps 同源）——重建 steps[] 的骨架，
// 保证 index/owner 与初始 manifest 一致；事件里出现的新步骤追加在尾部。
const PIPELINE_STEPS = [
  { step: 'setup', owner: 'main-agent' },
  { step: 'hetero_preprocess', owner: 'main-agent' },
  { step: 'inspect', owner: 'main-agent' },
  { step: 'context_builder', owner: 'context-builder' },
  { step: 'clarification_gate', owner: 'main-agent' },
  { step: 'data_processor', owner: 'data-processor' },
  { step: 'diagnostician', owner: 'diagnostician' },
  { step: 'judge', owner: 'judge' },
  { step: 'reporter', owner: 'reporter' },
  { step: 'audit', owner: 'report-reviewer' },
  { step: 'present', owner: 'main-agent' }
];
const STEP_OWNER = new Map(PIPELINE_STEPS.map((item) => [item.step, item.owner]));

// A report correction leaves the diagnostic evidence and CP-6 approvals intact.
function reopenSteps(steps, eventName) {
  const affected = ['reporter', 'audit', 'present'];
  if (eventName === 'repair_spawn') affected.push('diagnostician', 'judge');
  for (const rec of steps) {
    if (!affected.includes(rec.step)) continue;
    Object.assign(rec, {status:'pending', started_at:null, completed_at:null, last_event:eventName, outputs:[]});
  }
}

function ownsStep(step, agent, data) {
  // Preflight and HTML subagents log evidence without completing the final
  // audit or the main-agent presentation stage.
  return !isPreReportAudit(step,agent,data)
    && !(step === 'present' && ['html-visualizer','html-reviewer'].includes(agent));
}

// delivery_contract 是常量契约（setup.mjs 写入的同一清单），事件无法证明它；
// 留空会让 pipeline-finalize 的 delivery-contract 检查静默空转（required=[] →
// 永远 VALID），因此按契约默认值重建，并用 rebuilt_from_events 标记来源。
const DEFAULT_REQUIRED_ARTIFACTS = [
  '00_input/run_config.json',
  '00_input/input_manifest.json',
  '01_ontology/ontology.json',
  '02_processed/scenario_classification.json',
  '02_processed/anomaly_report.json',
  '02_processed/data_analysis_conclusion.json',
  '03_figures/plot_manifest.json',
  '03_figures/visual_analysis.json',
  '03_figures/image_captions.json',
  '04_diagnostics/diagnosis.json',
  '04_diagnostics/evidence.json',
  '04_diagnostics/confidence.json',
  '04_diagnostics/reasoning_chain.json',
  '05_review/judge_feedback.json',
  'report.md',
  'run_summary.json',
  'optimizer.md',
  'evidence_closure_report.json'
];

/**
 * run_manifest.json 损坏/不可读时，从 .pipeline_events.jsonl（append-only 事实源）
 * 重建最小可用清单：只写事件能证明的事实（状态、步骤进度、repair 计数、
 * artifact 检查与跳阶段记录、run_id/时间戳），无法证明的部分保持缺省，
 * 并打 `rebuilt_from_events: true` 标记。
 *
 * @returns {{ok:true, manifest, backupPath, events, corruptLines} | {ok:false, reason}}
 */
function rebuildManifestFromEvents({ manifestPath, corruptText }) {
  const logPath = join(runDir, '.pipeline_events.jsonl');
  const { events, corruptLines, unreadable } = readEventsFile(logPath);
  if (unreadable) return { ok: false, reason: `.pipeline_events.jsonl unreadable at ${logPath}` };
  if (events.length === 0) return { ok: false, reason: `.pipeline_events.jsonl has no parsable events at ${logPath}` };

  const init = events.find((ev) => ev.event === 'run_initialized') || null;
  const steps = new Map();
  const skippedStages = [];
  let diagIters = 0;
  let repairSpawns = 0;
  let reportRepairs = 0;
  let finalizeRuns = 0;
  let capReached = false;
  let lastArtifactCheck = null;
  let runCompleted = false;
  let runFailed = false;
  let lastEvent = null;
  let currentStep = init?.step || null;
  let currentOwner = init?.agent || null;

  for (const ev of events) {
    if (ev.event === 'repair_spawn' && ev.agent === 'main-agent' && ev.step === 'diagnostician') reopenSteps(steps.values(), ev.event);
    if (ev.event === 'report_repair' && ev.agent === 'main-agent' && ev.step === 'reporter') {
      reopenSteps(steps.values(), ev.event);
      reportRepairs += 1;
      currentStep = currentOwner = 'reporter';
      lastArtifactCheck = null;
      runFailed = false;
    }
    if (ev.step && ownsStep(ev.step, ev.agent, ev)) {
      if (!steps.has(ev.step)) {
        steps.set(ev.step, {
          step: ev.step,
          owner: STEP_OWNER.get(ev.step) || ev.agent || 'main-agent',
          status: 'pending',
          attempts: 0,
          started_at: null,
          completed_at: null,
          last_event: null,
          outputs: [],
          notes: []
        });
      }
      const rec = steps.get(ev.step);
      if (ev.event === 'step_start' || ev.event === 'agent_start') {
        // 与主流程同一回退守卫：已完成的步骤不被迟到的 start 翻回 in_progress
        if (!['completed', 'completed_with_errors'].includes(rec.status)) {
          rec.status = 'in_progress';
          rec.started_at = rec.started_at || ev.timestamp || null;
          rec.attempts += 1;
          rec.last_event = ev.event;
        }
      } else if (ev.event === 'step_complete' || ev.event === 'agent_complete') {
        rec.status = ev.errors ? 'completed_with_errors' : 'completed';
        rec.completed_at = ev.timestamp || null;
        rec.last_event = ev.event;
        rec.outputs = Array.from(new Set([...(rec.outputs || []), ...(Array.isArray(ev.files_written) ? ev.files_written : [])]));
        if (ev.errors) rec.notes.push(`errors:${ev.errors}`);
      } else if (ev.event.startsWith('clarification_')) {
        rec.status = 'completed';
        rec.completed_at = ev.timestamp || null;
        rec.last_event = ev.event;
        rec.attempts = Math.max(rec.attempts || 0, 1);
      }
      if (['step_start', 'agent_start', 'step_complete', 'agent_complete'].includes(ev.event)) {
        currentStep = ev.step;
        currentOwner = ev.agent || STEP_OWNER.get(ev.step) || currentOwner;
      }
    }
    if (ev.event === 'repair_spawn') { diagIters += 1; repairSpawns += 1; }
    if (ev.event === 'repair_cap_reached') capReached = true;
    if (ev.event === 'artifact_finalize_start') finalizeRuns += 1;
    if (ev.event === 'artifact_finalize_complete') { currentStep = 'present'; currentOwner = 'main-agent'; }
    if (ev.event === 'artifact_check_complete') {
      lastArtifactCheck = ev.status || ev.integrity_check || 'unknown';
      if (ev.skipped_stage && ev.reason) {
        const record = { stage: ev.skipped_stage, reason: ev.reason, event: ev.event };
        const index = skippedStages.findIndex((item) => item.stage === record.stage);
        if (index >= 0) skippedStages[index] = record;
        else skippedStages.push(record);
      }
    }
    if (ev.event === 'run_completed') {
      runCompleted = true;
      if (reportRepairs && steps.has('present')) {
        Object.assign(steps.get('present'), {status:'completed', completed_at:ev.timestamp, last_event:ev.event});
      }
    }
    if (ev.event === 'run_failed') runFailed = true;
    lastEvent = ev;
  }

  const stepList = PIPELINE_STEPS.map((item, index) => {
    const rec = steps.get(item.step) || {
      step: item.step, owner: item.owner, status: 'pending', attempts: 0,
      started_at: null, completed_at: null, last_event: reportRepairs && ['audit','present'].includes(item.step) ? 'report_repair' : null, outputs: [], notes: []
    };
    return { index, ...rec };
  });
  const known = new Set(PIPELINE_STEPS.map((item) => item.step));
  for (const [name, rec] of steps) {
    if (!known.has(name)) stepList.push({ index: stepList.length, ...rec });
  }

  const runConfig = readJson(join(runDir, '00_input', 'run_config.json'), null);
  const firstTs = init?.timestamp || events[0]?.timestamp || new Date().toISOString();
  const rebuilt = {
    run_id: init?.run_id || basename(resolve(runDir)),
    created: firstTs,
    run_dir: init?.run_dir || resolve(runDir),
    status: runCompleted ? 'completed' : (runFailed ? 'failed' : 'initialized'),
    steps: stepList,
    execution_policy: {
      run_mode: runConfig?.run_mode || 'full',
      audit: { skipped_stages: skippedStages }
    },
    delivery_contract: {
      strict_pipeline_required: true,
      evidence_closure_required: true,
      required_runtime_artifacts: DEFAULT_REQUIRED_ARTIFACTS
    },
    pipeline: {
      version: 'v6.5',
      current_step: currentStep,
      current_owner: currentOwner,
      diag_iters_total: diagIters,
      repair_spawn_count: repairSpawns,
      ...(reportRepairs ? { report_repair_count: reportRepairs } : {}),
      artifact_finalize_runs: finalizeRuns,
      integrity: {
        repair_cap_reached: capReached,
        ...(lastArtifactCheck ? { last_artifact_check: lastArtifactCheck } : {})
      }
    },
    updated_at: lastEvent?.timestamp || new Date().toISOString(),
    rebuilt_from_events: true,
    rebuilt_at: new Date().toISOString(),
    rebuilt_note: 'run_manifest.json was unreadable; this manifest was reconstructed from .pipeline_events.jsonl (append-only source of truth). Unprovable fields use pipeline defaults.'
  };

  let backupPath = null;
  if (typeof corruptText === 'string') {
    backupPath = `${manifestPath}.corrupt-${timestampSuffix()}`;
    try { fs.writeFileSync(backupPath, corruptText); } catch (_) { backupPath = null; }
  }
  return { ok: true, manifest: rebuilt, backupPath, events: events.length, corruptLines };
}

function ensureArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null) return [];
  return [value];
}

function parseJsonFlag(name, fallback = {}) {
  const raw = flag(name);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch (error) {
    console.error(`Invalid JSON for ${name}: ${error.message}`);
    process.exit(1);
  }
}

function parseFiles(value) {
  if (!value) return [];
  return value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

function upsertNote(stepRecord, note) {
  stepRecord.notes = ensureArray(stepRecord.notes);
  if (!stepRecord.notes.includes(note)) {
    stepRecord.notes.push(note);
  }
}

function getStepRecord(manifest, step) {
  const steps = ensureArray(manifest.steps);
  return steps.find((item) => item.step === step) || null;
}

function stepStatus(manifest, step) {
  const record = getStepRecord(manifest, step);
  return record?.status || 'missing';
}

function isPreReportAudit(step, agent, extraData) {
  if (step !== 'audit' || agent !== 'report-reviewer') return false;
  return extraData.audit_mode === 'pre_report' || extraData.PRE_REPORT_AUDIT === true;
}

function prerequisitesFor(step, agent, extraData) {
  if (isPreReportAudit(step, agent, extraData)) {
    return ['diagnostician'];
  }
  return STEP_PREREQUISITES[step] || [];
}

function enforceStepPrerequisites(manifest, step, eventName, agent, extraData) {
  if (!step || !['step_start', 'agent_start'].includes(eventName)) return;
  const prerequisites = prerequisitesFor(step, agent, extraData);
  const incomplete = prerequisites.filter((requiredStep) => stepStatus(manifest, requiredStep) !== 'completed');
  if (incomplete.length > 0) {
    console.error(
      JSON.stringify(
        {
          ok: false,
          error: 'PIPELINE_ORDER_VIOLATION',
          step,
          agent,
          missing_prerequisites: incomplete
        },
        null,
        2
      )
    );
    process.exit(1);
  }
}

function judgeGateIssues() {
  // An exhausted repair budget only authorizes a failed draft. A fresh
  // Judge pass cannot clear a separate preflight rejection.
  const judgePath = join(runDir, '05_review', 'judge_feedback.json');
  if (!fs.existsSync(judgePath)) {
    return ['05_review/judge_feedback.json is missing'];
  }

  const judge = readJson(judgePath, null);
  if (!judge || typeof judge !== 'object') {
    return ['05_review/judge_feedback.json is unreadable'];
  }

  const score = Number(judge.overall_score ?? judge.score ?? judge.judge_score ?? 0);
  const verdict = typeof judge.verdict === 'object' ? judge.verdict?.verdict : judge.verdict;
  const blockingIssues = Array.isArray(judge.blocking_issues) ? judge.blocking_issues.length : 0;
  const reasoningBlocking = Array.isArray(judge.reasoning_chain_audit?.blocking_issues)
    ? judge.reasoning_chain_audit.blocking_issues.length
    : 0;
  const noOverClaimingValue = judge.criteria_scores?.no_over_claiming?.blocking_issues;
  const noOverClaimingBlocking = Array.isArray(noOverClaimingValue)
    ? noOverClaimingValue.length
    : Number(noOverClaimingValue ?? 0);
  const issues = [];

  const schema = join(import.meta.dirname, '../schemas/judge_feedback_schema.json');
  const validation = validateFiles(schema, judgePath);
  if (!validation.valid) issues.push('judge schema: ' + JSON.stringify(validation.errors.slice(0,3)));
  issues.push(...checkReviewCycle(runDir));
  const mode = readJson(join(runDir, '00_input/run_config.json'))?.run_mode;
  if (mode !== 'fast' || manifest.execution_policy?.run_mode === 'full') {
    if (!currentPreflightPassed(runDir)) {
      issues.push('CP-6 requires PREFLIGHT_PASS. Dispatch report-reviewer with PRE_REPORT_AUDIT=true on the revised evidence before reporting.');
    }
  }
  if (!Number.isFinite(score) || score < 90) issues.push(`judge overall_score ${Number.isFinite(score) ? score : 'missing'} < 90`);
  if (verdict !== 'pass') issues.push(`judge verdict is ${verdict || 'missing'}, not pass`);
  if (blockingIssues > 0 || reasoningBlocking > 0 || noOverClaimingBlocking > 0) {
    issues.push(`judge blocking issues present (${blockingIssues + reasoningBlocking + noOverClaimingBlocking})`);
  }

  return issues;
}

function enforceReporterJudgeGate(step, eventName, agent) {
  if (!['step_start', 'agent_start'].includes(eventName)) return;
  if (step !== 'reporter' && agent !== 'reporter') return;

  const issues = judgeGateIssues();
  if (issues.length > 0) {
    console.error(
      JSON.stringify(
        {
          ok: false,
          error: 'JUDGE_GATE_NOT_PASSED',
          step,
          agent,
          issues
        },
        null,
        2
      )
    );
    process.exit(1);
  }
}

function enforceCompletionJudgeGate(step, eventName, status) {
  const claimsFinalCompletion =
    eventName === 'run_completed' ||
    eventName === 'artifact_finalize_complete' ||
    (eventName === 'step_complete' && step === 'present') ||
    (eventName === 'artifact_check_complete' && (status === 'PASS' || extraData.integrity_check === 'PASS'));

  if (!claimsFinalCompletion) return;

  const issues = judgeGateIssues();
  if (issues.length > 0) {
    console.error(
      JSON.stringify(
        {
          ok: false,
          error: 'JUDGE_GATE_NOT_PASSED',
          event: eventName,
          step,
          issues
        },
        null,
        2
      )
    );
    process.exit(1);
  }
}

// Only runs with a report repair require a new chain of role-specific receipts.
// Bind each completion to the actual files, including the reviewed report.
const reportRoles = [
  ['reporter', 'reporter', 'report.md', 'run_summary.json'],
  ['report-reviewer', 'audit', 'optimizer.md'],
  ['html-visualizer', 'present', 'diagnostic-report.html', 'render_manifest.json', 'html_selfcheck.json'],
  ['html-reviewer', 'present', '05_review/html_review.json'],
];
const repairInputs = [
  '04_diagnostics/diagnosis.json', '04_diagnostics/evidence.json',
  '04_diagnostics/confidence.json', '04_diagnostics/reasoning_chain.json',
  '05_review/judge_feedback.json', '05_review/optimizer_preflight.md',
];

function rejectRepair(reason) {
  console.error(JSON.stringify({ok:false, error:'REPORT_REPAIR_GATE', reason}));
  process.exit(1);
}

function fileVersion(file) {
  const path = join(runDir, file);
  if (!fs.existsSync(path)) return null;
  return createHash('sha256').update(fs.readFileSync(path)).digest('hex');
}

// Only the diagnostic inputs and CP-6 decisions are frozen. The finalizer
// may rewrite its own closure, inventory, manifest and event files.
function inputVersion(file) {
  const path = join(runDir, file);
  if (!fs.existsSync(path)) {
    if (file.endsWith('optimizer_preflight.md')) return null; // fast mode
    rejectRepair('Missing diagnostic input: ' + file);
  }
  let text = fs.readFileSync(path, 'utf8').replace(/\r\n/g, '\n').trim();
  if (file.endsWith('.json')) {
    try {
      text = JSON.stringify(JSON.parse(text), (_, value) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
    } catch { rejectRepair('Invalid diagnostic input: ' + file); }
  }
  return createHash('sha256').update(text).digest('hex');
}

function failedFinalization(events) {
  const check = events.at(-2);
  const failure = events.at(-1);
  const report = readJson(join(runDir, 'pipeline_finalize_report.json'));
  const verified = Date.parse(report?.verified_at);
  return manifest.status === 'failed' && stepStatus(manifest, 'audit') === 'completed' &&
    !manifest.steps.some(step => step.status === 'in_progress') &&
    check?.event === 'artifact_check_complete' && check.agent === 'main-agent' && check.step === 'present' &&
    check.artifact === 'pipeline_finalize_checks' && check.integrity_check === 'CHECKED' &&
    failure?.event === 'run_failed' && failure.agent === 'main-agent' && failure.step === 'present' &&
    failure.status === 'FAIL' && failure.finalize_report === 'pipeline_finalize_report.json' &&
    report?.overall === 'FAIL' && Date.parse(check.timestamp) <= verified && verified <= Date.parse(failure.timestamp) &&
    Object.values(report.steps_summary || {}).some(stage => stage?.pass === false);
}

function beginReportRepair(events, count) {
  if (flag('--agent') !== 'main-agent' || inferredStep !== 'reporter' ||
      typeof event.reason !== 'string' || !event.reason.trim()) {
    rejectRepair('Expected --agent main-agent --step reporter and a nonempty reason');
  }
  if (count >= 2) rejectRepair('Maximum two report repairs per run');
  if (['diagnostician','judge','reporter'].some(step => stepStatus(manifest, step) !== 'completed')) {
    rejectRepair('A completed diagnosis, Judge and Reporter are required');
  }
  const present = stepStatus(manifest,'present');
  const busy = new Set();
  for (const e of events) {
    if (e.event === 'run_completed') rejectRepair('Run already delivered');
    if (e.event === 'artifact_finalize_start') busy.add('finalize');
    if (e.event === 'artifact_finalize_complete') busy.delete('finalize');
    const preflight = isPreReportAudit(e.step,e.agent,e);
    if (present !== 'completed' && (!['audit', 'present'].includes(e.step) || preflight)) continue;
    const task = preflight ? 'preflight' : e.agent;
    if (e.event === 'agent_start') busy.add(task);
    if (e.event === 'agent_complete') busy.delete(task);
  }
  if (busy.size || stepStatus(manifest,'audit') === 'in_progress' || manifest.status === 'completed' ||
      present === 'in_progress' || (present === 'completed' && !failedFinalization(events))) {
    rejectRepair('Audit or delivery active or completed without verified finalization failure');
  }
  const issues = judgeGateIssues();
  if (issues.length) rejectRepair('CP-6: ' + issues.join(', '));
  event.repair_round = count + 1;
  event.html_opt_out = fs.existsSync(join(runDir,'00_input/html_opt_out'));
  event.input_versions = Object.fromEntries(repairInputs.map(file => [file, inputVersion(file)]));
  event.archive = '05_review/report_repair_' + event.repair_round;
  const archive = join(runDir, event.archive);
  fs.mkdirSync(archive);
  if (present === 'completed') {
    for (const file of ['pipeline_finalize_report.json','evidence_closure_report.json']) {
      if (fs.existsSync(join(runDir,file))) fs.copyFileSync(join(runDir,file),join(archive,file));
    }
  }
  for (const [, , ...files] of reportRoles) {
    for (const file of files) {
      if (fs.existsSync(join(runDir,file))) fs.copyFileSync(join(runDir,file),join(archive,basename(file)));
    }
  }
  reopenSteps(manifest.steps, eventName);
  manifest.status = 'initialized';
  manifest.pipeline.report_repair_count = event.repair_round;
  manifest.pipeline.current_step = manifest.pipeline.current_owner = 'reporter';
  delete manifest.pipeline.integrity.last_artifact_check;
}

function enforceReportRepair() {
  // A failed finalizer may follow a complete presentation. Require the old
  // approval chain to still match before archiving it and starting over.
  const retry = eventName === 'report_repair' && stepStatus(manifest, 'present') === 'completed';
  const delivery = retry || ['artifact_finalize_complete','run_completed'].includes(eventName)
    || (inferredStep === 'present' && (eventName === 'step_complete' || (eventName === 'agent_complete' && agent === 'main-agent')))
    || (eventName === 'artifact_check_complete' && (event.artifact === 'pipeline_finalize_checks'
      || event.status === 'PASS' || event.integrity_check === 'PASS'));
  if (!delivery && !manifest.pipeline.report_repair_count && eventName !== 'report_repair' && event.event !== 'report_repair') return;
  const {events, corruptLines} = readEventsFile(logPath);
  const count = events.filter(e => e.event === 'report_repair').length;
  if (!count && !manifest.pipeline.report_repair_count && eventName !== 'report_repair' && event.event !== 'report_repair') return;
  if (corruptLines || count !== (manifest.pipeline.report_repair_count || 0) ||
      event.event !== eventName || event.agent !== agent || event.step !== (inferredStep || undefined)) {
    rejectRepair('Inconsistent repair event log or identity');
  }
  const lifecycle = ['agent_start','agent_complete','step_start','step_complete'].includes(eventName);
  if (eventName !== 'report_repair' && !delivery && (!lifecycle || isPreReportAudit(inferredStep,agent,extraData))) return;
  const role = reportRoles.findIndex(([owner]) => owner === agent);
  if (eventName !== 'report_repair' && role < 0 && !delivery && !['reporter','audit','present'].includes(inferredStep)) return;
  const lastReset = events.findLastIndex(e => ['report_repair','repair_spawn'].includes(e.event));
  const reset = events[lastReset];
  if (reset?.event === 'report_repair') {
    const changed = repairInputs.find(file => reset.input_versions?.[file] !== inputVersion(file));
    if (changed) rejectRepair('Diagnostic input changed; use repair_spawn: ' + changed);
  }
  if (eventName === 'report_repair' && !retry) return beginReportRepair(events, count);
  if (!delivery && (role < 0 ? agent !== 'main-agent' || inferredStep !== 'present'
    : reportRoles[role][1] !== inferredStep || !eventName.startsWith('agent_'))) {
    rejectRepair('Use the assigned roles and agent_start / agent_complete for a report repair');
  }
  const latest = new Map();
  for (const e of events.slice(lastReset + 1)) {
    if (!['agent_start','agent_complete'].includes(e.event) || isPreReportAudit(e.step,e.agent,e)) continue;
    const index = reportRoles.findIndex(([owner]) => owner === e.agent);
    if (index < 0) continue;
    // Rebuilding an upstream artifact invalidates all approvals of its old version.
    if (e.event === 'agent_start') {
      for (const [owner] of reportRoles.slice(index + 1)) latest.delete(owner);
    }
    latest.set(e.agent,e);
  }
  const skipHtml = (!count || events.find(e => e.event === 'report_repair').html_opt_out) && fs.existsSync(join(runDir,'00_input/html_opt_out'));
  const required = delivery ? (skipHtml ? 2 : 4) : role < 0 ? 2 : role;
  for (const [owner, , ...files] of reportRoles.slice(0, required)) {
    const done = latest.get(owner);
    if (done?.event !== 'agent_complete' || done.errors ||
        files.some(f => count ? !done.versions?.[f] || done.versions[f] !== fileVersion(f) : !fileVersion(f))) {
      rejectRepair('Missing or stale approval chain: ' + owner);
    }
    if (owner === 'report-reviewer' && !hasFinalEndorsement(fs.readFileSync(join(runDir,'optimizer.md'),'utf8'))) {
      rejectRepair('Revised report needs ENDORSED');
    }
    if (owner === 'html-reviewer' && readJson(join(runDir,files[0]))?.verdict !== 'pass') rejectRepair('HTML review must pass');
  }
  if (retry) return beginReportRepair(events, count);
  if (delivery || role < 0) return;
  const [, , ...files] = reportRoles[role];
  const previous = latest.get(agent);
  if (eventName === 'agent_start') {
    for (const [owner] of reportRoles.slice(role)) {
      if (latest.get(owner)?.event === 'agent_start') rejectRepair('Role already running: ' + owner);
    }
    event.previous_version = fileVersion(files[0]);
  } else {
    if (previous?.event !== 'agent_start') rejectRepair('Missing new agent_start: ' + agent);
    event.versions = Object.fromEntries(files.map(f => [f,fileVersion(f)]));
    if (!errors && (files.some(f => !event.versions[f]) || previous.previous_version === event.versions[files[0]])) {
      rejectRepair('Missing or unchanged output: ' + files[0]);
    }
  }
}

if (!runDir) {
  console.error('Usage: node append-pipeline-event.mjs <run_dir> --event <event> [--agent <agent>] [--step <pipeline_step>] [--files a,b] [--data <json>] [--errors <text>] [--status <status>]');
  process.exit(1);
}

const eventName = flag('--event');
if (!eventName || !VALID_EVENTS.has(eventName)) {
  console.error(`Missing or invalid --event. Supported events: ${Array.from(VALID_EVENTS).join(', ')}`);
  process.exit(1);
}

const manifestPath = join(runDir, 'run_manifest.json');
const manifestRead = readText(manifestPath);
let manifest = null;
if (manifestRead.ok) {
  try {
    const parsed = JSON.parse(manifestRead.text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) manifest = parsed;
  } catch (_) { /* corrupt JSON → rebuild below */ }
}
if (!manifest) {
  // 损坏的 manifest 不再硬退出：事件日志是 append-only 事实源，先重建。
  const rebuilt = rebuildManifestFromEvents({
    manifestPath,
    corruptText: manifestRead.ok ? manifestRead.text : null,
  });
  if (!rebuilt.ok) {
    console.error(
      `Missing or unreadable run_manifest.json at ${manifestPath}\n`
      + `  - manifest: ${manifestRead.ok ? 'present but not a JSON object (corrupt)' : `unreadable (${manifestRead.error.message})`}\n`
      + `  - rebuild from .pipeline_events.jsonl failed: ${rebuilt.reason}`
    );
    process.exit(1);
  }
  console.error(
    `WARNING: run_manifest.json was ${manifestRead.ok ? 'corrupt' : 'unreadable'} — rebuilt from .pipeline_events.jsonl `
    + `(${rebuilt.events} event(s)${rebuilt.corruptLines ? `, ${rebuilt.corruptLines} corrupt line(s) skipped` : ''})`
    + `${rebuilt.backupPath ? `; corrupt copy: ${rebuilt.backupPath}` : ''}`
  );
  manifest = rebuilt.manifest;
}
manifest.steps = ensureArray(manifest.steps);
manifest.pipeline = manifest.pipeline || {
  version: 'v6.5',
  current_step: null,
  current_owner: null,
  diag_iters_total: 0,
  repair_spawn_count: 0,
  artifact_finalize_runs: 0,
  integrity: {}
};
manifest.pipeline.integrity = manifest.pipeline.integrity || {};

const logPath = join(runDir, '.pipeline_events.jsonl');
const agent = flag('--agent') || 'main-agent';
let explicitStep = flag('--step');
// 防御：显式 --step 若不在 manifest 步骤清单且该 agent 有标准映射，则纠正为映射步骤
// （历史事故：派发提示词写 --step report，而 manifest 步骤名为 reporter）。
if (explicitStep && AGENT_TO_STEP[agent]) {
  const manifestStepNames = new Set((manifest?.steps || []).map(s => s.step));
  if (!manifestStepNames.has(explicitStep) && manifestStepNames.has(AGENT_TO_STEP[agent])) {
    console.error(JSON.stringify({
      ok: false,
      error: 'STEP_NAME_CORRECTED',
      from: explicitStep,
      to: AGENT_TO_STEP[agent],
    }, null, 2));
    explicitStep = AGENT_TO_STEP[agent];
  }
}
const inferredStep = explicitStep || AGENT_TO_STEP[agent] || null;
const filesWritten = parseFiles(flag('--files'));
const extraData = parseJsonFlag('--data', {});
const errors = flag('--errors');
const status = flag('--status');
const allowMissingFiles = args.includes('--allow-missing-files');
const event = {
  event: eventName,
  agent,
  timestamp: new Date().toISOString(),
  ...extraData
};

if (inferredStep) {
  event.step = inferredStep;
}
if (filesWritten.length > 0) {
  event.files_written = filesWritten;
}
if (errors !== undefined) {
  event.errors = errors;
}
if (status) {
  event.status = status;
}

enforceStepPrerequisites(manifest, inferredStep, eventName, agent, extraData);
const reviewIssues = checkReviewCycle(runDir, event);
if (reviewIssues.length) {
  console.error(JSON.stringify({ok:false, error:'REVIEW_CYCLE_INVALID', issues:reviewIssues}));
  process.exit(1);
}
enforceReporterJudgeGate(inferredStep, eventName, agent);
enforceCompletionJudgeGate(inferredStep, eventName, status);
enforceReportRepair();

if (filesWritten.length > 0 && ['agent_complete', 'step_complete', 'artifact_finalize_complete'].includes(eventName) && !allowMissingFiles) {
  const missingFiles = filesWritten.filter((filePath) => !fs.existsSync(join(runDir, filePath)));
  if (missingFiles.length > 0) {
    console.error(
      JSON.stringify(
        {
          ok: false,
          error: 'PIPELINE_OUTPUT_MISSING',
          step: inferredStep,
          missing_files: missingFiles
        },
        null,
        2
      )
    );
    process.exit(1);
  }
}

const shouldUpdateStepRecord = ownsStep(inferredStep, agent, extraData);
const stepRecord = inferredStep && shouldUpdateStepRecord ? getStepRecord(manifest, inferredStep) : null;

if (stepRecord) {
  if (eventName === 'dependency_wait') {
    upsertNote(stepRecord, `dependency_wait:${extraData.waiting_for || 'unknown'}`);
  }

  if (eventName === 'dependency_ready') {
    upsertNote(stepRecord, `dependency_ready:${extraData.dependency || extraData.waiting_for || 'unknown'}`);
  }

  if (['step_start', 'agent_start'].includes(eventName)) {
    // 回退守卫：已完成（或带错误完成）的步骤不允许被迟到的 start 事件翻回
    // in_progress——那会让前置条件门与真实进度脱钩（2026-10-13 fieldtest 实测）。
    if (['completed', 'completed_with_errors'].includes(stepRecord.status || '')) {
      console.error(JSON.stringify({
        ok: false,
        error: 'STEP_ALREADY_COMPLETED',
        step: inferredStep,
        status: stepRecord.status,
        hint: 'For report-only corrections use report_repair. Use repair_spawn only for a new diagnosis.'
      }, null, 2));
      process.exit(1);
    }
    stepRecord.status = 'in_progress';
    stepRecord.started_at = stepRecord.started_at || event.timestamp;
    stepRecord.attempts = (stepRecord.attempts || 0) + 1;
    stepRecord.last_event = eventName;
    manifest.pipeline.current_step = inferredStep;
    manifest.pipeline.current_owner = agent;
  }

  if (['step_complete', 'agent_complete'].includes(eventName)) {
    stepRecord.status = errors ? 'completed_with_errors' : 'completed';
    stepRecord.completed_at = event.timestamp;
    stepRecord.last_event = eventName;
    stepRecord.outputs = Array.from(new Set([...(stepRecord.outputs || []), ...filesWritten]));
    if (errors) {
      upsertNote(stepRecord, `errors:${errors}`);
    }
  }
}

if (eventName === 'repair_spawn') {
  if (agent !== 'main-agent' || inferredStep !== 'diagnostician') {
    console.error('Use --event repair_spawn --agent main-agent --step diagnostician only for a new diagnosis attempt. Log reviews, audits and HTML work with agent_start and agent_complete.');
    process.exit(1);
  }
  reopenSteps(manifest.steps, eventName);
  manifest.pipeline.diag_iters_total = (manifest.pipeline.diag_iters_total || 0) + 1;
  manifest.pipeline.repair_spawn_count = (manifest.pipeline.repair_spawn_count || 0) + 1;
}

if (eventName === 'repair_cap_reached') {
  manifest.pipeline.integrity.repair_cap_reached = true;
}

if (eventName === 'artifact_finalize_start') {
  manifest.pipeline.artifact_finalize_runs = (manifest.pipeline.artifact_finalize_runs || 0) + 1;
}

if (eventName === 'artifact_finalize_complete') {
  manifest.pipeline.current_step = 'present';
  manifest.pipeline.current_owner = 'main-agent';
}

if (eventName === 'artifact_check_complete') {
  manifest.pipeline.integrity.last_artifact_check = status || extraData.integrity_check || 'unknown';
  if (extraData.skipped_stage && extraData.reason) {
    const audit = manifest.execution_policy?.audit;
    if (!manifest.execution_policy || !audit) {
      console.error('SKIPPED_STAGE_POLICY_MISSING: run_manifest.execution_policy.audit is required');
      process.exit(1);
    }
    const record = { stage: extraData.skipped_stage, reason: extraData.reason, event: eventName };
    const skipped = audit.skipped_stages = Array.isArray(audit.skipped_stages) ? audit.skipped_stages : [];
    const index = skipped.findIndex(item => item.stage === record.stage);
    if (index >= 0) skipped[index] = record;
    else skipped.push(record);
  }
}

let priorCompletion;
if (eventName === 'run_completed') {
  // The finalizer and the dispatcher may retry with different step names.
  // Only reuse a receipt after all current delivery gates have passed.
  if (manifest.status === 'completed' && agent === 'main-agent' && !event.errors && (!event.status || event.status === 'PASS')) {
    const { events, corruptLines } = readEventsFile(logPath);
    const last = events.findLast(e => ['run_initialized','repair_spawn','report_repair','run_failed','run_completed'].includes(e.event));
    if (!corruptLines && last?.event === 'run_completed' && last.agent === agent && last.timestamp &&
        !last.errors && (!last.status || last.status === 'PASS')) priorCompletion = last;
  }
  manifest.status = 'completed';
  const presentStep = getStepRecord(manifest, 'present');
  if (presentStep) {
    presentStep.status = 'completed';
    presentStep.completed_at = priorCompletion?.timestamp || event.timestamp;
    presentStep.last_event = eventName;
  }
}

if (eventName === 'run_failed') {
  manifest.status = 'failed';
}

if (eventName.startsWith('clarification_')) {
  const clarificationStep = getStepRecord(manifest, 'clarification_gate');
  if (clarificationStep) {
    clarificationStep.status = 'completed';
    clarificationStep.completed_at = event.timestamp;
    clarificationStep.last_event = eventName;
    clarificationStep.attempts = Math.max(clarificationStep.attempts || 0, 1);
  }
}

if (!priorCompletion) {
  manifest.updated_at = event.timestamp;
  fs.appendFileSync(logPath, `${JSON.stringify(event)}\n`);
}
writeJson(manifestPath, manifest);

console.log(JSON.stringify({ ok: true, log_path: logPath, manifest_path: manifestPath,
  event: priorCompletion || event, ...(priorCompletion ? { duplicate: true } : {}) }, null, 2));
