#!/usr/bin/env node
// pipeline-finalize.mjs — Unified pipeline finalization and validation.
// Merges: evidence-closure-check.mjs + artifact-check.mjs + finalize-run-artifacts.mjs
//
// Usage:
//   node pipeline-finalize.mjs <run_dir> [skill_path]
//   Returns exit 0 if all checks pass, 1 otherwise.
//   Writes pipeline_finalize_report.json to <run_dir>.

import fs from 'fs';
import crypto from 'crypto';
import { join } from 'path';
import { execFileSync } from 'child_process';
import {
  preAuditPolicyValid,
  requiredArtifactsForMode,
  validateSkippedStageEvidence,
  visualEvidenceSatisfied,
} from './execution_policy.mjs';

const args = process.argv.slice(2);
const runDir = args[0];
const skillPath = args[1] || '.';

if (!runDir) {
  console.error('Usage: node pipeline-finalize.mjs <run_dir> [skill_path]');
  process.exit(1);
}

// ── helpers ──────────────────────────────────────────────────────
function exists(p) { return fs.existsSync(join(runDir, p)); }
function readJson(relPath, fallback = null) {
  try { return JSON.parse(fs.readFileSync(join(runDir, relPath), 'utf8')); }
  catch (_) { return fallback; }
}
function readJsonIfExists(relPath) { return readJson(relPath, null); }
function nonEmptyArray(v) { return Array.isArray(v) && v.length > 0; }
function nonEmptyObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0; }
function statSizeKb(relPath) {
  try { return (fs.statSync(join(runDir, relPath)).size / 1024).toFixed(1); }
  catch (_) { return '0.0'; }
}

// Shared-script resolution (same convention as artifact-check.mjs)
const SHARED_SCRIPTS_DIR = join(skillPath, '..', '..', 'shared', 'scripts');
const parentSkillsDir = join(skillPath, '..');
const SCRIPT_TO_SKILL = {
  'judge-gate-check.mjs': 'industrial-judge',
  'diagnostic-quality-check.mjs': 'industrial-diagnostician',
  'pipeline-log-check.mjs': 'industrial-analysis-auto',
};
const SHARED_SCRIPTS = ['validate.mjs', 'append-pipeline-event.mjs', 'uv_env_setup.mjs', 'convert.mjs'];
function resolveScript(scriptName) {
  if (SHARED_SCRIPTS.includes(scriptName)) return join(SHARED_SCRIPTS_DIR, scriptName);
  const owner = SCRIPT_TO_SKILL[scriptName];
  if (owner) return join(parentSkillsDir, owner, 'scripts', scriptName);
  return join(skillPath, 'scripts', scriptName);
}

// Quick check helper
function check(label, filePath, critical = true) {
  const fullPath = join(runDir, filePath);
  if (!fs.existsSync(fullPath)) {
    return { label, path: filePath, status: critical ? 'MISSING (critical)' : 'MISSING', critical };
  }
  const kb = statSizeKb(filePath);
  return { label, path: filePath, status: `OK (${kb} KB)`, critical };
}

// run a script, return stdout
function runScript(scriptName, extraArgs = []) {
  return execFileSync('node', [resolveScript(scriptName), runDir, ...extraArgs], {
    stdio: ['ignore', 'pipe', 'pipe']
  }).toString();
}

