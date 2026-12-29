#!/usr/bin/env node
// pipeline-log-check.mjs — Validate that the pipeline event log proves the run
// actually executed in a disciplined order rather than only producing files.
//
// Usage: node pipeline-log-check.mjs <run_dir>

import fs from 'fs';
import { join } from 'path';
import { visualProvenanceIssue } from './visual-provenance.mjs';
import { REVIEW_POLICY } from '../../../../.claude/shared/scripts/review-cycle.mjs';

const args = process.argv.slice(2);
const runDir = args[0];

if (!runDir) {
  console.error('Usage: node pipeline-log-check.mjs <run_dir>');
  process.exit(1);
}

const logPath = join(runDir, '.pipeline_events.jsonl');
const knownAgents = [
  'context-builder',
  'data-processor',
  'vlm-visual-analyzer',
  'diagnostician',
  'judge',
  'reporter',
  'report-reviewer'
];

// Ontology fast path (plan v5 F1): when the run reused a store ontology via
// the deterministic fast-reuse script, context-builder was intentionally not
// dispatched — its agent events cannot be expected when it never ran. The
// fastpath flag is recorded in the step_complete event data and/or the
// clarification artifact source field.
function fastPathUsed() {
  try {
    const lines = fs.readFileSync(logPath, 'utf-8').split('\n');
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const evt = JSON.parse(line);
        if (evt?.data?.fastpath === true) return true;
      } catch { /* malformed lines handled elsewhere */ }
    }
  } catch { /* missing log handled elsewhere */ }
  try {
    const clar = JSON.parse(fs.readFileSync(join(runDir, '00_input', 'clarification_needed.json'), 'utf-8'));
    if (clar?.source === 'ontology_fastpath') return true;
  } catch { /* absent clarification is fine */ }
  // Deterministic marker written by `ontology_store.mjs reuse` (the manual
  // reuse path that skips the fast-reuse CLI). No context-builder is dispatched
  // when it is present (run 9257ab5a was flagged for exactly this path).
  try {
    const marker = JSON.parse(fs.readFileSync(join(runDir, '01_ontology', 'ontology_reuse.json'), 'utf-8'));
    if (marker?.reused_from) return true;
  } catch { /* absent marker is fine */ }
  return false;
}

const orderedSteps = [
  'setup',
  'hetero_preprocess',
  'inspect',
  'context_builder',
  'clarification_gate',
  'data_processor',
  'diagnostician',
  'judge',
  'reporter',
  'audit',
  'present'
];

const agentToStep = {
  'context-builder': 'context_builder',
  'data-processor': 'data_processor',
  'vlm-visual-analyzer': 'data_processor',
  diagnostician: 'diagnostician',
  judge: 'judge',
  reporter: 'reporter',
  'report-reviewer': 'audit'
};

const agentArtifactHints = {
  'context-builder': ['01_ontology/ontology.json', '00_input/extracted_knowledge.json'],
  'data-processor': ['02_processed/feature_summary.json', '03_figures/plot_manifest.json'],
  'vlm-visual-analyzer': ['03_figures/visual_analysis.json', '03_figures/image_captions.json'],
  diagnostician: ['04_diagnostics/diagnosis.json'],
  judge: ['05_review/judge_feedback.json'],
  reporter: ['report.md', 'run_summary.json'],
  'report-reviewer': ['optimizer.md']
};

function exists(pathLike) {
  return fs.existsSync(join(runDir, pathLike));
}

