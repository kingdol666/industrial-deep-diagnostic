#!/usr/bin/env node
// Group mechanical operations. This helper never dispatches or impersonates a specialist.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync, statSync, writeFileSync, mkdirSync, renameSync, mkdtempSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { fastReuse, findMatch } from '../../../../.claude/shared/scripts/ontology_store.mjs';
import { preflightPassed } from './stage-validation.mjs';
import { visualProvenanceIssue } from './visual-provenance.mjs';
import { validateFiles } from '../../../../.claude/shared/scripts/validate.mjs';
import { checkReviewCycle, REVIEW_POLICY } from '../../../../.claude/shared/scripts/review-cycle.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const shared = resolve(here, '../../../../.claude/shared/scripts');
const skills = resolve(here, '../../../../.claude/skills');
const [action, ...args] = process.argv.slice(2);
const read = path => JSON.parse(readFileSync(path, 'utf8'));
const save = (path, data) => writeFileSync(path, JSON.stringify(data, null, 2) + '\n');
function invoke(bin, argv, allowFailure = false) {
  const r = spawnSync(bin, argv, { encoding: 'utf8', windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0 && !allowFailure) throw Error((r.stderr || r.stdout || 'exit ' + r.status).slice(0, 1400));
  return r;
}
function node(script, ...params) {
  return JSON.parse(invoke(process.execPath, [script, ...params]).stdout);
}
function python() {
  const result = node(join(shared, 'uv_env_setup.mjs'));
  if (!result.ok || !result.python) throw Error('shared Python environment unavailable');
  return result.python;
}

async function prepare() {
  const [name, raw, question, mode = 'auto', source, base] = args;
  if (!name || !/^[a-zA-Z0-9_一-龥-]{1,100}$/.test(name) || !raw || !question ||
      !['full','extend','auto','reuse'].includes(mode)) throw Error('prepare <scene> <csv or bundle> <question> [ontology mode] [source] [workspace]');
  const dir = resolve(raw);
  let data = dir;
  if (statSync(dir).isDirectory()) {
    const files = readdirSync(dir);
    const csv = files.filter(f => /\.csv$/i.test(f));
    if (csv.length !== 1 || files.some(f => f !== csv[0] && ![csv[0].replace(/\.csv$/i, '.manifest.json'), csv[0].replace(/\.csv$/i, '.report_context.json')].includes(f)))
      throw Error('Complex input: use Step 0.5 E-1/E-1H, retaining all sources');
    data = join(dir, csv[0]);
  }
  if (!/\.csv$/i.test(data)) throw Error('Non-CSV input: use Step 0.5');
  const manifestFile = data.replace(/\.csv$/i, '.manifest.json');
  const origin = existsSync(manifestFile) ? read(manifestFile) : {};
  if (origin.line_id && process.env.IDD_LINE_ID && origin.line_id !== process.env.IDD_LINE_ID)
    throw Error('Input line mismatch');
  const lineBound = process.env.IDD_LINE_ID || origin.line_id;
  const authorized = !lineBound || Boolean(process.env.IDD_LINE_ID && source && process.env.IDD_ONTOLOGY_SOURCE &&
    resolve(source) === resolve(process.env.IDD_ONTOLOGY_SOURCE));
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(data)) hash.update(chunk);
  const sha256 = hash.digest('hex');
  if (origin.sha256 && origin.sha256 !== sha256) throw Error('Input SHA-256 mismatch');
  const py = python();
  const info = node(join(here, 'inspect.mjs'), data, '--rows', '2');
  if (!info.rows || !info.columns || (origin.rows != null && origin.rows !== info.rows) ||
      (Array.isArray(origin.columns) && JSON.stringify(origin.columns) !== JSON.stringify(info.column_details.map(c => c.name))))
    throw Error('Empty CSV or inconsistent source shape: inspect input before proceeding');
  const {run_dir: run} = node(join(here, 'setup.mjs'), '--name', name, '--mode', 'full',
    '--base-dir', resolve(base || process.env.IDD_WORKSPACE_DIR || join(here, '../../../../workspace/diagnostic-runs')));
  const event = (type, step, extra = {}) => node(join(shared, 'append-pipeline-event.mjs'), run,
    '--event', type, '--step', step, '--agent', 'main-agent', '--data', JSON.stringify(extra));
  const path = name => join(run, '00_input', name + '.json');
  const config = read(path('run_config'));
  config.data_path = data;
  config.user_objective = question;
  config.ontology = authorized ? { mode, source: source || null } : {mode:'full', source:null};
  save(path('run_config'), config);
  event('step_start', 'inspect', {data_path: data});
  save(path('input_manifest'), {...info, files: [{path:data, sha256}], source_id: origin.source_id, call_id: origin.call_id});
  save(path('user_context'), { analysis_question:question, interaction_mode:'auto', line_id:process.env.IDD_LINE_ID || origin.line_id });
  const context = data.replace(/\.csv$/i, '.report_context.json');
  if (existsSync(context)) save(path('report_context'), read(context));
  invoke(process.execPath, [join(shared,'validate.mjs'),join(shared,'../schemas/run_config_schema.json'),path('run_config')]);
  event('step_complete', 'inspect', {rows:info.rows, columns:info.columns, sha256});
  if (info.rows <= 20000) event('artifact_check_complete', 'inspect',
    {skipped_stage:'data_profile_prepass', reason:'below_20k_rows', integrity_check:'NOT_APPLICABLE'});
  let reused = false;
  if ((mode === 'auto' || mode === 'reuse') && authorized) {
    // The runtime selects the line-authorized asset. A matching CSV header
    // alone is not sufficient to borrow a different line's physical model.
    const scene = source ? basename(dirname(dirname(resolve(source)))) : undefined;
    const match = findMatch(data, {scene});
    if (match.match === 'exact' && (!source || resolve(source) === resolve(match.ontology_path))
        && existsSync(join(dirname(match.ontology_path),'schema.json'))) {
      const result = fastReuse({dataPath:data, runDir:run, scene:match.scene_key});
      if (result.fastPath) {
        event('step_complete', 'context_builder', {fastpath:true, reason:result.reason});
        event('clarification_auto_inferred', 'clarification_gate', {status:'AUTO_RESOLVED'});
        reused = true;
      }
    }
  }
  return {run_dir:run, data_path:data, python:py, rows:info.rows, columns:info.columns,
    time_column:info.time_column, profile_prepass:info.rows > 20000, ontology_reused:reused,
    next:reused?'data-processor':'context-builder'};
}