// append pipeline event (fire-and-forget)
function logEvent(event, status, data = {}) {
  try {
    execFileSync('node', [
      resolveScript('append-pipeline-event.mjs'), runDir,
      '--event', event, '--agent', 'main-agent', '--step', 'present',
      ...(status ? ['--status', status] : []),
      '--data', JSON.stringify(data),
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch (_) {
    return false;
  }
}

// ── results accumulators ─────────────────────────────────────────
let figureCount = 0;
const figuresDir = join(runDir, '03_figures');
if (fs.existsSync(figuresDir)) {
  try { figureCount = fs.readdirSync(figuresDir).filter(f => f.endsWith('.png')).length; }
  catch (_) {}
}

const steps = {
  inventory: null,
  schema: null,
  closure: null,
  judge: null,
  events: null,
};

// ================================================================
// STEP 1: Artifact Inventory (~45 core checks)
// ================================================================

// Shared skip-evidence resolution: a conditional stage counts as skipped only
// when the manifest audit record is backed by a matching pipeline event.
function resolveSkipEvidence() {
  const executionPolicy = readJsonIfExists('run_manifest.json')?.execution_policy || {};
  const skippedStages = executionPolicy.audit?.skipped_stages || [];
  let events = [];
  try {
    events = fs.readFileSync(join(runDir, '.pipeline_events.jsonl'), 'utf8')
      .split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  } catch (_) {}
  const missing = validateSkippedStageEvidence(skippedStages, events);
  const isSkipped = (name) => skippedStages.some(s =>
    s.stage === name && !missing.includes(name) && s.reason && s.event);
  return { skippedStages, missing, isSkipped };
}

function runInventory() {
  const runConfig = readJsonIfExists('00_input/run_config.json') || {};
  const executionPolicy = readJsonIfExists('run_manifest.json')?.execution_policy || {};
  const runMode = executionPolicy.run_mode || runConfig.run_mode || 'full';
  const { missing: missingSkipEvidence, isSkipped: stageSkipped } = resolveSkipEvidence();
  const preAuditExists = exists('05_review/optimizer_preflight.md');
  const preAuditSkipped = stageSkipped('pre_report_audit');
  const policyProblem = !preAuditPolicyValid({ runMode, preAuditExists, preAuditSkipped });
  const invChecks = [
    // ── Core runtime ──
    check('Run Manifest', 'run_manifest.json'),
    check('Run Config', '00_input/run_config.json'),
    missingSkipEvidence.length === 0 && !policyProblem
      ? { label: 'Execution Policy Evidence', path: '.pipeline_events.jsonl', status: `OK (${runMode}; pre-audit ${preAuditSkipped ? 'skipped with evidence' : 'completed'})`, critical: true }
      : { label: 'Execution Policy Evidence', path: '.pipeline_events.jsonl', status: `INVALID (missing skip evidence: ${missingSkipEvidence.join(', ') || 'none'}; pre_audit=${preAuditExists}; pre_audit_skip=${preAuditSkipped}; mode=${runMode})`, critical: true },

    // ── Stage 1: Input ──
    check('Input Manifest', '00_input/input_manifest.json', false),
    check('User Context', '00_input/user_context.json', false),

    // ── Stage 0.5b: E-1H hetero marker (conditional — deliberately NOT in
    // required_runtime_artifacts, which would break re-audits of existing
    // runs). A run on the E-1 path must carry the always-marker
    // 07_hetero/hetero_manifest.json unless hetero was explicitly switched
    // off; otherwise "stage skipped" could masquerade as "stage ran and
    // found nothing". When the marker exists, the anchor the HX columns were
    // joined onto must not have drifted since build.py recorded its sha256.
    (() => {
      const anchorExists = exists('00_input/preprocessed_data.csv');
      const heteroOff = runConfig?.hetero?.enabled === 'off';
      if (!anchorExists || heteroOff) {
        return {
          label: 'E-1H Hetero Marker', path: '07_hetero/hetero_manifest.json', critical: false,
          status: `NOT_APPLICABLE (${!anchorExists ? 'no E-1 preprocessed table' : 'hetero.enabled=off'})`,
        };
      }
      if (!exists('07_hetero/hetero_manifest.json')) {
        return {
          label: 'E-1H Hetero Marker', path: '07_hetero/hetero_manifest.json', critical: true,
          status: 'MISSING (critical): E-1H marker 缺失——阶段可能被跳过',
        };
      }
      const heteroManifest = readJsonIfExists('07_hetero/hetero_manifest.json');
      const recorded = heteroManifest && heteroManifest.h7_guard && heteroManifest.h7_guard.anchor_sha256;
      if (recorded) {
        let current = null;
        try {
          current = 'sha256:' + crypto.createHash('sha256')
            .update(fs.readFileSync(join(runDir, '00_input', 'preprocessed_data.csv'))).digest('hex');
        } catch (_) { /* unreadable anchor: absence is reported by the checks above */ }
        if (current && recorded !== current) {
          return {
            label: 'E-1H Anchor Immutability', path: '00_input/preprocessed_data.csv', critical: true,
            status: 'INVALID (anchor sha256 drifted after E-1H recorded h7_guard.anchor_sha256 — joined HX columns no longer provably map to this anchor)',
          };
        }
      }
      return { label: 'E-1H Hetero Marker', path: '07_hetero/hetero_manifest.json', status: 'OK', critical: true };
    })(),

    // ── Stage 2: Ontology ──
    check('Ontology', '01_ontology/ontology.json'),
    check('Schema', '01_ontology/schema.json'),
    check('Clarification Needed', '00_input/clarification_needed.json', false),

    // ── Stage 2 RAG extras (grouped: 4 optional files → 1 check) ──
    (() => {
      const ragFiles = ['00_input/extracted_knowledge.json', '01_ontology/rag_deep_understanding.json'];
      const missing = ragFiles.filter(f => !exists(f));
      if (missing.length === 0) return { label: 'RAG Knowledge Artifacts', path: ragFiles.join(', '), status: 'OK', critical: false };
      if (missing.length === ragFiles.length) return { label: 'RAG Knowledge Artifacts', path: ragFiles.join(', '), status: 'MISSING', critical: false };
      return { label: 'RAG Knowledge Artifacts', path: missing.join(', '), status: 'PARTIAL', critical: false };
    })(),

    // ── Stage 3: Data Processing ──
    check('Data JSON', '02_processed/data.json', false),
    check('Analysis Plan', '02_processed/analysis_plan.md', false),
    check('Scenario Classification', '02_processed/scenario_classification.json'),
    check('Feature Summary', '02_processed/feature_summary.json'),
    check('Validate Report', '02_processed/validate_report.json'),
    check('Anomaly Report', '02_processed/anomaly_report.json'),
    check('Analysis Parameter Selection', '02_processed/analysis_parameter_selection.json'),
    check('Data Analysis Conclusion', '02_processed/data_analysis_conclusion.json'),

    // ── Stage 3 optional processing files (grouped) ──
    (() => {
      const dpOpt = [
        '02_processed/cleaned_data.csv', '02_processed/cleaned_data.json',
        '02_processed/data_quality_report.json', '02_processed/physics_check.json',
        '02_processed/causal_evidence_map.json', '02_processed/time_lag_analysis.json',
        '02_processed/production_regime_filter.json'
      ];
      const present = dpOpt.filter(f => exists(f));
      const missing = dpOpt.filter(f => !exists(f));
      return {
        label: 'Data Processing Optional Artifacts',
        path: `${present.length}/${dpOpt.length} present`,
        status: present.length >= 3 ? `OK (${present.length} files, missing: ${missing.map(m => m.split('/').pop()).join(',')})` : `WEAK (${present.length}/${dpOpt.length})`,
        critical: false
      };
    })(),

    // ── Stage 3.5: Figures & VLM ──
    check('Plot Manifest', '03_figures/plot_manifest.json'),
    (() => {
      const result = check('Visual Analysis', '03_figures/visual_analysis.json', false);
      if (visualEvidenceSatisfied({
        runMode,
        visualExists: result.status === 'OK',
        captionsExist: exists('03_figures/image_captions.json'),
        vlmSkipped: stageSkipped('vlm_analysis'),
      })) {
        return result.status === 'OK'
          ? { ...result, critical: true }
          : { label: 'Visual Analysis', path: '03_figures/visual_analysis.json', status: 'NOT_APPLICABLE (fast mode; L4 image-caption fallback present)', critical: false };
      }
      return { ...result, critical: true };
    })(),
    check('Image Captions', '03_figures/image_captions.json'),

    // ── Temporal figure (conditional) ──
    (() => {
      const inputManifest = readJsonIfExists('00_input/input_manifest.json');
      const visual = readJsonIfExists('03_figures/visual_analysis.json');
      const plotManifest = readJsonIfExists('03_figures/plot_manifest.json');
      const hasTimeCol = Boolean(inputManifest && (inputManifest.time_column || inputManifest.data_profile?.time_column));
      const temporalPlot = Array.isArray(plotManifest?.plots)
        ? plotManifest.plots.find(p => {
          const h = [p.file, p.filename, p.path, p.title, p.plot_type, p.description].filter(Boolean).join(' ').toLowerCase();
          return /temporal|time|timeline|aligned|overlay|process_health|时序|时间|对齐|叠加|工艺健康/.test(h);
        }) : null;
      const tpath = temporalPlot ? (temporalPlot.file || temporalPlot.filename || temporalPlot.path || '') : '';
      const normalized = tpath.startsWith('03_figures/') ? tpath : (tpath ? `03_figures/${tpath}` : '03_figures/<temporal-plot>');

      if (hasTimeCol) {
        if (tpath && exists(normalized)) return { label: 'Temporal / Process-Health Figure', path: normalized, status: 'VALID', critical: true };
        return { label: 'Temporal / Process-Health Figure', path: normalized, status: 'MISSING (time column exists but no temporal figure)', critical: true };
      }
      const na = visual && visual.time_alignment_applicable === false;
      const reason = visual && (visual.not_applicable_reason || visual.cross_parameter_temporal_alignment?.not_applicable_reason);
      if (na && reason) return { label: 'Temporal / Process-Health Figure', path: normalized, status: `NOT_APPLICABLE (${String(reason).slice(0, 160)})`, critical: false };
      return { label: 'Temporal / Process-Health Figure', path: normalized, status: 'MISSING (expected NA proof or figure)', critical: true };
    })(),

    // ── Stage 4: Diagnosis ──
    check('Diagnosis', '04_diagnostics/diagnosis.json'),
    check('Evidence', '04_diagnostics/evidence.json'),
    check('Confidence', '04_diagnostics/confidence.json'),
    check('Reasoning Chain', '04_diagnostics/reasoning_chain.json'),

    // ── Stage 5: Judge & Audit ──
    check('Judge Feedback', '05_review/judge_feedback.json'),
    check('Pre-Audit Report', '05_review/optimizer_preflight.md', runMode === 'full'),

    // ── Stage 6-7: Report & Optimizer ──
    check('Report', 'report.md', false),
    check('Run Summary', 'run_summary.json'),
    (() => {
      const optimizer = check('Optimizer', 'optimizer.md', true);
      if (optimizer.status !== 'OK') return optimizer;
      const content = fs.readFileSync(join(runDir, 'optimizer.md'), 'utf8');
      return /ENDORSED/.test(content)
        ? { ...optimizer, status: 'OK (ENDORSED)' }
        : { ...optimizer, status: 'INVALID (ENDORSED missing)' };
    })(),
    check('Evidence Closure Report', 'evidence_closure_report.json', false),

    // ── Stage 5c: Improvement advisory (conditional, non-blocking) ──
    (() => {
      const stepPath = 'advisory/step_status.json';
      if (exists('00_input/advisory_opt_out')) {
        return { label: 'Improvement Advisory', path: stepPath, status: 'NOT_APPLICABLE (user opt-out)', critical: false };
      }
      const step = readJsonIfExists(stepPath);
      if (!step) {
        return { label: 'Improvement Advisory', path: stepPath, status: 'MISSING (step not recorded)', critical: false };
      }
      return { label: 'Improvement Advisory', path: stepPath, status: `OK (${step.status || 'unknown'})`, critical: false };
    })(),

    // ── Stage 5d: Prior-case recall (conditional, non-blocking) ──
    (() => {
      const stepPath = 'case_recall/step_status.json';
      if (exists('00_input/case_recall_opt_out')) {
        return { label: 'Prior-Case Recall', path: stepPath, status: 'NOT_APPLICABLE (user opt-out)', critical: false };
      }
      const step = readJsonIfExists(stepPath);
      if (!step) {
        return { label: 'Prior-Case Recall', path: stepPath, status: 'MISSING (step not recorded)', critical: false };
      }
      return { label: 'Prior-Case Recall', path: stepPath, status: `OK (${step.status || 'unknown'})`, critical: false };
    })(),

    // ── Stage 8: HTML Visualization ──
    exists('00_input/html_opt_out')
      ? { label: 'Diagnostic HTML Report', path: 'diagnostic-report.html', status: 'NOT_APPLICABLE (user opt-out)', critical: false }
      : check('Diagnostic HTML Report', 'diagnostic-report.html'),
    exists('00_input/html_opt_out')
      ? { label: 'HTML Review', path: '05_review/html_review.json', status: 'NOT_APPLICABLE (user opt-out)', critical: false }
      : check('HTML Review', '05_review/html_review.json'),
  ];

  const missing = invChecks.filter(c => c.status.startsWith('MISSING'));
  const invalid = invChecks.filter(c => c.status.startsWith('INVALID') || c.status === 'SCHEMA MISSING');
  const critMissing = missing.filter(c => c.critical);
  const critInvalid = invalid.filter(c => c.critical);

  return {
    ok: invChecks.filter(c => !c.status.startsWith('MISSING') && !c.status.startsWith('INVALID') && c.status !== 'SCHEMA MISSING').length,
    total: invChecks.length,
    missing_critical: critMissing.length,
    invalid_critical: critInvalid.length,
    missing_optional: missing.filter(c => !c.critical).length,
    invalid_optional: invalid.filter(c => !c.critical).length,
    figures_generated: figureCount,
    critical_gaps: critMissing.concat(critInvalid).map(c => ({ file: c.path, stage: c.label, status: c.status })),
    details: invChecks,
  };
}

steps.inventory = runInventory();

// ================================================================
// STEP 2: Batch Schema Validation
// ================================================================

function runSchemaValidation() {
  // fast 模式 + VLM 明确跳过 + L4 caption 兜底在场 → visual_analysis.json 按
  // NOT_APPLICABLE 处理（与 inventory 的执行策略一致），不再作 critical schema 项。
  const visualSkipped = (readJsonIfExists('run_manifest.json')?.execution_policy?.audit?.skipped_stages || [])
    .some(s => s.stage === 'vlm_analysis' && s.reason);
  const schemaList = [
    { label: 'Run Config', schema: 'schemas/run_config_schema.json', file: '00_input/run_config.json', critical: true },
    { label: 'Ontology', schema: 'schemas/ontology_schema.json', file: '01_ontology/ontology.json', critical: true },
    { label: 'Scenario Classification', schema: 'schemas/scenario_classification_schema.json', file: '02_processed/scenario_classification.json', critical: true },
    { label: 'Anomaly Report', schema: 'schemas/anomaly_report_schema.json', file: '02_processed/anomaly_report.json', critical: true },
    { label: 'Analysis Parameter Selection', schema: 'schemas/analysis_parameter_selection_schema.json', file: '02_processed/analysis_parameter_selection.json', critical: true },
    { label: 'Data Analysis Conclusion', schema: 'schemas/data_analysis_conclusion_schema.json', file: '02_processed/data_analysis_conclusion.json', critical: true },
    ...(visualSkipped
      ? [{ label: 'Visual Analysis (VLM)', schema: 'schemas/visual_analysis_schema.json', file: '03_figures/visual_analysis.json', critical: false, skipped: true }]
      : [{ label: 'Visual Analysis (VLM)', schema: 'schemas/visual_analysis_schema.json', file: '03_figures/visual_analysis.json', critical: true }]),
    { label: 'Image Captions', schema: 'schemas/image_captions_schema.json', file: '03_figures/image_captions.json', critical: false },
    { label: 'Causal Evidence Map', schema: 'schemas/causal_evidence_map_schema.json', file: '02_processed/causal_evidence_map.json', critical: false },
    { label: 'Diagnosis', schema: 'schemas/diagnosis_schema.json', file: '04_diagnostics/diagnosis.json', critical: true },
    { label: 'Evidence', schema: 'schemas/evidence_schema.json', file: '04_diagnostics/evidence.json', critical: true },
    { label: 'Confidence', schema: 'schemas/confidence_schema.json', file: '04_diagnostics/confidence.json', critical: true },
    { label: 'Reasoning Chain', schema: 'schemas/reasoning_chain_schema.json', file: '04_diagnostics/reasoning_chain.json', critical: true },
    { label: 'Judge Feedback', schema: 'schemas/judge_feedback_schema.json', file: '05_review/judge_feedback.json', critical: true },
    { label: 'Run Summary', schema: 'schemas/run_summary_schema.json', file: 'run_summary.json', critical: true },
  ];

  const results = schemaList.map(({ label, schema, file, critical }) => {
    const schemaFull = join(skillPath, schema);
    const fileFull = join(runDir, file);
    if (!fs.existsSync(fileFull)) {
      return { label: `${label} Schema`, path: file, status: critical ? 'MISSING (critical)' : 'MISSING', critical };
    }
    if (!fs.existsSync(schemaFull)) {
      return { label: `${label} Schema`, path: schema, status: 'SCHEMA MISSING', critical };
    }
    try {
      execFileSync('node', [join(SHARED_SCRIPTS_DIR, 'validate.mjs'), schemaFull, fileFull], { stdio: ['ignore', 'pipe', 'pipe'] });
      return { label: `${label} Schema`, path: file, status: 'VALID', critical };
    } catch (err) {
      const msg = (err.stderr || err.stdout || '').toString().trim();
      return { label: `${label} Schema`, path: file, status: `INVALID${msg ? `: ${msg.slice(0, 250)}` : ''}`, critical };
    }
  });

  const critFail = results.filter(r => r.critical && (r.status.startsWith('INVALID') || r.status.startsWith('MISSING')));
  return {
    ok: results.filter(r => r.status === 'VALID').length,
    total: results.length,
    failed_critical: critFail.length,
    details: results,
  };
}

steps.schema = runSchemaValidation();

// ================================================================
// STEP 3: Evidence Closure Check (4 core rules)
// ================================================================

function runClosureCheck() {
  const anomaly = readJsonIfExists('02_processed/anomaly_report.json') || {};
  const dataConclusion = readJsonIfExists('02_processed/data_analysis_conclusion.json') || {};
  const diagnosis = readJsonIfExists('04_diagnostics/diagnosis.json') || {};
  const evidence = readJsonIfExists('04_diagnostics/evidence.json') || {};
  const judge = readJsonIfExists('05_review/judge_feedback.json') || {};
  const visual = readJsonIfExists('03_figures/visual_analysis.json') || {};
  const runSummary = readJsonIfExists('run_summary.json') || {};
  const reportText = exists('report.md') ? fs.readFileSync(join(runDir, 'report.md'), 'utf8') : '';

  const issues = [];

  function addIssue(severity, code, message, detail) {
    issues.push({ severity, code, message, detail });
  }

  const dataViewMode =
    dataConclusion.adaptive_decision_audit?.data_view_mode ||
    anomaly.summary?.data_view_mode ||
    anomaly.dual_drive_analysis?.data_view_mode ||
    'unknown';
  const dualDriveApplicable = dataViewMode === 'process_plus_inspection' ||
    diagnosis.integrated_dual_drive_analysis?.has_quality_or_inspection_targets === true;

  // Rule 1: Process fluctuation entry → diagnosis closure. The schema-validated
  // anomaly report carries the process drive under dual_drive_analysis.process_drive
  // (legacy key process_parameter_fluctuation still accepted).
  const processFluctuationPresent =
    nonEmptyObject(anomaly.process_parameter_fluctuation) ||
    nonEmptyObject(anomaly.dual_drive_analysis?.process_drive);
  const diagnosisProcessPresent =
    (diagnosis.process_fluctuation_analysis?.analysis_performed === true &&
      nonEmptyArray(diagnosis.process_fluctuation_analysis?.key_process_findings)) ||
    (diagnosis.integrated_dual_drive_analysis?.analysis_performed === true &&
      nonEmptyArray(diagnosis.integrated_dual_drive_analysis?.process_to_quality_links));

  if (!processFluctuationPresent) {
    addIssue('critical', 'PROCESS_FLUCTUATION_INPUT_MISSING',
      'anomaly_report.json missing process_parameter_fluctuation — cannot prove process-only analysis entry.');
  }
  if (!diagnosisProcessPresent) {
    addIssue('critical', 'PROCESS_FLUCTUATION_DIAG_MISSING',
      'diagnosis.json missing valid process_fluctuation_analysis — process diagnosis not closed.');
  }

  // Rule 2: Dual-drive entry → diagnosis closure
  const dualDriveLinksPresent = nonEmptyArray(anomaly.dual_drive_analysis?.cross_domain_links);
  const diagnosisDualDrivePresent =
    diagnosis.integrated_dual_drive_analysis?.analysis_performed === true &&
    nonEmptyArray(diagnosis.integrated_dual_drive_analysis?.process_to_quality_links);

  if (dualDriveApplicable && !dualDriveLinksPresent) {
    addIssue('critical', 'DUAL_DRIVE_INPUT_MISSING',
      'anomaly_report.json missing dual_drive_analysis.cross_domain_links — cannot prove dual-drive entry.');
  }
  if (dualDriveApplicable && !diagnosisDualDrivePresent) {
    addIssue('critical', 'DUAL_DRIVE_DIAG_MISSING',
      'diagnosis.json missing integrated_dual_drive_analysis or its key links are empty.');
  }
  if (!dualDriveApplicable) {
    const naMarked =
      diagnosis.integrated_dual_drive_analysis?.has_quality_or_inspection_targets === false ||
      dataConclusion.analysis_coverage_matrix?.process_inspection_dual_drive?.status === 'not_applicable';
    if (!naMarked) {
      addIssue('critical', 'DUAL_DRIVE_NA_PROOF_MISSING',
        'Dual-drive not applicable but diagnosis/data_conclusion fail to record why.');
    }
  }

  // Rule 3: Ontology/physics bridge closure
  const ontologyBridgePresent =
    nonEmptyArray(dataConclusion.ontology_industry_interpretation) &&
    (nonEmptyArray(diagnosis.process_fluctuation_analysis?.ontology_physics_reasoning) ||
      (Array.isArray(diagnosis.hypotheses?.surviving) &&
        diagnosis.hypotheses.surviving.some(item => nonEmptyArray(item?.physical_logic_chain))));

  if (!ontologyBridgePresent) {
    addIssue('critical', 'ONTOLOGY_PHYSICS_BRIDGE_MISSING',
      'Ontology/industry knowledge bridge to diagnosis physical chain insufficient.');
  }

  // Rule 4: Validation & visual carry-forward
  const validationCarryForward =
    exists('02_processed/validate_report.json') &&
    (nonEmptyArray(evidence.evidence_inventory?.validation_evidence) ||
      nonEmptyArray(judge.validation_findings_cited) ||
      nonEmptyArray(judge.blocking_issues) ||
      nonEmptyArray(judge.warnings));

  if (!validationCarryForward) {
    addIssue('critical', 'VALIDATION_CARRY_FORWARD_MISSING',
      'validate_report constraints not cited in evidence.json or judge_feedback.json.');
  }

  const visualCarryForward =
    exists('03_figures/visual_analysis.json') &&
    nonEmptyArray(visual.visual_observations) &&
    nonEmptyArray(evidence.evidence_inventory?.visual_evidence) &&
    nonEmptyArray(diagnosis.hypotheses?.surviving?.flatMap(item => item.visual_evidence?.vlm_observations || []));

  if (!visualCarryForward) {
    addIssue('warning', 'VISUAL_EVIDENCE_CARRY_FORWARD_WEAK',
      'visual_analysis observations not fully closed to evidence.json or surviving hypotheses.');
  }

  // Evidence source integrity
  const supportedSources = [
    ...((diagnosis.hypotheses?.surviving || []).flatMap(item => item.supporting_evidence || [])),
    ...(evidence.evidence_inventory?.numerical_evidence || []),
    ...(evidence.evidence_inventory?.visual_evidence || []),
    ...(evidence.evidence_inventory?.physical_evidence || []),
  ];
  // Normalize evidence sources: entries may combine multiple refs ("a + b"),
  // carry #field selectors, or inline annotations "(note)". The diagnostician
  // reuse contract appends " [reused]" to cited sources and fast-mode captions
  // append "（fast 模式 caption 转写，VLM 跳过）"-style suffixes — strip any
  // trailing bracketed annotation before path resolution.
  const normalizedSources = supportedSources
    .map(item => String(item.source || ''))
    .flatMap(s => s.split(/\s*\+\s*/))
    .map(s => s.split('#')[0])
    // dotted field access "file.json.some_field" (legacy evidence format)
    .map(s => s.replace(/(\.(?:json|md|csv|py|png))\.[A-Za-z_][A-Za-z0-9_]*$/, '$1'))
    .map(s => s.replace(/\s*\([^)]*\)\s*$/, '').trim())
    .map(s => s.replace(/\s*\[[^\]]*\]\s*$/, '').trim())
    .map(s => s.replace(/\s*（[^）]*）\s*$/, '').trim())
    // "file.json field descriptor" → keep the leading path-with-extension only
    // (run dirs are named like 02_processed/, 04_diagnostics/ — not single "0X/")
    .map(s => {
      const m = s.match(/^([\w.\-\\/@ ]+?\.(?:json|md|csv|py|png))(?![\w.])/);
      if (m) return m[1];
      // Extension-less provenance pointers ("04_diagnostics 新算…") resolve to
      // their run-directory prefix.
      const dirMatch = s.match(/^(0[0-9]_[\w-]+)/);
      return dirMatch ? dirMatch[1] : s;
    })
    .filter(s => /^(0[1-5]_)|^0[0-9]_/.test(s) || /^(0[1-5]\/)/.test(s) || /^0[0-9]\//.test(s));
  const invalidSources = [...new Set(normalizedSources.filter(s => !exists(s)))];

  if (invalidSources.length > 0) {
    addIssue('critical', 'EVIDENCE_SOURCE_BROKEN',
      'Evidence source files missing — chain untraceable.',
      { invalid_sources: [...new Set(invalidSources)] });
  }

  // Report sections closure
  // Current reporter contract: 9-section pyramid. Closure requires an evidence
  // appendix and a recommendations section (old 14-section wording relaxed).
  const reportSectionsPresent =
    (reportText.includes('证据附录') || reportText.includes('证据') && reportText.includes('附录')) &&
    (reportText.includes('建议与后续') || reportText.includes('建议'));

  if (!reportSectionsPresent) {
    addIssue('warning', 'REPORT_CLOSURE_SECTION_WEAK',
      'report.md missing process-only diagnosis, dual-drive, or data expert conclusion sections.');
  }

  // Run summary consistency — primary_finding / conclusion type / confidence
  // are the customer-facing conclusion statement; drift here is a critical
  // defect (run 202609300452274 shipped a mismatch as a warning). Reporter
  // protocol requires verbatim copy from diagnosis.json.
  if (runSummary.primary_finding && diagnosis.primary_finding && runSummary.primary_finding !== diagnosis.primary_finding) {
    addIssue('critical', 'RUN_SUMMARY_MISMATCH',
      'run_summary.json primary_finding differs from diagnosis.json — final deliverable drift. Reporter must copy primary_finding verbatim from diagnosis.json.',
      { run_summary_head: String(runSummary.primary_finding).slice(0, 120), diagnosis_head: String(diagnosis.primary_finding).slice(0, 120) });
  }
  const runType = runSummary.diagnosis_type || runSummary.conclusion_type;
  const diagType = diagnosis.conclusion_type || diagnosis.diagnosis_type;
  if (runType && diagType && runType !== diagType) {
    addIssue('critical', 'RUN_SUMMARY_TYPE_MISMATCH',
      `run_summary.json conclusion type "${runType}" differs from diagnosis.json "${diagType}".`);
  }
  const runConf = runSummary.confidence ?? runSummary.confidence_score;
  const diagConf = diagnosis.confidence ?? diagnosis.confidence_score;
  if (typeof runConf === 'number' && typeof diagConf === 'number' && Math.abs(runConf - diagConf) > 0.5) {
    addIssue('critical', 'RUN_SUMMARY_CONFIDENCE_MISMATCH',
      `run_summary.json confidence ${runConf} differs from diagnosis.json ${diagConf}.`);
  }

  const criticalIssues = issues.filter(i => i.severity === 'critical');
  const warnings = issues.filter(i => i.severity === 'warning');

  // Write evidence_closure_report.json (replaces --write flag)
  const report = {
    run_dir: runDir,
    checked_at: new Date().toISOString(),
    status: criticalIssues.length === 0 ? 'PASS' : 'FAIL',
    summary: {
      critical_issues: criticalIssues.length,
      warnings: warnings.length,
      process_fluctuation_entry_present: processFluctuationPresent,
      process_fluctuation_diagnosed: diagnosisProcessPresent,
      data_view_mode: dataViewMode,
      dual_drive_applicable: dualDriveApplicable,
      dual_drive_entry_present: dualDriveLinksPresent,
      dual_drive_diagnosed: dualDriveApplicable ? diagnosisDualDrivePresent : false,
      ontology_bridge_present: ontologyBridgePresent,
      validation_carried_forward: validationCarryForward,
      visual_evidence_carried_forward: visualCarryForward,
      report_sections_present: !!reportSectionsPresent,
    },
    issues,
  };
  try { fs.writeFileSync(join(runDir, 'evidence_closure_report.json'), JSON.stringify(report, null, 2) + '\n'); } catch (_) {}

  return {
    status: report.status,
    summary: report.summary,
    critical_issues: criticalIssues.length,
    warnings: warnings.length,
    details: issues,
  };
}

steps.closure = runClosureCheck();

// ================================================================
// STEP 4: Judge Gate Cross-Audit
// ================================================================

function runJudgeCrossAudit() {
  const judge = readJsonIfExists('05_review/judge_feedback.json');
  const results = { checks: [], passed: true };

  // Judge gate basic existence + quality
  if (!judge) {
    results.checks.push({ label: 'Judge Feedback Exists', status: 'MISSING', critical: true });
    results.passed = false;
    return results;
  }
  results.checks.push({ label: 'Judge Feedback Exists', status: 'OK', critical: true });

  // Verdict must be "pass"
  if (judge.verdict !== 'pass') {
    results.checks.push({ label: 'Judge Verdict', status: `FAIL (verdict=${judge.verdict}, need "pass")`, critical: true });
    results.passed = false;
  } else {
    results.checks.push({ label: 'Judge Verdict', status: 'PASS', critical: true });
  }

  // Score sanity (judge_feedback schema field is overall_score)
  const judgeScore = typeof judge.score === 'number' ? judge.score : judge.overall_score;
  if (typeof judgeScore !== 'number' || judgeScore < 0 || judgeScore > 100) {
    results.checks.push({ label: 'Judge Score', status: `INVALID (score=${judgeScore})`, critical: true });
    results.passed = false;
  } else if (judgeScore < 90) {
    results.checks.push({ label: 'Judge Score', status: `WARN (score=${judgeScore} < 90)`, critical: false });
  } else {
    results.checks.push({ label: 'Judge Score', status: `OK (${judgeScore})`, critical: true });
  }

  // Blocking issues should be empty
  if (nonEmptyArray(judge.blocking_issues)) {
    results.checks.push({ label: 'Judge Blocking Issues', status: `BLOCKING (${judge.blocking_issues.length} issues)`, critical: true, detail: judge.blocking_issues.slice(0, 5) });
    results.passed = false;
  } else {
    results.checks.push({ label: 'Judge Blocking Issues', status: 'CLEAR', critical: true });
  }

  // Dimension coverage: the judge schema records 10 scored dimensions either as
  // `criteria_scores` (name->score) or `dimension_scores` (object) or `checks` (array).
  const dimCount = Array.isArray(judge.checks) ? judge.checks.length
    : (typeof judge.criteria_scores === 'object' && judge.criteria_scores !== null) ? Object.keys(judge.criteria_scores).length
    : (typeof judge.dimension_scores === 'object' && judge.dimension_scores !== null) ? Object.keys(judge.dimension_scores).length : 0;
  if (dimCount < 5) {
    results.checks.push({ label: 'Judge Checks Coverage', status: `INSUFFICIENT (${dimCount} items, need ≥5)`, critical: true });
    results.passed = false;
  } else {
    results.checks.push({ label: 'Judge Checks Coverage', status: `OK (${dimCount} dimensions)`, critical: true });
  }

  // Cross-check: judge validation_findings_cited vs evidence
  const evidence = readJsonIfExists('04_diagnostics/evidence.json') || {};
  const judgeValidation = nonEmptyArray(judge.validation_findings_cited);
  const evidenceValidation = nonEmptyArray(evidence.evidence_inventory?.validation_evidence);
  if (judgeValidation && !evidenceValidation) {
    results.checks.push({ label: 'Judge-Evidence Validation Cross-Check', status: 'WARN (judge cites validation but evidence.json lacks validation_evidence)', critical: false });
  }

  // Cross-check: judge warnings vs diagnosis repairs
  const diagnosis = readJsonIfExists('04_diagnostics/diagnosis.json') || {};
  if (nonEmptyArray(judge.warnings) && !diagnosis.repair_history) {
    results.checks.push({ label: 'Judge Warnings vs Diagnosis Repairs', status: 'WARN (judge has warnings but diagnosis lacks repair_history)', critical: false });
  }

  return results;
}

steps.judge = runJudgeCrossAudit();

// ================================================================
// STEP 5: Pipeline Event Archive + Pipeline-Log-Check
// ================================================================

let finalOverallPass = false;

function runEventArchive() {
  const results = { checks: [], passed: true };

  // Execution policy is a runtime contract: conditional stages may be skipped
  // only with an explicit mode and a recorded reason in run_manifest.json.
  const manifest = readJsonIfExists('run_manifest.json');
  const policy = manifest?.execution_policy;
  const config = readJsonIfExists('00_input/run_config.json');
  if (!policy || !['fast', 'full'].includes(policy.run_mode) || policy.run_mode !== config?.run_mode) {
    results.checks.push({ label: 'Execution Policy', status: 'INVALID (missing or mismatched run_mode)', critical: true });
    results.passed = false;
  } else {
    const skipped = policy.audit?.skipped_stages || [];
    const missingReasons = skipped.filter(s => !s.stage || !s.reason || !s.event);
    if (missingReasons.length > 0) {
      results.checks.push({ label: 'Execution Policy', status: `INVALID (skipped stages lack evidence: ${missingReasons.length})`, critical: true });
      results.passed = false;
    } else {
      results.checks.push({ label: 'Execution Policy', status: `VALID (${policy.run_mode}; ${skipped.length} documented skips)`, critical: true });
    }
  }

  // 5a: Run pipeline-log-check
  let logDetail = null;
  try {
    const stdout = runScript('pipeline-log-check.mjs');
    logDetail = JSON.parse(stdout);
    results.checks.push({ label: 'Pipeline Log Check', status: 'VALID', detail: logDetail });
  } catch (err) {
    const stdout = (err.stdout || '').toString().trim();
    try { logDetail = JSON.parse(stdout); } catch (_) {}
    results.checks.push({ label: 'Pipeline Log Check', status: `INVALID${(err.stderr || '').toString().trim() ? `: ${err.stderr.toString().trim().slice(0, 200)}` : ''}`, critical: true, detail: logDetail });
    results.passed = false;
  }

  // 5b: Validate delivery contract (run_manifest.json present step)
    if (manifest) {
      const presentStep = Array.isArray(manifest.steps) ? manifest.steps.find(s => s.step === 'present') : null;
      // The finalizer itself completes the present step (run_completed fires at
      // the end of this very run) — only an explicit failure here is disqualifying.
      if (presentStep && presentStep.status === 'failed') {
        results.checks.push({ label: 'Delivery Contract (present step)', path: 'run_manifest.json', status: 'INVALID (present step failed)', critical: true });
        results.passed = false;
      } else {
        results.checks.push({ label: 'Delivery Contract (present step)', path: 'run_manifest.json', status: 'VALID', critical: true });
      }

    // Required runtime artifacts are conditional on explicit user opt-out and
    // on the recorded VLM skip (fast mode + caption fallback).
    let required = requiredArtifactsForMode(
      manifest.delivery_contract?.required_runtime_artifacts || [],
      { htmlOptOut: exists('00_input/html_opt_out') }
    );
    const vlmSkipRecorded = resolveSkipEvidence().isSkipped('vlm_analysis');
    if (vlmSkipRecorded && exists('03_figures/image_captions.json')) {
      required = required.filter(p => p !== '03_figures/visual_analysis.json');
    }
    const missingA = required.filter(p => !exists(p));
    if (missingA.length > 0) {
      results.checks.push({ label: 'Delivery Contract (artifacts)', path: 'run_manifest.json', status: `INVALID (missing: ${missingA.join(', ')})`, critical: true });
      results.passed = false;
    } else {
      results.checks.push({ label: 'Delivery Contract (artifacts)', path: 'run_manifest.json', status: 'VALID', critical: true });
    }
  }

  // 5c: HTML delivery validation
  (() => {
    const htmlPath = join(runDir, 'diagnostic-report.html');
    const reviewPath = join(runDir, '05_review', 'html_review.json');
    const optOutPath = join(runDir, '00_input', 'html_opt_out');

    if (fs.existsSync(optOutPath)) {
      results.checks.push({ label: 'HTML Delivery', status: 'SKIPPED (user opt-out)', critical: false });
      return;
    }
    const htmlIssues = [];
    if (!fs.existsSync(htmlPath)) {
      htmlIssues.push('diagnostic-report.html missing');
    } else {
      const sz = fs.statSync(htmlPath).size;
      if (sz < 5120) htmlIssues.push(`diagnostic-report.html too small: ${sz} bytes (min 5120)`);
      try {
        const snip = fs.readFileSync(htmlPath, 'utf-8');
        if (!snip.includes('<html')) htmlIssues.push('missing <html> tag');
        if (!snip.toLowerCase().includes('echarts')) htmlIssues.push('missing ECharts reference');
      } catch (e) { htmlIssues.push(`unreadable: ${e.message}`); }
    }
    if (!fs.existsSync(reviewPath)) {
      htmlIssues.push('05_review/html_review.json missing');
    } else {
      try {
        const review = JSON.parse(fs.readFileSync(reviewPath, 'utf-8'));
        // writer field aliases: score == overall_score; findings == checks (per-item review results)
        const overallScore = typeof review.overall_score === 'number' ? review.overall_score : review.score;
        const checkItems = Array.isArray(review.checks) ? review.checks : (Array.isArray(review.findings) ? review.findings : []);
        if (review.verdict !== 'pass') htmlIssues.push(`html_review verdict="${review.verdict}", expected "pass"`);
        if (typeof overallScore !== 'number' || overallScore < 0 || overallScore > 100) htmlIssues.push(`html_review overall_score invalid: ${overallScore}`);
        if (!Array.isArray(checkItems) || checkItems.length < 5) htmlIssues.push(`html_review checks insufficient: ${checkItems.length} items`);
        const blockers = review.blocking_issues || review.blockers;
        if (nonEmptyArray(blockers)) htmlIssues.push(`unresolved blocking issues: ${blockers.slice(0, 3).join('; ')}`);
      } catch (e) { htmlIssues.push(`html_review.json parse failed: ${e.message}`); }
    }
    if (htmlIssues.length > 0) {
      results.checks.push({ label: 'HTML Delivery', status: `INVALID: ${htmlIssues.join('; ').slice(0, 300)}`, critical: true });
      results.passed = false;
    } else {
      results.checks.push({ label: 'HTML Delivery', status: 'VALID', critical: true });
    }
  })();

  // 5d: Optimizer content contract
  (() => {
    const optPath = join(runDir, 'optimizer.md');
    if (!fs.existsSync(optPath)) {
      results.checks.push({ label: 'Optimizer Content', path: 'optimizer.md', status: 'MISSING', critical: false });
      return;
    }
    const content = fs.readFileSync(optPath, 'utf-8').toLowerCase();
    const patterns = [
      { name: 'audit overview', re: [/audit overview/i, /审计总览|独立验算|判定/] },
      { name: 'statistical verification', re: [/statistical verification/i, /统计.*(核验|基础|验证|抽验|复算)/, /独立复算|数字抽验/] },
      { name: 'physics verification', re: [/physics verification/i, /物理.*(核验|真实|验证|真相|链|机制)/] },
      { name: 'verdict', re: [/verdict/i, /判定|终审|ENDORSED|CONDITIONAL|REJECTED/] },
    ];
    const missingSecs = patterns.filter(p => !p.re.some(r => r.test(content))).map(p => p.name);
    const evidenceTerms = ['evidence', 'diagnosis', 'ontology', 'physics', 'visual', '数据', '诊断', '本体', '物理', '证据', '图像'];
    const hasGrounding = evidenceTerms.filter(t => content.includes(t.toLowerCase())).length >= 3;
    if (missingSecs.length > 0 || !hasGrounding) {
      const reasons = [];
      if (missingSecs.length > 0) reasons.push(`missing sections: ${missingSecs.join(', ')}`);
      if (!hasGrounding) reasons.push('insufficient evidence grounding terms');
      results.checks.push({ label: 'Optimizer Content', path: 'optimizer.md', status: `INVALID: ${reasons.join('; ')}`, critical: true });
      results.passed = false;
    } else {
      results.checks.push({ label: 'Optimizer Content', path: 'optimizer.md', status: 'VALID', critical: true });
    }
  })();

  // 5e: Report content contract
  (() => {
    const rp = join(runDir, 'report.md');
    if (!fs.existsSync(rp)) {
      results.checks.push({ label: 'Report Content', path: 'report.md', status: 'MISSING', critical: false });
      return;
    }
    const content = fs.readFileSync(rp, 'utf-8').trim();
    const lines = content ? content.split('\n') : [];
    const nonEmpty = lines.filter(l => l.trim());
    const h2s = nonEmpty.filter(l => /^##\s+/.test(l.trim()));
    const issues = [];
    // Section contract has ONE source of truth: report-section-check.mjs (the
    // same gate CP-7L enforces). Delegate instead of duplicating brittle regexes.
    let missingSections = [];
    try {
      const sectionChecker = join(parentSkillsDir, 'industrial-reporter', 'scripts', 'report-section-check.mjs');
      const out = execFileSync('node', [sectionChecker, runDir], { stdio: ['ignore', 'pipe', 'pipe'] });
      const parsed = JSON.parse(out.toString());
      missingSections = parsed.missing_sections || [];
    } catch (err) {
      const stdout = (err.stdout || '').toString();
      try { missingSections = (JSON.parse(stdout).missing_sections) || ['section-check failed']; }
      catch (_) { missingSections = ['section-check failed to run']; }
    }
    if (!content) issues.push('report.md is empty');
    if (nonEmpty.length < 40) issues.push(`too few non-empty lines: ${nonEmpty.length} < 40`);
    if (h2s.length < 8) issues.push(`too few level-2 sections: ${h2s.length} < 8`);
    if (missingSections.length > 0) issues.push(`missing sections: ${missingSections.join(', ')}`);
    if (issues.length > 0) {
      results.checks.push({ label: 'Report Content', path: 'report.md', status: `INVALID: ${issues.join('; ').slice(0, 300)}`, critical: true });
      results.passed = false;
    } else {
      results.checks.push({ label: 'Report Content', path: 'report.md', status: 'VALID', critical: true });
    }
  })();

  // The final run status is decided after all cross-audits below. Record only
  // this event-loop check here; run_completed/run_failed are emitted afterward.
  const eventWritten = logEvent('artifact_check_complete', null, {
    artifact: 'pipeline_finalize_checks',
    integrity_check: 'CHECKED',
    inventory_ok: steps.inventory.ok,
    schema_ok: steps.schema.ok,
    closure_status: steps.closure.status,
    judge_passed: steps.judge.passed,
  });
  if (!eventWritten) {
    results.checks.push({ label: 'Finalize Event', status: 'FAILED to write artifact_check_complete', critical: true });
    results.passed = false;
  }

  return results;
}

steps.events = runEventArchive();

// ================================================================
// COMPILE FINAL REPORT
// ================================================================

const inventoryPass = steps.inventory.missing_critical === 0 && steps.inventory.invalid_critical === 0;
const schemaPass = steps.schema.failed_critical === 0;
const closurePass = steps.closure.status === 'PASS';
const judgePass = steps.judge.passed;
const eventsPass = steps.events.passed;

const overallPass = inventoryPass && schemaPass && closurePass && judgePass && eventsPass;

const finalReport = {
  run_dir: runDir,
  verified_at: new Date().toISOString(),
  overall: overallPass ? 'PASS' : 'FAIL',
  steps_summary: {
    inventory: { pass: inventoryPass, ok: steps.inventory.ok, total: steps.inventory.total, missing_critical: steps.inventory.missing_critical, invalid_critical: steps.inventory.invalid_critical },
    schema: { pass: schemaPass, ok: steps.schema.ok, total: steps.schema.total, failed_critical: steps.schema.failed_critical },
    closure: { pass: closurePass, status: steps.closure.status, critical_issues: steps.closure.critical_issues, warnings: steps.closure.warnings },
    judge_cross_audit: { pass: judgePass, checks: steps.judge.checks },
    event_archive: { pass: eventsPass, checks: steps.events.checks },
  },
  figures_generated: figureCount,
  inventory_details: steps.inventory.details,
  schema_details: steps.schema.details,
  closure_details: steps.closure.details,
};

// Write final report
try { fs.writeFileSync(join(runDir, 'pipeline_finalize_report.json'), JSON.stringify(finalReport, null, 2) + '\n'); } catch (_) {}
const finalEventWritten = overallPass
  ? logEvent('run_completed', 'PASS', { finalize_report: 'pipeline_finalize_report.json' })
  : logEvent('run_failed', 'FAIL', { finalize_report: 'pipeline_finalize_report.json' });
const finalStatusPass = overallPass && finalEventWritten;
if (!finalStatusPass) {
  finalReport.overall = 'FAIL';
  if (!finalEventWritten) finalReport.final_status_event = 'FAILED_TO_WRITE';
  try { fs.writeFileSync(join(runDir, 'pipeline_finalize_report.json'), JSON.stringify(finalReport, null, 2) + '\n'); } catch (_) {}
}
console.log(JSON.stringify(finalReport, null, 2));
process.exit(finalStatusPass ? 0 : 1);
