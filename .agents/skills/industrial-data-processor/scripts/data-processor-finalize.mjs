#!/usr/bin/env node
// data-processor-finalize.mjs — Two-step post-processing for data-processor agent.
// Step 1: Normalize anomaly_report.json (fill in missing fields)
// Step 2: Synthesize data_analysis_conclusion.json (aggregate the analysis artifacts)
//
// Usage:
//   node data-processor-finalize.mjs <run_dir>

import fs from 'fs';
import { join, basename, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { execFileSync } from 'child_process';
import { runSchemaValidation } from '../../industrial-analysis-auto/scripts/stage-validation.mjs';
import { visualProvenanceIssue } from '../../industrial-analysis-auto/scripts/visual-provenance.mjs';
import { REVIEW_POLICY } from '../../../../.claude/shared/scripts/review-cycle.mjs';
import { normalizeCausalEvidenceMap, normalizeValidationReport } from './validation_report.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
// <repo>/.claude/skills/industrial-data-processor/scripts → repo root (resolved, no dot-dot segments in source)
const REPO_ROOT = resolve(scriptDir, '..', '..', '..', '..');

const args = process.argv.slice(2);
const runDir = args[0];

if (!runDir) {
  console.error('Usage: node data-processor-finalize.mjs <run_dir>');
  process.exit(1);
}

// ============================================================================
// Shared utilities
// ============================================================================

function readJson(pathLike, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(pathLike, 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function writeJson(pathLike, data) {
  fs.writeFileSync(pathLike, `${JSON.stringify(data, null, 2)}\n`);
}

function safeNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
}

function safeInteger(value, fallback = null) {
  const numeric = Number(value);
  if (Number.isInteger(numeric) && numeric >= 0) {
    return numeric;
  }
  return fallback;
}

// ============================================================================
// Step 1: Normalize anomaly_report.json
// ============================================================================

function normalizeSeverity(value, fallbackMetric = null) {
  if (typeof value === 'string') {
    const lowered = value.toLowerCase();
    if (['low', 'medium', 'high', 'critical'].includes(lowered)) {
      return lowered;
    }
  }
  const metric = safeNumber(value) ?? safeNumber(fallbackMetric);
  if (metric == null) return 'medium';
  if (metric >= 4.5) return 'critical';
  if (metric >= 3) return 'high';
  if (metric >= 2) return 'medium';
  return 'low';
}

function normalizeConcurrentParams(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    result[key] = typeof item === 'string' ? item : JSON.stringify(item);
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeInterval(item, index) {
  const startIndex = safeInteger(item?.start_index)
    ?? safeInteger(item?.index)
    ?? safeInteger(item?.row_index)
    ?? safeInteger(item?.start)
    ?? index;
  const endIndex = safeInteger(item?.end_index)
    ?? safeInteger(item?.end)
    ?? startIndex;

  const interval = {
    start_index: startIndex,
    end_index: endIndex,
    severity: normalizeSeverity(item?.severity, item?.z_score ?? item?.max_deviation_sigma)
  };

  const sigma = safeNumber(item?.max_deviation_sigma) ?? safeNumber(item?.z_score);
  if (sigma != null) {
    interval.max_deviation_sigma = sigma;
  }

  const concurrentParams = normalizeConcurrentParams(item?.concurrent_params);
  if (concurrentParams) {
    interval.concurrent_params = concurrentParams;
  }

  return interval;
}

function normalizeThresholdAnalysis(value, fallbackThreshold = 0, fallbackIntervals = []) {
  const threshold = safeNumber(value?.critical_threshold)
    ?? safeNumber(value?.threshold)
    ?? safeNumber(fallbackThreshold)
    ?? 0;

  const percentAboveThreshold = safeNumber(value?.percent_above_threshold)
    ?? safeNumber(value?.percent_above)
    ?? 0;

  const crossingIndex = safeInteger(value?.threshold_crossing_index)
    ?? (fallbackIntervals.length > 0 ? fallbackIntervals[0].start_index : null);

  const normalized = {
    critical_threshold: threshold,
    percent_above_threshold: Math.max(0, Math.min(100, percentAboveThreshold))
  };

  if (crossingIndex != null) {
    normalized.threshold_crossing_index = crossingIndex;
  }

  return normalized;
}

function normalizeAnomalyReport(runDir) {
  const anomalyPath = join(runDir, '02_processed', 'anomaly_report.json');
  if (!fs.existsSync(anomalyPath)) {
    return { ok: false, error: `Missing anomaly report: ${anomalyPath}` };
  }

  const report = readJson(anomalyPath, {});
  const manifest = readJson(join(runDir, '00_input', 'input_manifest.json'), {});
  const featureSummary = readJson(join(runDir, '02_processed', 'feature_summary.json'), {});

  const targetCandidates = []
    .concat(manifest.target_columns || [])
    .concat(report.target_columns || [])
    .concat(featureSummary.target_columns || [])
    .filter((value, index, array) => value && array.indexOf(value) === index);

  const targets = {};

  const existingTargets = report.targets && typeof report.targets === 'object' && !Array.isArray(report.targets)
    ? report.targets
    : {};

  for (const [target, value] of Object.entries(existingTargets)) {
    const normalizedIntervals = Array.isArray(value?.anomaly_intervals)
      ? value.anomaly_intervals.map((item, index) => normalizeInterval(item, index))
      : [];
    targets[target] = {
      anomaly_intervals: normalizedIntervals,
      threshold_analysis: normalizeThresholdAnalysis(
        value?.threshold_analysis,
        report.anomaly_thresholds?.[target]?.p90 ?? report.anomaly_thresholds?.[target]?.mean ?? report.anomaly_thresholds?.[target]?.max ?? 0,
        normalizedIntervals
      )
    };
  }

  if (Array.isArray(report.anomaly_intervals) && targetCandidates.length > 0) {
    const normalizedIntervals = report.anomaly_intervals.map((item, index) => normalizeInterval(item, index));
    const primaryTarget = targetCandidates[0];
    const existingTarget = targets[primaryTarget];
    targets[primaryTarget] = {
      anomaly_intervals: existingTarget?.anomaly_intervals?.length ? existingTarget.anomaly_intervals : normalizedIntervals,
      threshold_analysis: normalizeThresholdAnalysis(
        existingTarget?.threshold_analysis,
        report.anomaly_thresholds?.[primaryTarget]?.p90
          ?? report.anomaly_thresholds?.[primaryTarget]?.mean
          ?? report.anomaly_thresholds?.[primaryTarget]?.max
          ?? 0,
        existingTarget?.anomaly_intervals?.length ? existingTarget.anomaly_intervals : normalizedIntervals
      )
    };
  }

  if (Array.isArray(report.anomaly_batches) && targetCandidates.length > 0) {
    const primaryTarget = targetCandidates[0];
    const normalizedIntervals = report.anomaly_batches.map((item, index) => normalizeInterval(item, index));
    if (!targets[primaryTarget] || targets[primaryTarget].anomaly_intervals.length === 0) {
      targets[primaryTarget] = {
        anomaly_intervals: normalizedIntervals,
        threshold_analysis: normalizeThresholdAnalysis(
          undefined,
          report.anomaly_thresholds?.[primaryTarget]?.p90
            ?? report.anomaly_thresholds?.[primaryTarget]?.mean
            ?? report.anomaly_thresholds?.[primaryTarget]?.max
            ?? 0,
          normalizedIntervals
        )
      };
    }
  }

  for (const target of targetCandidates) {
    if (!targets[target]) {
      targets[target] = {
        anomaly_intervals: [],
        threshold_analysis: normalizeThresholdAnalysis(
          undefined,
          report.anomaly_thresholds?.[target]?.p90
            ?? report.anomaly_thresholds?.[target]?.mean
            ?? report.anomaly_thresholds?.[target]?.max
            ?? 0,
          []
        )
      };
    }
  }

  const transitionEvents = Array.isArray(report.transition_events)
    ? report.transition_events.map((item, index) => {
        const normalized = {
          index: safeInteger(item?.index, index),
          type: String(item?.type || 'state_change'),
          column: String(item?.column || item?.feature || item?.name || 'unknown')
        };
        if (item?.from != null) normalized.from = String(item.from);
        if (item?.to != null) normalized.to = String(item.to);
        if (item?.quality_before && typeof item.quality_before === 'object' && !Array.isArray(item.quality_before)) {
          normalized.quality_before = item.quality_before;
        }
        if (item?.quality_after && typeof item.quality_after === 'object' && !Array.isArray(item.quality_after)) {
          normalized.quality_after = item.quality_after;
        }
        const jump = safeNumber(item?.quality_jump_sigma);
        if (jump != null) normalized.quality_jump_sigma = jump;
        return normalized;
      })
    : [];

  const normalized = {
    ...report,
    targets,
    transition_events: transitionEvents,
    summary: {
      ...(report.summary || {}),
      normalized_from_legacy_shape: true
    }
  };

  writeJson(anomalyPath, normalized);
  return {
    ok: true,
    anomaly_path: anomalyPath,
    targets_written: Object.keys(targets),
    transition_count: normalized.transition_events.length
  };
}

// ============================================================================
// Step 2: Synthesize data_analysis_conclusion.json
// ============================================================================

function artifactExists(runDir, relativePath) {
  return fs.existsSync(join(runDir, relativePath));
}

function nonEmptyObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0;
}

function countObjectKeys(value) {
  return nonEmptyObject(value) ? Object.keys(value).length : 0;
}

function coverageItem(status, evidenceArtifacts, summary, gaps = []) {
  return {
    status,
    evidence_artifacts: evidenceArtifacts.filter(Boolean),
    summary,
    gaps
  };
}

function plotArtifactPath(plotFile) {
  if (!plotFile) return null;
  return plotFile.startsWith('03_figures/') ? plotFile : `03_figures/${plotFile}`;
}

function collectOntologySignals(value, bucket = []) {
  if (!value || typeof value !== 'object') return bucket;
  if (Array.isArray(value)) {
    for (const item of value) collectOntologySignals(item, bucket);
    return bucket;
  }

  const candidateName = value.name || value.id || value.column || value.column_name || value.signal || value.parameter;
  const hasSemanticContent = value.role || value.ontology_role || value.physical_meaning || value.process_stage || value.stage || value.governing_law || value.unit;
  if (candidateName && hasSemanticContent) {
    bucket.push(value);
  }

  for (const key of ['parameters', 'signals', 'process_parameters', 'quality_targets', 'measurements']) {
    if (value[key]) collectOntologySignals(value[key], bucket);
  }
  return bucket;
}

function normalizeName(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
}

// Normalize any confidence representation (numeric belief, verbose string) into
// the schema's string enum ["high","medium","low"] — the ontology emits numeric
// belief scores, but data_analysis_conclusion_schema.json requires the enum.
// Schema-shape coercion helpers (analysis_boundary oneOf shape A requires
// tiers:object + pruned_pairs/predictor_cols/exclude_cols:array).
function toArray(value) {
  return Array.isArray(value) ? value : (value == null ? [] : [value]);
}

function toObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function confidenceEnum(value) {
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (['high', 'medium', 'low'].includes(v)) return v;
    const parsed = Number(v.replace('%', ''));
    if (Number.isFinite(parsed) && v !== '') return confidenceEnum(parsed);
    return 'medium';
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const pct = value <= 1 ? value * 100 : value;
    return pct >= 80 ? 'high' : (pct >= 60 ? 'medium' : 'low');
  }
  return 'medium';
}

function synthesizeDataAnalysisConclusion(runDir) {
  const runManifest = readJson(join(runDir, 'run_manifest.json'), {});
  // Preserve agent-authored adaptive-analysis fields across synthesis (Phase 1.2/3.6)
  const agentConclusion = readJson(join(runDir, '02_processed', 'data_analysis_conclusion.json'), null);
  const methodPlan = readJson(join(runDir, '02_processed', 'analysis_method_plan.json'), null);
  const inputManifest = readJson(join(runDir, '00_input', 'input_manifest.json'), {});
  const ontology = readJson(join(runDir, '01_ontology', 'ontology.json'), {});
  const analysisParameterSelection = readJson(join(runDir, '02_processed', 'analysis_parameter_selection.json'), null);
  const featureSummary = readJson(join(runDir, '02_processed', 'feature_summary.json'), {});
  const validateReport = readJson(join(runDir, '02_processed', 'validate_report.json'), {});
  const anomalyReport = readJson(join(runDir, '02_processed', 'anomaly_report.json'), {});
  const dataQualityReport = readJson(join(runDir, '02_processed', 'data_quality_report.json'), {});
  const productGroupAnalysis = readJson(join(runDir, '02_processed', 'product_group_analysis.json'), null);
  const zoneAnalysis = readJson(join(runDir, '02_processed', 'zone_analysis.json'), null);
  const pairedSensorAnalysis = readJson(join(runDir, '02_processed', 'paired_sensor_analysis.json'), null);
  const transitionCandidates = readJson(join(runDir, '02_processed', 'transition_candidates.json'), null);
  const processHealthAnalysis = readJson(join(runDir, '02_processed', 'process_health_analysis.json'), null);
  const plotManifest = readJson(join(runDir, '03_figures', 'plot_manifest.json'), { plots: [] });

  const scriptsDir = join(runDir, '06_scripts');
  const customScripts = fs.existsSync(scriptsDir)
    ? fs.readdirSync(scriptsDir).filter((file) => file.endsWith('.py') || file.endsWith('.mjs') || file.endsWith('.js'))
    : [];

  const plotFiles = Array.isArray(plotManifest.plots)
    ? plotManifest.plots.map((plot) => plot.file || plot.path).filter(Boolean)
    : [];

  const temporalPlotFiles = Array.isArray(plotManifest.plots)
    ? plotManifest.plots
      .filter((plot) => {
        const haystack = [
          plot.file,
          plot.filename,
          plot.title,
          plot.plot_type,
          plot.description
        ].filter(Boolean).join(' ').toLowerCase();
        return /temporal|time|timeline|aligned|时序|时间|对齐/.test(haystack);
      })
      .map((plot) => plotArtifactPath(plot.file || plot.filename || plot.path))
      .filter(Boolean)
    : [];

  const timeColumn = inputManifest.time_column || dataQualityReport.time_column || anomalyReport.dual_drive_analysis?.time_column || null;
  const groupColumn = inputManifest.primary_group_column || dataQualityReport.primary_group_column || anomalyReport.dual_drive_analysis?.group_column || null;
  const processParameterCount = countObjectKeys(anomalyReport.process_parameter_fluctuation);
  const processParameterNames = Object.keys(anomalyReport.process_parameter_fluctuation || {});
  const targetCount = countObjectKeys(anomalyReport.targets);
  const targetNames = Object.keys(anomalyReport.targets || {});
  const integratedLinkCount = Array.isArray(anomalyReport.dual_drive_analysis?.cross_domain_links)
    ? anomalyReport.dual_drive_analysis.cross_domain_links.length
    : 0;
  const perProductAnalysisCount = countObjectKeys(anomalyReport.dual_drive_analysis?.per_product_analysis);

  const dataShapesDetected = [];
  if (timeColumn) dataShapesDetected.push('time_series');
  if (groupColumn) dataShapesDetected.push('product_or_batch_grouping');
  if (processParameterCount > 0) dataShapesDetected.push('process_parameters');
  if (targetCount > 0) dataShapesDetected.push('inspection_or_quality_targets');
  if (productGroupAnalysis || perProductAnalysisCount > 0) dataShapesDetected.push('product_group_analysis');
  if (zoneAnalysis || countObjectKeys(anomalyReport.zone_signals) > 0) dataShapesDetected.push('multi_zone_sensors');
  if (pairedSensorAnalysis || countObjectKeys(anomalyReport.paired_sensor_signals) > 0) dataShapesDetected.push('paired_or_cascaded_sensors');
  if (transitionCandidates || (Array.isArray(anomalyReport.transition_events) && anomalyReport.transition_events.length > 0)) dataShapesDetected.push('transition_or_event_markers');
  if (processHealthAnalysis) dataShapesDetected.push('process_health_custom_analysis');

  const hasTrueDualDriveEvidence = processParameterCount > 0 && targetCount > 0 && integratedLinkCount > 0;
  const dataViewMode = processParameterCount > 0 && targetCount > 0
    ? 'process_plus_inspection'
    : (processParameterCount > 0 ? 'process_only' : (targetCount > 0 ? 'inspection_only' : 'unknown'));

  const modeJustification = {
    process_plus_inspection: `Detected ${processParameterCount} process-parameter fluctuation summaries and ${targetCount} inspection/quality target summaries.`,
    process_only: `Detected ${processParameterCount} process-parameter fluctuation summaries but no reliable inspection/quality target summaries in anomaly_report.json.`,
    inspection_only: `Detected ${targetCount} inspection/quality target summaries but no process-parameter fluctuation summaries.`,
    unknown: 'Could not reliably distinguish process parameters from inspection/quality targets from the available Step 3 artifacts.'
  }[dataViewMode];

  // Selected analyses
  const selectedAnalyses = [];
  const skippedOrNotApplicable = [];

  if (processParameterCount > 0) {
    selectedAnalyses.push({
      analysis: 'pure_process_fluctuation_and_drift',
      reason: 'Process parameters were available, so independent process stability screening is required before causal interpretation.',
      evidence_artifacts: ['02_processed/anomaly_report.json'],
      coverage_status: 'covered'
    });
  } else {
    skippedOrNotApplicable.push({
      analysis: 'pure_process_fluctuation_and_drift',
      status: 'not_applicable',
      reason: 'No process-parameter fluctuation block was available in anomaly_report.json.'
    });
  }

  if (dataViewMode === 'process_plus_inspection') {
    selectedAnalyses.push({
      analysis: 'process_inspection_dual_drive',
      reason: 'Both process and inspection/quality signals were available, so cross-domain linkage must be tested.',
      evidence_artifacts: ['02_processed/anomaly_report.json'],
      coverage_status: hasTrueDualDriveEvidence ? 'covered' : 'partial'
    });
  } else {
    skippedOrNotApplicable.push({
      analysis: 'process_inspection_dual_drive',
      status: 'not_applicable',
      reason: dataViewMode === 'process_only'
        ? 'Process-only data has no true inspection/quality targets; linkage to defects remains an evidence gap.'
        : 'The available artifacts do not contain both process-side and inspection-side evidence.'
    });
  }

  if (groupColumn || productGroupAnalysis || perProductAnalysisCount > 0) {
    selectedAnalyses.push({
      analysis: 'grouping_and_confounding_checks',
      reason: `Detected grouping column ${groupColumn || productGroupAnalysis?.group_column || 'unknown'}, so aggregate relationships must be compared with within-group behavior.`,
      evidence_artifacts: ['02_processed/product_group_analysis.json', '02_processed/anomaly_report.json', '02_processed/validate_report.json'].filter((path) => artifactExists(runDir, path)),
      coverage_status: productGroupAnalysis || perProductAnalysisCount > 0 ? 'covered' : 'partial'
    });
  } else {
    skippedOrNotApplicable.push({
      analysis: 'grouping_and_confounding_checks',
      status: 'not_applicable',
      reason: 'No product/lot/batch-style grouping column was detected in Step 3 artifacts.'
    });
  }

  if (timeColumn || transitionCandidates) {
    selectedAnalyses.push({
      analysis: 'temporal_regime_event_analysis',
      reason: timeColumn
        ? `Detected time column ${timeColumn}; time-aligned overlays, lag/sequence review, and transition analysis are applicable.`
        : 'Transition candidates were detected even without a reliable time column.',
      evidence_artifacts: [...temporalPlotFiles, '02_processed/transition_candidates.json'].filter((path) => artifactExists(runDir, path)),
      coverage_status: temporalPlotFiles.some((path) => artifactExists(runDir, path)) || transitionCandidates ? 'covered' : 'partial'
    });
  } else {
    skippedOrNotApplicable.push({
      analysis: 'temporal_regime_event_analysis',
      status: 'not_applicable',
      reason: 'No reliable time column or transition/event candidate artifact was detected.'
    });
  }

  const scenarioArtifacts = [];
  if (zoneAnalysis) scenarioArtifacts.push('02_processed/zone_analysis.json');
  if (pairedSensorAnalysis) scenarioArtifacts.push('02_processed/paired_sensor_analysis.json');
  if (processHealthAnalysis) scenarioArtifacts.push('02_processed/process_health_analysis.json');
  if (customScripts.length > 0) scenarioArtifacts.push(...customScripts.map((file) => `06_scripts/${file}`));
  if (scenarioArtifacts.length > 0) {
    selectedAnalyses.push({
      analysis: 'scenario_specific_expert_analysis',
      reason: 'Detected data structures or custom scripts requiring analysis beyond the universal baseline.',
      evidence_artifacts: scenarioArtifacts,
      coverage_status: 'covered'
    });
  } else {
    skippedOrNotApplicable.push({
      analysis: 'scenario_specific_expert_analysis',
      status: 'skipped',
      reason: 'No scenario-specific artifact or custom script was present; the run should justify why the baseline was sufficient.'
    });
  }

  const adaptiveDecisionAudit = {
    data_view_mode: dataViewMode,
    mode_justification: modeJustification,
    data_shapes_detected: [...new Set(dataShapesDetected.length ? dataShapesDetected : ['unknown'])],
    selected_analyses: selectedAnalyses,
    skipped_or_not_applicable: skippedOrNotApplicable,
    custom_analysis_required: customScripts.length > 0 || dataViewMode === 'process_only' || Boolean(zoneAnalysis) || Boolean(pairedSensorAnalysis),
    custom_analysis_reason: customScripts.length > 0
      ? 'Custom scripts were present for scenario-specific analysis.'
      : (dataViewMode === 'process_only'
        ? 'Process-only data usually requires process-health interpretation and explicit evidence-gap handling.'
        : 'No custom script artifacts were found; baseline sufficiency must be justified by the Data Processor.'),
    expert_review_summary: `Adaptive review classified the run as ${dataViewMode}, detected ${[...new Set(dataShapesDetected)].join(', ') || 'no special data shapes'}, and selected ${selectedAnalyses.length} analysis families with ${skippedOrNotApplicable.length} skipped/not-applicable decisions.`
  };

  const analysisCoverageMatrix = {
    pure_process_analysis: processParameterCount > 0
      ? coverageItem('covered', ['02_processed/anomaly_report.json'], `Screened ${processParameterCount} process parameters for fluctuation, drift, span, and abrupt behavior.`)
      : coverageItem('missing', [], 'No process-parameter fluctuation evidence was available.', ['Provide process parameter columns or repair anomaly detection.']),
    process_inspection_dual_drive: dataViewMode === 'process_plus_inspection'
      ? coverageItem(
        hasTrueDualDriveEvidence ? 'covered' : 'partial',
        ['02_processed/anomaly_report.json'],
        hasTrueDualDriveEvidence ? `Detected ${integratedLinkCount} process-inspection linkage candidates.` : 'Process and inspection targets exist, but no strong cross-domain link was extracted.',
        hasTrueDualDriveEvidence ? [] : ['Review whether target/process column selection is correct and whether timing/group windows are too sparse.']
      )
      : coverageItem('not_applicable', ['02_processed/anomaly_report.json'], 'No true dual-drive linkage can be claimed because the data does not contain both process and inspection/quality evidence.', ['Add inspection/quality/test data to evaluate process-to-quality linkage.']),
    grouping_confounding: groupColumn || productGroupAnalysis || perProductAnalysisCount > 0
      ? coverageItem(
        productGroupAnalysis || perProductAnalysisCount > 0 ? 'covered' : 'partial',
        ['02_processed/product_group_analysis.json', '02_processed/anomaly_report.json', '02_processed/validate_report.json'].filter((path) => artifactExists(runDir, path)),
        `Grouping/confounding analysis used primary grouping column ${groupColumn || productGroupAnalysis?.group_column || 'unknown'}.`,
        productGroupAnalysis || perProductAnalysisCount > 0 ? [] : ['Product group artifact missing; verify grouped analysis ran.']
      )
      : coverageItem('not_applicable', [], 'No product/lot/batch-style grouping column was detected.', []),
    temporal_regime_event: timeColumn || transitionCandidates
      ? coverageItem(
        temporalPlotFiles.some((path) => artifactExists(runDir, path)) || transitionCandidates ? 'covered' : 'partial',
        [...temporalPlotFiles, '02_processed/transition_candidates.json'].filter((path) => artifactExists(runDir, path)),
        timeColumn ? `Temporal/regime analysis is applicable through time column ${timeColumn}.` : 'Transition/event candidates were available without a reliable time column.',
        temporalPlotFiles.some((path) => artifactExists(runDir, path)) || !timeColumn ? [] : ['A time-aligned or temporal plot is missing from plot_manifest.json.']
      )
      : coverageItem('not_applicable', [], 'No reliable time column or transition/event artifact was detected.', ['Temporal order claims should not be made.']),
    scenario_specific: scenarioArtifacts.length > 0
      ? coverageItem('covered', scenarioArtifacts, 'Scenario-specific artifacts/custom scripts were generated for the detected data structure.')
      : coverageItem('partial', [], 'No scenario-specific artifact was generated; baseline-only sufficiency needs explicit justification.', ['Consider zone, paired-sensor, event, nonlinear, cyclic, or process-health custom analysis if data shape supports it.'])
  };

  const topPairs = []
    .concat(featureSummary.top_correlations || [])
    .concat(featureSummary.strongest_links || [])
    .slice(0, 3);

  const baselineFindings = topPairs.map((item) => ({
    finding: item.summary || item.description || `${item.parameter || item.feature || 'parameter'} shows a notable relationship with ${item.target || 'quality target'}.`,
    source: '02_processed/feature_summary.json',
    evidence_rank: 3
  }));

  if (baselineFindings.length === 0) {
    baselineFindings.push({
      finding: 'Baseline statistical scripts completed, but no high-confidence correlation summary was automatically extracted.',
      source: '02_processed/feature_summary.json',
      evidence_rank: 3
    });
  }

  const discrepancySignals = ontology.discrepancy_signals || ontology.discrepancySignals || [];
  const ontologyInterpretation = discrepancySignals.slice(0, 3).map((signal) => ({
    parameter_or_pattern: signal.parameter || signal.name || signal.column || signal.column_name || signal.signal
      || (signal.id ? `discrepancy_signal:${signal.id}` : 'ontology_discrepancy_signal'),
    ontology_role: signal.ontology_role || signal.role || signal.type || 'ontology-linked process feature',
    industry_knowledge: signal.industry_knowledge || signal.knowledge || 'Industry context indicates this feature can influence quality through a process mechanism.',
    interpretation: signal.interpretation || signal.description || 'The ontology/data mismatch is diagnostically meaningful and should be tested downstream.',
    confidence: confidenceEnum(signal.confidence)
  }));

  const ontologySignals = collectOntologySignals(ontology, []);
  const candidateDataColumns = [...processParameterNames, ...targetNames];
  const matchedOntologyInterpretation = [];
  for (const column of candidateDataColumns.slice(0, 8)) {
    const normalizedColumn = normalizeName(column);
    const match = ontologySignals.find((item) => {
      const names = [item.name, item.id, item.column, item.column_name, item.signal, item.parameter].map(normalizeName);
      return names.some((name) => name && (name === normalizedColumn || name.includes(normalizedColumn) || normalizedColumn.includes(name)));
    });
    if (!match) continue;
    matchedOntologyInterpretation.push({
      parameter_or_pattern: column,
      ontology_role: match.role || match.ontology_role || match.type || 'ontology-linked measured signal',
      industry_knowledge: [
        match.physical_meaning ? `Physical meaning: ${match.physical_meaning}` : null,
        match.process_stage || match.stage ? `Process stage: ${match.process_stage || match.stage}` : null,
        match.governing_law ? `Governing law: ${match.governing_law}` : null,
        match.unit ? `Unit: ${match.unit}` : null
      ].filter(Boolean).join('; ') || 'Ontology provides semantic context for this measured signal.',
      interpretation: processParameterNames.includes(column)
        ? 'This process-side data pattern should be interpreted through its ontology role before being promoted to a root-cause hypothesis.'
        : 'This inspection/quality-side signal defines the outcome side of any dual-drive causal claim.',
      confidence: confidenceEnum(match.confidence)
    });
  }

  for (const item of matchedOntologyInterpretation) {
    if (ontologyInterpretation.length >= 6) break;
    if (!ontologyInterpretation.some((existing) => existing.parameter_or_pattern === item.parameter_or_pattern)) {
      ontologyInterpretation.push(item);
    }
  }

  if (ontologyInterpretation.length === 0) {
    ontologyInterpretation.push({
      parameter_or_pattern: inputManifest.time_column || 'dominant_process_pattern',
      ontology_role: 'process-context anchor',
      industry_knowledge: 'Process interpretation depends on the mapping between measured signals and process stages.',
      interpretation: 'The ontology did not expose explicit discrepancy signals, so downstream diagnosis should rely on validated data evidence and first-principles checks.',
      confidence: 'low'
    });
  }

  const conclusions = [];
  if (dataViewMode === 'process_only') {
    conclusions.push({
      conclusion: 'Process-only data supports process-health screening, but does not support process-to-quality or defect-causality claims without inspection/quality targets.',
      supporting_sources: ['02_processed/anomaly_report.json'],
      evidence_strength: processParameterCount > 0 ? 'moderate' : 'weak',
      diagnostic_relevance: 'Use this to form process-stability hypotheses or NEEDS_DATA conclusions rather than final quality root-cause claims.',
      known_caveats: ['Inspection/quality/test data is required to validate whether process abnormalities caused a quality outcome.']
    });
  }
  if (dataViewMode === 'process_plus_inspection' && anomalyReport.dual_drive_analysis?.summary) {
    conclusions.push({
      conclusion: anomalyReport.dual_drive_analysis.summary,
      supporting_sources: ['02_processed/anomaly_report.json'],
      evidence_strength: hasTrueDualDriveEvidence ? 'moderate' : 'weak',
      diagnostic_relevance: 'Use this as process-plus-inspection linkage evidence in the competing-hypothesis stage.',
      known_caveats: hasTrueDualDriveEvidence ? [] : ['No strong integrated process-inspection links were extracted automatically.']
    });
  }
  if (validateReport.validations?.some(v => Number.isFinite(v.pearson_r) && Number.isFinite(v.p_value))) {
    conclusions.push({
      conclusion: 'Statistical validation completed and should bound confidence for any causal claim.',
      supporting_sources: ['02_processed/validate_report.json'],
      evidence_strength: 'weak',
      diagnostic_relevance: 'Check each tested pair for confounding and robustness before relying on it.',
      known_caveats: ['Pairwise association alone does not establish causation.']
    });
  }
  if (conclusions.length === 0) {
    conclusions.push({
      conclusion: 'Processed data artifacts exist, but the diagnostic handoff should explicitly test whether observed parameter changes survive subgroup and physics checks.',
      supporting_sources: ['02_processed/feature_summary.json'],
      evidence_strength: 'weak',
      diagnostic_relevance: 'Treat this as a starting point rather than a root-cause conclusion.',
      known_caveats: ['No richer structured conclusion was available at synthesis time.']
    });
  }

  const customScriptInventory = customScripts.map((file) => ({
    script: `06_scripts/${file}`,
    purpose: 'Scenario-specific custom analysis or plotting generated during the run.',
    inputs: ['02_processed/cleaned_data.csv', '01_ontology/ontology.json'],
    outputs: plotFiles.filter((plot) => plot.includes(basename(file, '.' + file.split('.').pop()))).slice(0, 3)
  }));

  const cleaningIntegrity = (dataQualityReport && dataQualityReport.cleaning_integrity) || null;
  const dataCleaningProvenance = cleaningIntegrity
    ? {
        data_source: cleaningIntegrity.data_source || 'cleaned',
        data_source_reason: cleaningIntegrity.fallback_reason
          || (cleaningIntegrity.data_source === 'raw_fallback'
            ? 'cleaned_data failed integrity checks beyond in-place repair; fell back to raw DATA_PATH'
            : 'cleaned_data passed Phase 2.2.5 integrity checks (row/type/range fidelity)'),
        integrity_checks: {
          row_count: cleaningIntegrity.row_count_check || {},
          type_integrity: cleaningIntegrity.type_integrity || {},
          range_fidelity: cleaningIntegrity.range_fidelity || {}
        },
        cleaning_operations: cleaningIntegrity.cleaning_operations || [],
        repair_attempts: cleaningIntegrity.repair_attempts || []
      }
    : {
        data_source: 'cleaned',
        data_source_reason: 'cleaning_integrity not recorded (Phase 2.2.5 did not run or pre-dates the gate) — provenance incomplete, data-processor must enrich',
        integrity_checks: {},
        cleaning_operations: [],
        repair_attempts: []
      };

  const handoff = {
    run_id: runManifest.run_id || basename(runDir),
    generated_at: new Date().toISOString(),
    analysis_mode: analysisParameterSelection
      ? (customScripts.length > 0 ? 'ontology_guided_plus_custom' : 'ontology_guided_baseline')
      : (customScripts.length > 0 ? 'baseline_plus_custom' : 'baseline_only_with_justification'),
    baseline_script_results: {
      scripts_run: [
        'convert.mjs',
        'dp_toolkit.py preprocess',
        'stats.mjs / stats_analysis.py',
        'stats_validate.mjs',
        'dp_toolkit.py anomaly',
        'physics_check.py'
      ],
      key_findings: baselineFindings,
      limitations: [
        'Aggregate patterns should not be treated as causal without subgroup and physics confirmation.',
        inputManifest.time_column ? 'Temporal reasoning depends on the detected time column remaining valid after preprocessing.' : 'No reliable time column was detected, so lag claims must remain limited.'
      ]
    },
    expert_custom_analysis: {
      custom_scripts_written: customScripts.length > 0,
      script_inventory: customScriptInventory,
      analysis_questions: [
        'Which process-side abnormalities remain after validation and grouping checks?',
        'Do inspection anomalies align with process-side instability in the same product or time context?'
      ],
      custom_outputs: customScripts.length > 0 ? customScripts.map((file) => `06_scripts/${file}`) : [],
      why_needed: customScripts.length > 0
        ? 'Custom scripts were needed to answer scenario-specific questions beyond the baseline statistical pipeline.'
        : adaptiveDecisionAudit.custom_analysis_reason
    },
    ontology_industry_interpretation: ontologyInterpretation,
    adaptive_decision_audit: adaptiveDecisionAudit,
    analysis_coverage_matrix: analysisCoverageMatrix,
    analysis_boundary: analysisParameterSelection ? {
      // Producer files vary in key naming (analysis_tiers / tiers / analyzed);
      // coerce every required key to its schema type so shape A always matches.
      tiers: toObject(analysisParameterSelection.analysis_tiers || analysisParameterSelection.tiers),
      pruned_pairs: toArray(analysisParameterSelection.pruned || analysisParameterSelection.pruned_pairs),
      predictor_cols: toArray(analysisParameterSelection.predictor_cols),
      exclude_cols: toArray(analysisParameterSelection.exclude_cols),
      derived_features: toArray(analysisParameterSelection.derived_features_to_compute || analysisParameterSelection.derived_features)
    } : {
      // Shape-A fallback: Phase 0.4 was skipped (e.g. single-variable snapshot
      // with no parameter-selection stage). Keep every required key present so
      // the oneOf gate in data_analysis_conclusion_schema.json still matches.
      tiers: {},
      pruned_pairs: [],
      predictor_cols: [],
      exclude_cols: [],
      derived_features: [],
      missing: 'Phase 0.4 analysis_parameter_selection.json not found — analysis ran without ontology-guided filtering'
    },
    time_lag_analysis: artifactExists(runDir, '02_processed/time_lag_analysis.json')
      ? readJson(join(runDir, '02_processed', 'time_lag_analysis.json'), {})
      : {
          applicable: false,
          pairs_analyzed: 0,
          significant_lags_found: 0,
          key_recommendations: [{ pair: 'N/A', recommended_lag_steps: 0, recommended_lag_seconds: 0, action: 'Time-lag analysis not performed — no physical lag justification detected.' }],
          status: 'not_computed',
          reason: 'Time-lag analysis was not performed (no time column or physical lag justification).',
        },
    data_cleaning_provenance: dataCleaningProvenance,
    data_supported_conclusions: conclusions,
    handoff_to_diagnostician: {
      priority_hypothesis_inputs: conclusions.slice(0, 3).map((item, index) => ({
        candidate: `candidate_${index + 1}`,
        why_prioritized: item.conclusion,
        supporting_artifacts: item.supporting_sources
      })),
      evidence_gaps: [
        'Need final competing-hypothesis testing before turning data patterns into root-cause claims.',
        ...(dataViewMode === 'process_only' ? ['Inspection/quality/test data is missing, so process-to-quality linkage is not directly testable.'] : [])
      ],
      recommended_diagnostic_focus: [
        'Cross-check statistical patterns against physics plausibility and ontology roles.',
        'Verify whether product-group differences or event transitions explain the anomaly better than a universal process drift.'
      ]
    }
  };

  // Adaptive-analysis fields authored by the agent must survive synthesis.
  if (agentConclusion) {
    if (Array.isArray(agentConclusion.hypothesis_verdicts)) handoff.hypothesis_verdicts = agentConclusion.hypothesis_verdicts;
    if (agentConclusion.adaptive_decision_audit) handoff.adaptive_decision_audit = agentConclusion.adaptive_decision_audit;
    if (agentConclusion.analysis_method_plan_summary) handoff.analysis_method_plan_summary = agentConclusion.analysis_method_plan_summary;
    // The data-processor authors data_analysis_conclusion.json as its own
    // handoff artifact; its content is domain-specific and far richer than the
    // generic synthesis. Preserve agent-authored analysis verbatim when present
    // — synthesis only fills the fields the agent left empty.
    for (const key of [
      'baseline_script_results',
      'data_supported_conclusions',
      'ontology_industry_interpretation',
      'expert_custom_analysis',
      'data_cleaning_provenance',
      'time_lag_analysis',
      'handoff_to_diagnostician',
      'analysis_boundary'
    ]) {
      if (agentConclusion[key] != null) handoff[key] = agentConclusion[key];
    }
  }
  if (methodPlan) {
    handoff.analysis_method_plan_summary = handoff.analysis_method_plan_summary || {
      hypotheses: (methodPlan.hypotheses || []).map(h => ({ id: h.id, statement: h.statement, methods: h.methods })),
      skipped: methodPlan.skipped || [],
      full_battery_justified: !!methodPlan.full_battery_justified,
    };
  }

  const outputPath = join(runDir, '02_processed', 'data_analysis_conclusion.json');
  writeJson(outputPath, handoff);
  return { ok: true, output: outputPath, custom_scripts_detected: customScripts.length };
}

// ============================================================================
// Stage digest — <=2KB machine summary for downstream stages (speed contract:
// read stage_digest.json FIRST, full artifacts only on demand)
// ============================================================================

function writeStageDigest(runDir) {
  const P = (rel) => join(runDir, rel);
  const anomaly = readJson(P('02_processed/anomaly_report.json'), {}) || {};
  const scenario = readJson(P('02_processed/scenario_classification.json'), {}) || {};
  const validate = readJson(P('02_processed/validate_report.json'), {}) || {};
  const causal = readJson(P('02_processed/causal_evidence_map.json'));
  const conclusion = readJson(P('02_processed/data_analysis_conclusion.json'), {}) || {};
  const alignment = readJson(P('02_processed/time_alignment.json'), {}) || {};
  const chartPlan = readJson(P('03_figures/adaptive_chart_plan.json'), {}) || {};
  const featureSummary = readJson(P('02_processed/feature_summary.json'), {}) || {};

  const anom = Array.isArray(anomaly.anomalies) ? anomaly.anomalies
    : Array.isArray(anomaly.anomalous_columns) ? anomaly.anomalous_columns : [];
  const topAnomalies = anom.slice(0, 6).map((a) => typeof a === 'string'
    ? a
    : { column: a.column || a.name, z_max: a.z_max ?? a.max_z ?? a.score, onset: a.onset_index ?? a.onset });
  const fluct = anomaly.process_parameter_fluctuation || {};
  const fluctTop = Object.entries(fluct)
    .filter(([, v]) => v && typeof v === 'object')
    .map(([col, v]) => ({ column: col, cv: v.cv, abrupt: v.abrupt_behavior }))
    .sort((a, b) => (b.cv || 0) - (a.cv || 0)).slice(0, 5);
  const pearson = validate?.correlation?.correlation_matrices?.pearson || {};
  const corrPairs = [];
  const seen = new Set();
  for (const [a, row] of Object.entries(pearson)) {
    for (const [b, r] of Object.entries(row || {})) {
      if (a >= b || typeof r !== 'number' || Math.abs(r) > 0.995) continue;
      const key = [a, b].sort().join('~');
      if (seen.has(key)) continue;
      seen.add(key);
      corrPairs.push({ pair: key, r: Number(r.toFixed(3)) });
    }
  }
  const segment = readJson(P('02_processed/segment_statistics.json'), {}) || {};
  const digest = {
    stage: 'data-processor',
    schema: 'stage_digest/1.0',
    scenario: scenario.scenario_type || scenario.classification || null,
    data_shape: {
      n_rows: featureSummary?.dataset_profile?.n_rows ?? conclusion?.dataset_profile?.n_rows ?? null,
      n_columns: featureSummary?.dataset_profile?.n_columns ?? null,
      time_col: alignment.time_col || null,
      time_method: alignment.method || null,
      median_interval_s: alignment.median_interval_s ?? null,
      index_implied_only: alignment.method === 'index-implied',
    },
    anomaly_counts: anomaly.summary || { flagged: anom.length },
    top_anomalies: topAnomalies.length ? topAnomalies : fluctTop,
    fluctuation_top_cv: fluctTop,
    top_correlations: corrPairs.sort((a, b) => Math.abs(b.r) - Math.abs(a.r)).slice(0, 5),
    ...(causal?.evidence_limitations ? { causal_evidence_limits: {
      source: '02_processed/causal_evidence_map.json',
      unverified_associations: causal.unverified_associations?.length ?? 0,
      not_evaluated: causal.evidence_limitations.not_evaluated ?? [],
      interpretation: causal.evidence_limitations.interpretation,
      association_caveat: causal.evidence_limitations.association_caveat,
    } } : {}),
    segment_contrast: segment.detected_window
      ? { window: segment.detected_window, key_deltas: Object.fromEntries(
          ['Volume Flow RateRMS', 'Current', 'Pressure', 'Accelerometer1RMS', 'Accelerometer2RMS']
            .filter((c) => segment[c]).map((c) => [c, segment[c].delta_pct])) }
      : null,
    robustness: (typeof validate?.anti_spurious?.overall_validity === 'string')
      ? validate.anti_spurious.overall_validity : null,
    analysis_mode: conclusion.analysis_mode || conclusion.data_view_mode || null,
    key_findings: (conclusion.key_findings || conclusion.findings || []).slice(0, 5),
    charts: {
      adaptive_plan: (chartPlan.decisions || []).map((d) => ({ chart: d.chart_type, target: d.target })),
      n_pngs: (chartPlan.files || []).length,
    },
    read_full: {
      data_analysis_conclusion: '02_processed/data_analysis_conclusion.json',
      validate_report: '02_processed/validate_report.json',
      anomaly_report: '02_processed/anomaly_report.json',
      segment_statistics: '02_processed/segment_statistics.json',
      adaptive_chart_plan: '03_figures/adaptive_chart_plan.json',
    },
  };
  const out = P('02_processed/stage_digest.json');
  fs.writeFileSync(out, JSON.stringify(digest, null, 1) + '\n');
  const kb = fs.statSync(out).size / 1024;
  return { ok: true, output: out, size_kb: Number(kb.toFixed(1)) };
}

// ============================================================================
// Main
// ============================================================================

console.log('[data-processor-finalize] Statistical validation:', normalizeValidationReport(runDir));
console.log('[data-processor-finalize] Causal evidence:', normalizeCausalEvidenceMap(runDir));
console.log('[data-processor-finalize] Step 1: Normalize anomaly report...');
const normalizeResult = normalizeAnomalyReport(runDir);
console.log(JSON.stringify({ step: 'normalize', ...normalizeResult }, null, 2));

console.log('[data-processor-finalize] Step 2: Synthesize data analysis conclusion...');
const synthesizeResult = synthesizeDataAnalysisConclusion(runDir);
console.log(JSON.stringify({ step: 'synthesize', ...synthesizeResult }, null, 2));

console.log('[data-processor-finalize] Step 3: Write stage digest (downstream fast path)...');
const digestResult = writeStageDigest(runDir);
console.log(JSON.stringify({ step: 'stage_digest', ...digestResult }, null, 2));

// ── Step 4: downstream readiness (kills first-round gate failures downstream) ──
// 4a. Project the diagnostic-layer linkage into the gate-read field. The
//     diagnostician quality gate reads dual_drive_analysis.cross_domain_links;
//     the rich linkage analysis lives in dual_drive_diagnostic_layer.linkage
//     (field drift found in run 202609300452274). Deterministic projection with
//     provenance — no new analysis.
function projectDualDrive(runDir) {
  const p = join(runDir, '02_processed', 'anomaly_report.json');
  if (!fs.existsSync(p)) return { ok: false, reason: 'anomaly_report.json missing' };
  const a = JSON.parse(fs.readFileSync(p, 'utf-8'));
  a.dual_drive_analysis = a.dual_drive_analysis || {};
  const primary = a.dual_drive_analysis.cross_domain_links;
  const linkage = a.dual_drive_diagnostic_layer?.linkage;
  if (Array.isArray(primary) && primary.length > 0) return { ok: true, action: 'already_populated' };
  if (!Array.isArray(linkage) || linkage.length === 0) {
    // Drift/lag channel: the threshold channel can be empty while the
    // deterministic time-lag analysis (02_processed/time_lag_analysis.json)
    // already holds the process→quality pairs (raw r + lag CCF). Project those
    // — deterministic artifact only, never LLM text (run 9257ab5a left
    // cross_domain_links:[] and the quality gate fired a false-looking critical).
    const drift = projectDualDriveFromLag(runDir);
    if (drift.length === 0) return { ok: true, action: 'nothing_to_project' };
    a.dual_drive_analysis.cross_domain_links = drift;
    a.dual_drive_analysis._remediation = {
      who: 'data-processor-finalize.mjs (deterministic projection)',
      when: new Date().toISOString(),
      reason: 'threshold channel empty: projected process→quality pairs from time_lag_analysis.json.pair_analyses (raw r + lag CCF). Projection of existing deterministic output only.',
    };
    fs.writeFileSync(p, JSON.stringify(a, null, 2) + '\n');
    return { ok: true, action: 'projected_lag_ccf', n: drift.length };
  }
  a.dual_drive_analysis.cross_domain_links = linkage.map(t => ({
    link: typeof t === 'string' ? t : String(t?.link ?? JSON.stringify(t)),
    projected_from: 'dual_drive_diagnostic_layer.linkage',
  }));
  a.dual_drive_analysis._remediation = {
    who: 'data-processor-finalize.mjs (deterministic projection)',
    when: new Date().toISOString(),
    reason: 'gate field-path drift: quality gate reads dual_drive_analysis.cross_domain_links; processor linkage lives in dual_drive_diagnostic_layer.linkage. Projection of existing output only.',
  };
  fs.writeFileSync(p, JSON.stringify(a, null, 2) + '\n');
  return { ok: true, action: 'projected', n: a.dual_drive_analysis.cross_domain_links.length };
}

// Deterministic drift/lag channel for projectDualDrive: every pair the
// time-lag analysis computed (predictor → target) becomes one link entry.
function projectDualDriveFromLag(runDir) {
  const tlPath = join(runDir, '02_processed', 'time_lag_analysis.json');
  if (!fs.existsSync(tlPath)) return [];
  let tl;
  try { tl = JSON.parse(fs.readFileSync(tlPath, 'utf-8')); } catch { return []; }
  const pairs = Array.isArray(tl?.pair_analyses) ? tl.pair_analyses : [];
  const links = [];
  for (const pair of pairs) {
    const predictor = String(pair?.predictor ?? '').trim();
    const target = String(pair?.target ?? '').trim();
    const r = pair?.raw_correlation?.r;
    if (!predictor || !target || predictor === target) continue;
    if (typeof r !== 'number' || !Number.isFinite(r)) continue;
    const lag = pair?.optimal_lag || {};
    links.push({
      link: `${predictor} → ${target}`,
      channel: 'lag_ccf',
      predictor,
      target,
      statistic: {
        r_raw: r,
        lag_seconds: typeof lag.seconds === 'number' ? lag.seconds : null,
        lag_steps: typeof lag.steps === 'number' ? lag.steps : null,
        lag_confidence: lag.confidence ?? null,
        consistent: lag.consistent === true,
      },
      projected_from: 'time_lag_analysis.json.pair_analyses',
    });
  }
  links.sort((x, y) => Math.abs(y.statistic.r_raw) - Math.abs(x.statistic.r_raw));
  return links;
}

// 4b. Ensure physics checks exist — the diagnostician quality gate counts
//     physics.checks_performed; a missing physics_check.json cost a full
//     repair round downstream. physics_check.py is deterministic.
function ensurePhysicsCheck(runDir) {
  const out = join(runDir, '02_processed', 'physics_check.json');
  if (fs.existsSync(out)) {
    try {
      const j = JSON.parse(fs.readFileSync(out, 'utf-8'));
      const n = j?.summary?.checks_performed ?? (j?.checks_performed ?? Object.keys(j).length);
      if (n > 0) return { ok: true, action: 'already_present', checks: n };
    } catch { /* fall through and regenerate */ }
  }
  const here = scriptDir;
  const py = [
    join(REPO_ROOT, '.claude', 'shared', 'scripts', '.venv', 'Scripts', 'python.exe'),
    join(REPO_ROOT, '.claude', 'shared', 'scripts', '.venv', 'bin', 'python'),
  ].find(p => fs.existsSync(p));
  const script = join(here, 'physics_check.py');
  const ontology = join(runDir, '01_ontology', 'ontology.json');
  const featureSummary = join(runDir, '02_processed', 'feature_summary.json');
  const anomalyReport = join(runDir, '02_processed', 'anomaly_report.json');
  if (!py || !fs.existsSync(script) || !fs.existsSync(ontology) || !fs.existsSync(featureSummary) || !fs.existsSync(anomalyReport)) {
    return { ok: false, reason: 'prerequisites missing for physics_check.py (leave to diagnostician protocol)' };
  }
  try {
    execFileSync(py, [script, runDir, ontology, featureSummary, anomalyReport, '--output', out], { stdio: 'pipe' });
    return { ok: true, action: 'generated', output: out };
  } catch (e) {
    return { ok: false, reason: String(e.stderr || e.message).slice(0, 200) };
  }
}

// 4c. Evidence pack — ≤8KB compact index so every downstream agent (diagnostician,
//     judge, auditor, reporter, html) loads ONE small file instead of ~250KB of
//     artifacts. Index only: every number points at its source artifact.
function writeEvidencePack(runDir) {
  const j = p => { try { return JSON.parse(fs.readFileSync(join(runDir, p), 'utf-8')); } catch { return null; } };
  const digest = j('02_processed/stage_digest.json') || {};
  const anomaly = j('02_processed/anomaly_report.json') || {};
  const sensor = j('02_processed/sensor_artifact_audit.json') || {};
  const lag = j('02_processed/time_lag_analysis.json') || {};
  const oc = j('01_ontology/ontology.json') || {};
  const pm = j('03_figures/plot_manifest.json') || {};
  const manifest2 = j('00_input/input_manifest.json') || {};
  const eventWindows = (j('02_processed/event_window_analysis.json') || {}).events || [];
  const sig = oc.signals || {};
  const flatSignals = [].concat(sig.inspection_signals || [], sig.process_parameters || [], sig.control_variables || []).filter(s => s && s.column);
  const pack = {
    schema: 'evidence_pack/2.0',
    generated_at: new Date().toISOString(),
    instruction: 'Index for downstream agents. Every value cites its source artifact — open that artifact for full context before relying on a number.',
    scenario: digest.scenario || null,
    data_shape: Object.assign({}, digest.data_shape || {}, {
      n_rows: (digest.data_shape && digest.data_shape.n_rows) || manifest2.rows || null,
      n_columns: (digest.data_shape && digest.data_shape.n_columns) || manifest2.columns || null,
    }),
    top_anomalies: (digest.top_anomalies || []).slice(0, 8),
    top_correlations: (digest.top_correlations || []).slice(0, 12),
    causal_evidence_limits: digest.causal_evidence_limits,
    quality_reset_verdict: anomaly.quality_reset_analysis?.verdict ?? anomaly.quality_reset_analysis?.summary ?? null,
    transitions: (anomaly.transition_events || []).slice(0, 15).map(t => ({ ts: t.ts || t.timestamp, type: t.event_type || t.type, desc: String(t.description || '').slice(0, 80) })),
    event_windows: eventWindows.slice(0, 4).map((e, i) => ({
      window: 'EW-' + (i + 1),
      pre_24h_power: (e.pre_mean_24h && (e.pre_mean_24h.mill_power_kW_cal ?? e.pre_mean_24h.mill_power_kW)) ?? null,
      post_72h_power: (e.post_mean_72h && (e.post_mean_72h.mill_power_kW_cal ?? e.post_mean_72h.mill_power_kW)) ?? null,
      source: '02_processed/event_window_analysis.json',
    })),
    sensor_artifacts: Object.entries(sensor.channels || {}).map(([ch, v]) => ({
      channel: ch,
      floor: v.floor_value ?? null, ceiling: v.ceiling_value ?? null,
      clamped_pct: v.clamped_pct_total ?? null,
      note: v.floor_value != null ? 'range-floor clamping — exclude before use' : (v.ceiling_value != null ? 'range-ceiling saturation' : null),
    })),
    artifact_excluded_recheck: sensor.artifact_excluded_recheck ?? null,
    lag_axis: { axis: lag.lag_axis ?? null, step_interval_seconds: lag.step_interval_seconds ?? null, unit_conversion_available: lag.unit_conversion_available ?? false, rule: lag.unit_semantics?.downstream_rule ?? 'steps are not time unless interval is available' },
    ontology_roles: flatSignals.slice(0, 10).map(s => ({ column: s.column, role: s.role, meaning: String(s.physical_meaning || '').slice(0, 90) })),
    plots: (pm.plots || []).map(x => ({ file: x.filename || x.file, type: x.plot_type || x.figure_type, status: x.status || 'ok' })),
    physics_checks: j('02_processed/physics_check.json')?.summary ?? null,
    batch_windows: j('02_processed/batch_windows.json')?.sources?.map(s => ({
      source: '02_processed/batch_windows.json', source_id: s.source_id, counts: s.counts,
      covered_seconds: s.covered_seconds, overlap_seconds: s.overlap_seconds,
      single_seconds: s.single_seconds, gap_seconds: s.gap_seconds, gap_count: s.gap_count, first_gap: s.gaps[0] ?? null,
    })),
  };
  const out = join(runDir, '02_processed', 'evidence_pack.json');
  let json = JSON.stringify(pack, null, 1);
  // hard cap: drop verbose sections if over 8KB
  while (Buffer.byteLength(json) > 8192 && (pack.top_correlations?.length > 4 || pack.transitions?.length > 8)) {
    if (pack.transitions.length > 8) pack.transitions = pack.transitions.slice(0, 8);
    else pack.top_correlations = pack.top_correlations.slice(0, 4);
    json = JSON.stringify(pack, null, 1);
  }
  fs.writeFileSync(out, json + '\n');
  return { ok: true, output: out, size_kb: Number((Buffer.byteLength(json) / 1024).toFixed(1)) };
}

let step4 = {};
try {
  step4.dual_drive = projectDualDrive(runDir);
} catch (e) { step4.dual_drive = { ok: false, reason: String(e.message).slice(0, 120) }; }
try {
  step4.physics = ensurePhysicsCheck(runDir);
} catch (e) { step4.physics = { ok: false, reason: String(e.message).slice(0, 120) }; }
try {
  step4.evidence_pack = writeEvidencePack(runDir);
} catch (e) { step4.evidence_pack = { ok: false, reason: String(e.message).slice(0, 120) }; }
console.log('[data-processor-finalize] Step 4: downstream readiness...');
// 4d. shared-schema conformance projection (single source: .claude/shared/schemas)
try {
  const conf = execFileSync(process.execPath, [join(scriptDir, '..', '..', '..', 'shared', 'scripts', 'schema_conformance.mjs'), runDir], { stdio: 'pipe' });
  console.log(conf.toString().trim());
} catch (e) { console.log('[schema_conformance] failed:', String(e.stderr || e.message).slice(0, 160)); }
console.log(JSON.stringify({ step: 'downstream_readiness', ...step4 }, null, 2));

// Phase 3 may call this helper before plots exist. At the CP-4 handoff, run
// the same schema checks as Step 9 now, while the author still has context.
const pipeline = readJson(join(runDir, 'run_manifest.json'), {});
const atHandoff = args.includes('--handoff') || (pipeline?.delivery_contract?.strict_pipeline_required
  && fs.existsSync(join(runDir, '03_figures', 'plot_manifest.json')));
const defects = atHandoff ? runSchemaValidation(runDir, resolve(scriptDir, '../../industrial-analysis-auto'),
  { processingOnly: true }).details.filter(row => row.critical && row.status !== 'VALID') : [];
if (atHandoff && !readJson(join(runDir, '03_figures/plot_manifest.json'), {})?.plots?.length) {
  defects.push({ path: '03_figures/plot_manifest.json', status: 'No plots' });
}
if (atHandoff && readJson(join(runDir,'00_input/run_config.json'))?.review_policy === REVIEW_POLICY) {
  const python = join(REPO_ROOT, '.claude/shared/scripts/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  try {
    execFileSync(python,[join(scriptDir,'plot_verification.py'),runDir],{
      env:{...process.env,PYTHONUTF8:'1'}, stdio:'pipe', windowsHide:true, timeout:60000,
    });
  } catch (error) {
    defects.push({path:'03_figures/plot_manifest.json',
      status:'Correct chart paths and blank renders before diagnosis. ' + String(error.stderr || error.message).slice(0,1600)});
  }
  const path = '03_figures/visual_analysis.json';
  const visual = readJson(join(runDir, path));
  const status = visualProvenanceIssue(visual);
  if (status) defects.push({path, status});
  if (visual?.observation_mode === 'metadata_backed_inference' && visual.vlm_dispatched === false) {
    const verify = join(scriptDir, 'vlm-verification-check.mjs');
    let result;
    try {
      result = JSON.parse(execFileSync(process.execPath, [verify,runDir], {encoding:'utf8'}));
    } catch (error) {
      try { result = JSON.parse(error.stdout); } catch { /* an unreadable check always blocks */ }
    }
    if (result) writeJson(join(runDir,'03_figures/vlm_verification_report.json'), result);
    if (result?.status !== 'NOT_APPLICABLE') {
      defects.push({path, status:'Verify non-dispatch without claiming image evidence',
        checks: result?.checks?.filter(c => c.status === 'fail')});
    }
  }
}
// Supplementary batch observations never belong in the time-series cache.
// Recheck their actual intersections at handoff, including late API returns.
const supplemental = join(runDir, '00_input', 'data');
if (atHandoff && (fs.existsSync(join(runDir, '02_processed/batch_windows.json')) ||
    (fs.existsSync(supplemental) && fs.readdirSync(supplemental).some(f => f.endsWith('.manifest.json')
      && readJson(join(supplemental, f), {})?.profile === 'table')))) {
  const py = join(REPO_ROOT, '.claude/shared/scripts/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
  try {
    execFileSync(py, [join(scriptDir, 'batch_windows.py'), runDir, '--verify'], {
      env: { ...process.env, PYTHONUTF8: '1' }, stdio: 'pipe', windowsHide: true, timeout: 60000,
    });
  } catch (e) {
    defects.push({ path: '02_processed/batch_windows.json',
      status: 'Recheck batch_windows.py RUN_DIR --offset <confirmed offset>. ' + String(e.stderr || e.message).slice(-380) });
  }
}
console.log(JSON.stringify({ ok: defects.length === 0, steps: ['normalize', 'synthesize', 'stage_digest', 'downstream_readiness'],
  ...(atHandoff ? { checkpoint: 'CP-4', defects } : {}) }, null, 2));
if (defects.length) process.exitCode = 1;