// Inspect only the handoff. A premature OMP task must return to the caller
// without polling, writing events, or starting competing hypotheses.
function diagnoseReady(run) {
  const log = readFileSync(join(run, '.pipeline_events.jsonl'), 'utf8').split(/\r?\n/).filter(s => s.trim()).map(JSON.parse);
  const strict = log.find(e => e.event === 'run_initialized')?.review_policy === REVIEW_POLICY;
  const lifecycle = (agent, step) => log.findLastIndex(e => e.step === step &&
    ((e.agent === agent && ['agent_start','agent_complete'].includes(e.event)) ||
      (!strict && e.agent === 'main-agent' && ['step_start','step_complete'].includes(e.event))));
  const processed = lifecycle('data-processor', 'data_processor');
  const manifest = read(join(run,'run_manifest.json'));
  const status = step => manifest.steps.find(s => s.step === step)?.status;
  if (processed < 0 || !['agent_complete','step_complete'].includes(log[processed].event) || log[processed].errors ||
      status('data_processor') !== 'completed') throw Error('BLOCKED: wait for data-processor completion');
  const started = lifecycle('diagnostician','diagnostician');
  if (strict && (started <= Math.max(processed,log.findLastIndex(e => e.event === 'repair_spawn')) ||
      log[started].event !== 'agent_start' || status('diagnostician') !== 'in_progress')) {
    throw Error('BLOCKED: dispatcher must record a fresh diagnostician start after CP-4');
  }
  const plots = read(join(run,'03_figures/plot_manifest.json'))?.plots;
  const visual = join(run,'03_figures/visual_analysis.json');
  if (strict && existsSync(visual)) {
    const issue = visualProvenanceIssue(read(visual));
    if (issue) throw Error('BLOCKED: ' + issue);
  }
  const handoff = read(join(run,'02_processed/data_analysis_conclusion.json'));
  if (!Array.isArray(plots) || !plots.length || !handoff || !Object.keys(handoff).length) {
    throw Error('BLOCKED: missing CP-4 handoff or plots');
  }
  return {ready:true, checkpoint:'CP-4', plots:plots.length};
}