function readJson(pathLike, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(pathLike, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function nonEmptyArray(value) {
  return Array.isArray(value) && value.length > 0;
}

function requiredAgentsForObservedArtifacts() {
  const fastpath = fastPathUsed();
  const required = new Set(knownAgents.filter((agent) => {
    if (fastpath && agent === 'context-builder') return false;
    const hints = agentArtifactHints[agent] || [];
    return hints.some((hint) => exists(hint));
  }));

  if (exists('report.md') || exists('run_summary.json')) {
    required.add('judge');
    required.add('reporter');
  }
  if (exists('optimizer.md')) {
    required.add('judge');
    required.add('reporter');
    required.add('report-reviewer');
  }

  // metadata_backed_inference mode = VLM intentionally not dispatched; its
  // agent events cannot be expected when it never ran. metadata_fallback /
  // skeleton_pre_vlm are the protocol's auto-degrade names for the same
  // situation (VLM unavailable → metadata-only output, no agent dispatch).
  if (exists('03_figures/visual_analysis.json')) {
    try {
      const va = readJson(join(runDir, '03_figures', 'visual_analysis.json'), null) || {};
      const stage = (va.analysis_provenance || {}).stage || '';
      const mode = va.observation_mode || '';
      if (['metadata_backed_inference', 'metadata_fallback', 'skeleton_pre_vlm'].includes(mode)
        || ['metadata_backed_inference', 'metadata_fallback'].includes(stage)) {
        required.delete('vlm-visual-analyzer');
      }
    } catch (e) { /* unreadable VA handled elsewhere */ }
  }

  // Execution-policy contract: an agent whose conditional stage was skipped
  // with recorded evidence (manifest audit + matching pipeline event) is not
  // required — same source of truth the finalizer enforces. Self-contained log
  // read: this function also runs on the early-exit path before `events` exists.
  const policySkips = (() => {
    const manifest = readJson(join(runDir, 'run_manifest.json'), null) || {};
    const skipped = manifest.execution_policy?.audit?.skipped_stages || [];
    let logged = [];
    try {
      logged = fs.readFileSync(join(runDir, '.pipeline_events.jsonl'), 'utf8')
        .split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
    } catch { /* no log → no skip evidence */ }
    return new Set(skipped
      .filter(s => s.stage && s.reason && logged.some(e =>
        e.event === s.event && e.skipped_stage === s.stage && e.reason === s.reason))
      .map(s => s.stage));
  })();
  if (policySkips.has('vlm_analysis')) required.delete('vlm-visual-analyzer');

  return Array.from(required);
}

function buildMissingLogReport(requiredAgents, critical = true) {
  return {
    log_path: logPath,
    validation: 'FAIL',
    summary: {
      required_agents: requiredAgents,
      missing_log: true,
      malformed_lines: 0,
      repair_spawn_count: 0
    },
    issues: [
      {
        severity: critical ? 'critical' : 'warning',
        code: 'PIPELINE_LOG_MISSING',
        message: '.pipeline_events.jsonl is missing, so step-by-step execution cannot be proven.'
      }
    ]
  };
}

if (!fs.existsSync(logPath)) {
  console.log(JSON.stringify(buildMissingLogReport(requiredAgentsForObservedArtifacts()), null, 2));
  process.exit(1);
}

const raw = fs.readFileSync(logPath, 'utf8');
const lines = raw.split('\n').filter((line) => line.trim().length > 0);
const events = [];
const issues = [];
const manifest = readJson(join(runDir, 'run_manifest.json'), {});

for (let index = 0; index < lines.length; index += 1) {
  const line = lines[index];
  try {
    const parsed = JSON.parse(line);
    parsed.__line = index + 1;
    events.push(parsed);
  } catch (error) {
    issues.push({
      severity: 'critical',
      code: 'PIPELINE_LOG_INVALID_JSON',
      line: index + 1,
      message: `Invalid JSONL line: ${error.message}`
    });
  }
}

const requiredAgents = requiredAgentsForObservedArtifacts();
const agentState = new Map();

for (const agent of knownAgents) {
  agentState.set(agent, {
    starts: [],
    completes: []
  });
}

let repairSpawnCount = 0;
let repairCapReachedCount = 0;
let runInitializedSeen = false;
let artifactFinalizeSeen = false;
let artifactCheckSeen = false;
let runCompletedSeen = false;

for (const event of events) {
  if (event.event === 'run_initialized') {
    runInitializedSeen = true;
  }
  if (event.event === 'repair_spawn') {
    repairSpawnCount += 1;
  }
  if (event.event === 'repair_cap_reached') {
    repairCapReachedCount += 1;
  }
  if (event.event === 'artifact_finalize_complete') {
    artifactFinalizeSeen = true;
  }
  if (event.event === 'artifact_check_complete') {
    artifactCheckSeen = true;
  }
  if (event.event === 'run_completed') {
    runCompletedSeen = true;
  }
  if ((event.event === 'agent_start' || event.event === 'agent_complete') && knownAgents.includes(event.agent)) {
    const bucket = agentState.get(event.agent);
    if (event.event === 'agent_start') {
      bucket.starts.push(event);
    } else {
      bucket.completes.push(event);
    }
  }
}

function isPreReportAuditEvent(event) {
  return event?.agent === 'report-reviewer' && event?.step === 'audit' &&
    (event?.audit_mode === 'pre_report' || event?.PRE_REPORT_AUDIT === true);
}

function requiredPreviousStepsForAgent(agent, startEvent) {
  if (agent === 'data-processor') {
    return ['inspect'];
  }
  if (agent === 'report-reviewer' && isPreReportAuditEvent(startEvent)) {
    return ['diagnostician'];
  }
  const stepName = agentToStep[agent];
  if (!stepName) return [];
  return orderedSteps
    .slice(0, orderedSteps.indexOf(stepName))
    .filter((step) => Object.values(agentToStep).includes(step));
}

if (!runInitializedSeen) {
  issues.push({
    severity: 'critical',
    code: 'RUN_INITIALIZED_MISSING',
    message: 'run_initialized event missing; run bootstrap is not proven.'
  });
}

const visualAnalysis = readJson(join(runDir, '03_figures', 'visual_analysis.json'), null);

// OMP sub-agent runs: the main agent may complete a dispatched agent's work
// without the sub-agent logging its own agent_complete event. A step_complete
// event for that agent's step (emitted by the orchestrator on its behalf)
// proves the work finished — treat it as an equivalent completion signal.
function completesEquivalent(bucket, agent) {
  if (bucket.completes.length > 0) return true;
  const stepName = agentToStep[agent];
  if (!stepName) return false;
  return events.some(e => e.event === 'step_complete' && e.step === stepName);
}

// The orchestrator may emit step_start on an agent's behalf (deterministic
// remediation for sub-agents that skip their own start event).
function startsEquivalent(bucket, agent) {
  if (bucket.starts.length > 0) return true;
  const stepName = agentToStep[agent];
  if (!stepName) return false;
  return events.some(e => e.event === 'step_start' && e.step === stepName);
}

// Fast-reuse ontology path: `ontology_store.mjs reuse` copies a store asset
// and writes 01_ontology/ontology_reuse.json — no context-builder agent is
// dispatched, so that agent's event requirements do not apply. The marker is
// written deterministically by the script (never by an LLM), so its absence
// still means a real logging gap (run 9257ab5a lost a false critical here).
const reuseMarker = readJson(join(runDir, '01_ontology', 'ontology_reuse.json'), null);
const fastReusedOntology = Boolean(reuseMarker && reuseMarker.reused_from);

for (const agent of requiredAgents) {
  if (agent === 'context-builder' && fastReusedOntology) continue;
  const bucket = agentState.get(agent);
  if (bucket.starts.length === 0 && !startsEquivalent(bucket, agent)) {
    issues.push({
      severity: 'critical',
      code: 'AGENT_START_MISSING',
      agent,
      message: `Required agent "${agent}" has output artifacts but no agent_start event.`
    });
  }
  if (bucket.completes.length === 0 && !completesEquivalent(bucket, agent)) {
    issues.push({
      severity: 'critical',
      code: 'AGENT_COMPLETE_MISSING',
      agent,
      message: `Required agent "${agent}" has output artifacts but no agent_complete event.`
    });
  }
  if (bucket.starts.length > 0 && bucket.completes.length > 0) {
    const firstStartLine = bucket.starts[0].__line;
    const lastCompleteLine = bucket.completes[bucket.completes.length - 1].__line;
    if (firstStartLine > lastCompleteLine) {
      issues.push({
        severity: 'critical',
        code: 'AGENT_EVENT_ORDER_INVALID',
        agent,
        message: `Agent "${agent}" completes before its start event in the log.`
      });
    }
    const firstStart = bucket.starts[0];
    const lastComplete = bucket.completes[bucket.completes.length - 1];
    const filesWritten = Array.isArray(lastComplete.files_written) ? lastComplete.files_written : [];
    const missingOutputs = filesWritten.filter((filePath) => !exists(filePath));
    if (missingOutputs.length > 0) {
      issues.push({
        severity: 'critical',
        code: 'AGENT_DECLARED_OUTPUT_MISSING',
        agent,
        message: `Agent "${agent}" declared missing output files.`,
        missing_outputs: missingOutputs
      });
    }
    const stepName = agentToStep[agent];
    if (stepName) {
      const previousAgentSteps = requiredPreviousStepsForAgent(agent, firstStart);
      const missingPrereqs = previousAgentSteps.filter((step) => {
        const prereqAgent = Object.keys(agentToStep).find((key) => agentToStep[key] === step);
        if (!prereqAgent) return false;
        if (agentState.get(prereqAgent)?.completes?.length > 0) return false;
        // Fast-path / main-agent remediation: a step_complete for the prereq
        // step (e.g. context_builder via deterministic fast-reuse, where the
        // context-builder agent is never dispatched) proves the stage done —
        // same equivalence as completesEquivalent below.
        return !events.some((e) => e.event === 'step_complete' && e.step === step);
      });
      if (missingPrereqs.length > 0) {
        issues.push({
          severity: 'critical',
          code: 'AGENT_STARTED_BEFORE_PREREQUISITE',
          agent,
          message: `Agent "${agent}" started before prerequisite steps were completed.`,
          missing_prerequisites: missingPrereqs
        });
      }
      if (agent === 'vlm-visual-analyzer') {
        const dpStartLine = agentState.get('data-processor')?.starts?.[0]?.__line || null;
        const vlmStartLine = bucket.starts[0]?.__line || null;
        if (dpStartLine && vlmStartLine && vlmStartLine < dpStartLine) {
          issues.push({
            severity: 'critical',
            code: 'VLM_STARTED_BEFORE_DATA_PROCESSOR',
            agent,
            message: 'vlm-visual-analyzer started before data-processor had started.'
          });
        }
      }
    }
  }
}

if (exists('03_figures/visual_analysis.json')) {
  if (!visualAnalysis || typeof visualAnalysis !== 'object') {
    issues.push({
      severity: 'critical',
      code: 'VISUAL_ANALYSIS_UNREADABLE',
      message: 'visual_analysis.json exists but is unreadable or not valid JSON.'
    });
  } else {
    const provenanceEarly = visualAnalysis.analysis_provenance || {};
    // VLM deliberately not dispatched → skeleton_pre_vlm authored by
    // visual_analysis.py (script path, not the vlm agent). Same non-VLM
    // contract as metadata modes: no vlm agent events can be expected.
    const nonVlmAuthored = String(provenanceEarly.source_agent || '') === 'visual_analysis.py';
    const nonVlmMode = ['metadata_backed_inference', 'metadata_fallback'].includes(visualAnalysis.observation_mode)
      || ['metadata_backed_inference', 'metadata_fallback'].includes(provenanceEarly.stage);
    if (visualAnalysis.observation_mode === 'skeleton_pre_vlm' && !nonVlmMode && !nonVlmAuthored) {
      issues.push({
        severity: 'critical',
        code: 'VLM_SKELETON_NOT_OVERWRITTEN',
        message: 'visual_analysis.json is still in skeleton_pre_vlm mode; vlm-visual-analyzer did not complete final enrichment.'
      });
    }

    const provenance = visualAnalysis.analysis_provenance || {};
    // metadata_backed_inference / metadata_fallback are the explicit NON-VLM
    // modes; skeleton_pre_vlm authored by visual_analysis.py is the same
    // non-VLM contract (script output). They must still identify their author;
    // the full VLM chain requirements do not apply.
    const nonVlmAuthoredScript = nonVlmAuthored || String(provenance.source_agent || '') === 'visual_analysis.py';
    const metadataBacked = ['metadata_backed_inference', 'metadata_fallback'].includes(visualAnalysis.observation_mode)
      || ['metadata_backed_inference', 'metadata_fallback'].includes(provenance.stage)
      || nonVlmAuthored;
    const failureReason = String(visualAnalysis.vlm_failure_reason || provenance.vlm_failure_reason || '').trim();
    // Dispatched-but-failed fallback is a distinct, legitimate signature:
    // vlm_dispatched:true + vlm_failure_reason, authored by vlm-visual-analyzer.
    const dispatchedFallback = metadataBacked && visualAnalysis.vlm_dispatched === true && failureReason.length > 0;
    if (metadataBacked) {
      if (events.some(e => e.event === 'run_initialized' && e.review_policy === REVIEW_POLICY)) {
        const issue = visualProvenanceIssue(visualAnalysis);
        if (issue) issues.push({ severity: 'critical', code: 'VLM_METADATA_CONFLICT', message: issue });
      }
      if (visualAnalysis.vlm_dispatched === true && failureReason.length === 0) {
        issues.push({
          severity: 'critical',
          code: 'VLM_FALLBACK_REASON_MISSING',
          message: 'vlm_dispatched=true in a metadata fallback requires vlm_failure_reason.'
        });
      } else if (dispatchedFallback) {
        if (provenance.source_agent !== 'vlm-visual-analyzer') {
          issues.push({
            severity: 'critical',
            code: 'VLM_SOURCE_AGENT_MISSING',
            message: 'a dispatched VLM fallback must identify vlm-visual-analyzer as the source agent.'
          });
        }
      } else if (!nonVlmAuthoredScript && !String(provenance.source_agent || '').startsWith('data-processor')) {
        issues.push({
          severity: 'critical',
          code: 'METADATA_BACKED_SOURCE_MISSING',
          message: 'metadata_backed visual_analysis.json must identify data-processor as the source agent (or vlm_dispatched:true + vlm_failure_reason for a dispatched-but-failed VLM).'
        });
      }
      // skip VLM-specific gates in this explicit mode
    } else {
      if (provenance.source_agent !== 'vlm-visual-analyzer') {
        issues.push({
          severity: 'critical',
          code: 'VLM_SOURCE_AGENT_MISSING',
          message: 'visual_analysis.json does not identify vlm-visual-analyzer as the source agent.'
        });
      }
    if (provenance.stage !== 'final_vlm_output') {
      issues.push({
        severity: 'critical',
        code: 'VLM_STAGE_INVALID',
        message: 'visual_analysis.json analysis_provenance.stage must be final_vlm_output.'
      });
    }
    if (provenance.skeleton_overwritten !== true) {
      issues.push({
        severity: 'critical',
        code: 'VLM_SKELETON_OVERWRITE_NOT_PROVEN',
        message: 'visual_analysis.json does not prove that the pre-VLM skeleton was overwritten.'
      });
    }
    if (!nonEmptyArray(provenance.context_files_read)) {
      issues.push({
        severity: 'critical',
        code: 'VLM_CONTEXT_LOAD_NOT_PROVEN',
        message: 'visual_analysis.json is missing analysis_provenance.context_files_read.'
      });
    }
    if (!nonEmptyArray(provenance.figure_inputs_attempted)) {
      issues.push({
        severity: 'critical',
        code: 'VLM_IMAGE_INPUT_NOT_PROVEN',
        message: 'visual_analysis.json is missing analysis_provenance.figure_inputs_attempted, so no figure-reading attempt is proven.'
      });
    }
    }
    if (visualAnalysis.observation_mode === 'direct_image_reading' && !nonEmptyArray(provenance.figure_inputs_read_successfully)) {
      issues.push({
        severity: 'critical',
        code: 'VLM_DIRECT_READ_NOT_PROVEN',
        message: 'observation_mode is direct_image_reading but no successfully read figures were recorded.'
      });
    }

    const allObservations = (visualAnalysis.visual_observations || []).flatMap((item) => item?.observations || []);
    const groundedObservations = allObservations.filter((item) => {
      const meanings = item?.ontology_context?.parameter_physical_meanings;
      const stage = item?.ontology_context?.process_stage;
      return (meanings && Object.keys(meanings).length > 0) || stage;
    });
    if (groundedObservations.length < 2) {
      issues.push({
        severity: (['metadata_backed_inference','metadata_fallback','skeleton_pre_vlm'].includes(visualAnalysis.observation_mode) ? 'warning' : 'critical'),
        code: 'VLM_ONTOLOGY_GROUNDING_WEAK',
        message: 'Fewer than two visual observations contain ontology grounding context.'
      });
    }
  }
}

if (repairSpawnCount > 5) {
  issues.push({
    severity: 'critical',
    code: 'REPAIR_CAP_EXCEEDED',
    message: `repair_spawn count is ${repairSpawnCount}, exceeding the global cap of 5.`
  });
}

if (repairCapReachedCount > 0 && repairSpawnCount < 5) {
  issues.push({
    severity: 'warning',
    code: 'REPAIR_CAP_LOG_INCONSISTENT',
    message: 'repair_cap_reached was logged before five repair spawns were recorded.'
  });
}

if ((exists('report.md') || exists('run_summary.json')) && !artifactFinalizeSeen) {
  issues.push({
    severity: 'warning',
    code: 'FINALIZE_EVENT_MISSING',
    message: 'Final artifacts exist but artifact_finalize_complete was not logged.'
  });
}

if (exists('run_summary.json') && !artifactCheckSeen) {
  issues.push({
    severity: 'warning',
    code: 'ARTIFACT_CHECK_EVENT_MISSING',
    message: 'run_summary.json exists but artifact_check_complete was not logged.'
  });
}

if (exists('run_summary.json') && !runCompletedSeen) {
  issues.push({
    severity: 'warning',
    code: 'RUN_COMPLETED_EVENT_MISSING',
    message: 'run_summary.json exists but run_completed was not logged.'
  });
}

if (manifest?.pipeline?.diag_iters_total != null && manifest.pipeline.diag_iters_total !== repairSpawnCount) {
  issues.push({
    severity: 'warning',
    code: 'MANIFEST_REPAIR_COUNT_MISMATCH',
    message: 'run_manifest.json diag_iters_total does not match repair_spawn count in log.',
    detail: {
      manifest_diag_iters_total: manifest.pipeline.diag_iters_total,
      repair_spawn_count: repairSpawnCount
    }
  });
}

if (Array.isArray(manifest?.steps)) {
  for (const step of manifest.steps) {
    if (step.owner === 'main-agent') continue;
    const mappedAgent = Object.keys(agentToStep).find((agent) => agentToStep[agent] === step.step);
    if (!mappedAgent) continue;
    if (mappedAgent === 'context-builder' && fastReusedOntology) continue;
    const bucket = agentState.get(mappedAgent);
    if (step.status === 'completed' && (!bucket || bucket.completes.length === 0)) {
      issues.push({
        severity: 'warning',
        code: 'MANIFEST_LOG_COMPLETION_MISMATCH',
        step: step.step,
        message: `run_manifest marks ${step.step} completed but log lacks agent_complete.`
      });
    }
  }
}

for (let index = 1; index < events.length; index += 1) {
  const previous = events[index - 1];
  const current = events[index];
  if (previous.timestamp && current.timestamp && previous.timestamp > current.timestamp) {
    issues.push({
      severity: 'warning',
      code: 'TIMESTAMP_NON_MONOTONIC',
      line: current.__line,
      message: 'Timestamps are not monotonic; investigate whether events were appended out of order.'
    });
    break;
  }
}

const validation = issues.some((issue) => issue.severity === 'critical') ? 'FAIL' : 'PASS';

const report = {
  log_path: logPath,
  validation,
  summary: {
    required_agents: requiredAgents,
    total_lines: lines.length,
    parsed_events: events.length,
    malformed_lines: lines.length - events.length,
    repair_spawn_count: repairSpawnCount,
    repair_cap_reached_count: repairCapReachedCount
  },
  agent_counts: Object.fromEntries(
    knownAgents.map((agent) => {
      const bucket = agentState.get(agent);
      return [agent, { starts: bucket.starts.length, completes: bucket.completes.length }];
    })
  ),
  issues
};

console.log(JSON.stringify(report, null, 2));
process.exit(validation === 'PASS' ? 0 : 1);