function review(run) {
  const feedback = join(run, '05_review/judge_feedback.json');
  const validation = validateFiles(join(here,'../schemas/judge_feedback_schema.json'), feedback);
  if (!validation.valid) throw Error('CP-6: judge schema ' + JSON.stringify(validation.errors.slice(0,4)));
  const issues = checkReviewCycle(run);
  if (issues.length) throw Error('CP-6: ' + issues.join(' | '));
  const gate = invoke(process.execPath,[join(skills,'industrial-judge/scripts/judge-gate-check.mjs'),run,'--skip-summary'],true);
  const {overall_score, verdict, blocking_issues, repair_scope} = read(feedback);
  const preflight = read(join(run,'00_input/run_config.json')).run_mode === 'fast' ? 'not_required'
    : preflightPassed(run) ? 'PREFLIGHT_PASS' : 'missing_or_blocked';
  // Surface the exact finding that case recall will ingest. A new hypothesis
  // body or repair history alone does not update this field.
  const file = join(run,'04_diagnostics/diagnosis.json');
  const primary = existsSync(file) ? read(file)?.primary_finding : null;
  return {ready:gate.status === 0 && preflight !== 'missing_or_blocked',
    primary_finding: typeof primary === 'string' ? primary : null,
    overall_score, verdict, preflight, issues:JSON.parse(gate.stdout).issues, blockers:blocking_issues.length,
    repair_scope:repair_scope || []};
}

function chapters(run) {
  const current = review(run);
  if (!current.ready) throw Error('CP-6: ' + JSON.stringify(current).slice(0,1400));
  const results = {};
  for (const [step, command] of [
    ['advisory', () => invoke(python(), [join(skills,'industrial-improvement-advisor/scripts/integrated_advisory.py'), '--run-dir',run,'--origin','diagnosis'], true)],
    ['case_recall', () => invoke(process.execPath, [join(skills,'industrial-case-recall/scripts/case_recall.mjs'),'recall','--run-dir',run], true)],
  ]) {
    const dir = join(run,step);
    const statusFile = join(dir,'step_status.json');
    try {
      // Retain prior revisions for audit. A crashed adapter must never
      // inherit a successful status or ready-to-embed chapter from one.
      const old = ['step_status.json','chapter.md','chapter.html','prior_cases.md','prior_cases.json','advisory_actions.json']
        .filter(f => existsSync(join(dir, f)));
      if (old.length) {
        const backup = mkdtempSync(join(dir,'previous-'));
        for (const f of old) renameSync(join(dir,f),join(backup,f));
      }
      const result = command();
      const status = read(statusFile).status;
      if (result.status !== 0 && !(result.status === 2 && status === 'empty')) throw Error('child exit ' + result.status);
      if (!['used','skipped','empty','failed','completed'].includes(status)) throw Error('invalid step status');
      if (['used','completed'].includes(status) && !statSync(join(dir,'chapter.md')).size) throw Error('empty chapter');
      results[step] = status;
    } catch (e) {
      results[step] = 'failed';
      try {
        mkdirSync(dir,{recursive:true});
        save(statusFile,{status:'failed',reason:String(e.message).slice(0,240)});
      } catch { console.error(step + ' failed to persist status'); }
    }
  }
  return results;
}

function finish(run) {
  const r = invoke(process.execPath,[join(here,'pipeline-finalize.mjs'),run,dirname(here)],true);
  const log = invoke(process.execPath,[join(here,'pipeline-log-check.mjs'),run],true);
  const summary = JSON.parse(r.stdout);
  const proof = JSON.parse(log.stdout);
  if (r.status !== 0 || log.status !== 0) {
    process.exitCode = 1;
    const failed = [...summary.inventory_details, ...summary.schema_details, ...summary.steps_summary.judge_cross_audit.checks,
      ...summary.steps_summary.event_archive.checks].filter(r => r.critical && !/^(VALID|PASS|OK|CLEAR|NOT_APPLICABLE)/.test(r.status));
    return {overall:'FAIL', failed, closure:summary.steps_summary.closure, issues:proof.issues, details:'pipeline_finalize_report.json'};
  }
  return {overall:summary.overall, log:proof.validation, next:'9.5 and enhancement policy'};
}

try {
  let result;
  if (action === 'prepare') result = await prepare();
  else if (action === 'diagnose-ready') result = diagnoseReady(resolve(args[0]));
  else if (action === 'review') {
    result = review(resolve(args[0]));
    if (!result.ready) process.exitCode = 1;
  }
  else if (action === 'chapters') result = chapters(resolve(args[0]));
  else if (action === 'finish') result = finish(resolve(args[0]));
  else throw Error('Usage: deep-steps.mjs prepare|diagnose-ready|review|chapters|finish ...');
  console.log(JSON.stringify(result));
} catch (error) {
  console.error(action === 'diagnose-ready' && !error.message.startsWith('BLOCKED') ? 'BLOCKED: ' + error.message : error.message);
  process.exitCode = 1;
}
