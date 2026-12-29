#!/usr/bin/env node
// diagnostic-quality-check.mjs — Cross-artifact quality gate for excellent
// data + ontology + physics driven diagnosis.
//
// Usage:
//   node diagnostic-quality-check.mjs <run_dir>

import fs from 'fs';
import { join } from 'path';
import { REVIEW_POLICY } from '../../../../.claude/shared/scripts/review-cycle.mjs';

const runDir = process.argv[2];

if (!runDir) {
  console.error('Usage: node diagnostic-quality-check.mjs <run_dir>');
  process.exit(1);
}

function readJson(relPath, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(join(runDir, relPath), 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function exists(relPath) {
  return fs.existsSync(join(runDir, relPath));
}

function nonEmptyArray(value) {
  return Array.isArray(value) && value.length > 0;
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function addIssue(issues, severity, code, message, detail = undefined) {
  issues.push({ severity, code, message, ...(detail === undefined ? {} : { detail }) });
}

const diagnosis = readJson('04_diagnostics/diagnosis.json', {});
const evidence = readJson('04_diagnostics/evidence.json', {});
const confidence = readJson('04_diagnostics/confidence.json', {});
const reasoningChain = readJson('04_diagnostics/reasoning_chain.json', {});
const anomaly = readJson('02_processed/anomaly_report.json', {});
const dataConclusion = readJson('02_processed/data_analysis_conclusion.json', {});
const physics = readJson('02_processed/physics_check.json', {});
const visual = readJson('03_figures/visual_analysis.json', {});
const judge = readJson('05_review/judge_feedback.json', {});
const ontology = readJson('01_ontology/ontology.json', {});

const issues = [];
if (readJson('00_input/run_config.json')?.review_policy === REVIEW_POLICY) {
  const repairs = readJson('run_manifest.json')?.pipeline?.repair_spawn_count || 0;
  if (repairs > 0 && !nonEmptyArray(diagnosis.repair_history)) {
    addIssue(issues, 'critical', 'MISSING_REPAIR_HISTORY',
      '返诊后必须在 diagnosis.repair_history 数组中保留返诊轮次、原问题、修订内容及证据路径。');
  }
}
const surviving = diagnosis.hypotheses?.surviving || [];
const eliminated = diagnosis.hypotheses?.eliminated || [];
const dt = diagnosis.diagnosis_type || 'UNKNOWN';
const physicalChecks = physics?.physical_checks && typeof physics.physical_checks === 'object'
  ? physics.physical_checks
  : {};

// ----- P1 CHECK 1: COMPETING HYPOTHESES -----
if (!nonEmptyArray(surviving)) {
  addIssue(issues, 'critical', 'NO_SURVIVING_HYPOTHESES', 'diagnosis.json 没有 surviving hypotheses，无法形成可审计诊断。');
} else {
  if (dt === 'DETERMINED') {
    if (!nonEmptyArray(eliminated) || eliminated.length < 2) {
      addIssue(issues, 'critical', 'INSUFFICIENT_ELIMINATED',
        `diagnosis_type=${dt} 但 eliminated ${eliminated ? '仅有' + eliminated.length : '为空'}，需要至少排除 2 个假设。`,
        'DETERMINED 要求至少 2 个假设被排除');
    }
  } else if (dt === 'COMPETING_SET') {
    if (surviving.length < 2) {
      addIssue(issues, 'critical', 'COMPETING_SET_TOO_FEW',
        `diagnosis_type=COMPETING_SET 但 surviving 只有 ${surviving.length} 个。COMPETING_SET 必须 ≥ 2。`,
        'COMPETING_SET 要求至少 2 个存活假设');
    }
    const competingSets = diagnosis.hypotheses?.competing_sets || [];
    if (!nonEmptyArray(competingSets)) {
      addIssue(issues, 'critical', 'COMPETING_SETS_MISSING',
        'diagnosis_type=COMPETING_SET 但缺少 competing_sets 定义。',
        'COMPETING_SET 必须有 competing_sets 块描述每组不可区分的假设');
    }
    const dm = diagnosis.discriminability_matrix || [];
    if (!nonEmptyArray(dm)) {
      addIssue(issues, 'warning', 'DISCRIMINABILITY_MATRIX_MISSING',
        'diagnosis_type=COMPETING_SET 但缺少 discriminability_matrix。');
    }
  }
}

// ----- P1 CHECK 6: PRODUCT STRATIFICATION -----
// v6.4 ontologies carry signals under `signals.{inspection_signals,
// process_parameters,control_variables,metadata_columns}` and express a
// product/batch grouping column as a metadata column role — there is no
// `parameters[].role === 'grouping'` any more, so the old probe could never
// fire. Legacy `parameters` is still accepted.
const metadataColumns = ontology.signals?.metadata_columns ?? [];
const legacyGrouping = Array.isArray(ontology.parameters) ? ontology.parameters : [];
const hasProductColumn = metadataColumns.some((c) => ['product_code', 'batch_id'].includes(c?.role))
  || legacyGrouping.some((p) => p?.role === 'grouping');
if (hasProductColumn && !diagnosis.product_stratified_analysis?.has_product_column) {
  addIssue(issues, 'warning', 'PRODUCT_STRATIFICATION_MISSING',
    'ontology 声明了产品/批次分组列（metadata_columns.role=product_code|batch_id），但 diagnosis 缺少 product_stratified_analysis。');
}

// ----- P1 CHECK 2: REASONING CHAIN R1-R8 -----
const rChains = reasoningChain.reasoning_chains || [];
const expectedStepIds = [1, 2, 3, 4, 5, 6, 7, 8];
const missingStepIds = expectedStepIds.filter(sid => !rChains.find(c => c.step_id === sid));
if (rChains.length < 8 || missingStepIds.length > 0) {
  addIssue(issues, rChains.length >= 6 ? 'warning' : 'critical', 'REASONING_CHAIN_INCOMPLETE',
    `reasoning_chain 只有 ${rChains.length} 段（需要 8 段），缺失: R${missingStepIds.join(', R')}`,
    '推理链必须包含完整的 R1-R8');
}
// Check each segment has key fields
for (const seg of rChains) {
  if (!nonEmptyArray(seg.inputs)) {
    addIssue(issues, 'warning', `REASONING_R${seg.step_id}_INPUTS_MISSING`,
      `R${seg.step_id} 缺少 inputs 数组。`);
  }
  if (!seg.reasoning || !seg.reasoning.step_by_step) {
    addIssue(issues, 'warning', `REASONING_R${seg.step_id}_REASONING_MISSING`,
      `R${seg.step_id} 缺少 reasoning.step_by_step。`);
  }
  if (!nonEmptyArray(seg.outputs)) {
    addIssue(issues, 'warning', `REASONING_R${seg.step_id}_OUTPUTS_MISSING`,
      `R${seg.step_id} 缺少 outputs。`);
  }
  if (!seg.falsification_condition) {
    addIssue(issues, 'warning', `REASONING_R${seg.step_id}_FALSIFICATION_MISSING`,
      `R${seg.step_id} 缺少 falsification_condition。`);
  }
}

// ----- P1 CHECK 4: CONFIDENCE BREAKDOWN -----
const cBreakdown = confidence.confidence_breakdown || {};
const cHypIds = Object.keys(cBreakdown);
if (cHypIds.length === 0) {
  addIssue(issues, 'critical', 'CONFIDENCE_BREAKDOWN_EMPTY',
    'confidence.json 的 confidence_breakdown 为空，缺少五因素分解。');
} else {
  for (const surv of surviving) {
    const hid = surv.id;
    if (hid && !cBreakdown[hid]) {
      addIssue(issues, 'critical', `CONFIDENCE_H${hid}_MISSING`,
        `假设 ${hid} 在 diagnosis 中存活但 confidence_breakdown 中没有对应条目。`);
    } else if (hid && surv.confidence !== cBreakdown[hid].confidence_score) {
      addIssue(issues, 'critical', 'SURVIVING_CONFIDENCE_MISMATCH',
        `假设 ${hid} 在 diagnosis 和 confidence 中的置信度不一致，请核对五因素及上限后同步。`);
    }
  }
  for (const [hid, entry] of Object.entries(cBreakdown)) {
    const ffd = entry.five_factor_breakdown || {};
    const requiredFactors = ['statistical_strength', 'physical_plausibility', 'temporal_evidence', 'absence_of_confounds', 'symptom_completeness'];
    const missingFactors = requiredFactors.filter(f => ffd[f] === undefined || ffd[f] === null);
    if (missingFactors.length > 0) {
      addIssue(issues, 'critical', `CONFIDENCE_${hid}_FACTORS_MISSING`,
        `假设 ${hid} 的五因素分解缺少: ${missingFactors.join(', ')}。`,
        '每个 hypothesis 必须有完整的 5 因素分解');
    }
    // Check score <= max
    const factorMax = { statistical_strength: 25, physical_plausibility: 25, temporal_evidence: 20, absence_of_confounds: 20, symptom_completeness: 10 };
    for (const [fname, fdata] of Object.entries(ffd)) {
      if (fdata && typeof fdata.score === 'number' && fdata.score > factorMax[fname]) {
        addIssue(issues, 'warning', `CONFIDENCE_${hid}_${fname}_EXCEEDS_MAX`,
          `${hid}.${fname} score=${fdata.score} 超过 max=${factorMax[fname]}。`);
      }
    }
    // Arithmetic closure: Σ(five factors) must equal the hypothesis's final
    // confidence_score exactly (run 202609300452274 exposed three parallel
    // ledgers of which only the five-factor path closed arithmetically).
    // Arithmetic closure: Σ(five factors) must equal the hypothesis's final
    // confidence_score exactly — SURVIVING hypotheses only. For eliminated
    // hypotheses confidence_score is the post-exclusion residual, which is
    // not the sum of the pre-exclusion factor decomposition (run
    // 202609300452274: H2-H5 residuals 10/15/10/5 vs factor sums 54/48/46/37).
    if (!surviving.some(s => s.id === hid)) {
      continue;
    }
    const factorSum = requiredFactors.reduce((s, f) => s + (typeof ffd[f]?.score === 'number' ? ffd[f].score : 0), 0);
    if (typeof entry.confidence_score === 'number' && Math.abs(factorSum - entry.confidence_score) > 0.5) {
      addIssue(issues, 'critical', `CONFIDENCE_${hid}_SUM_MISMATCH`,
        `${hid} 五因素分值之和 ${factorSum} ≠ confidence_score ${entry.confidence_score}——置信记账不闭合，必须以五因子路径为唯一正则口径（canonical）。`);
      // Closure failure only: audit the adjustment ledger semantics.
      const hidAdjs = (confidence.adjustment_log || []).filter(a => a.hypothesis_id === hid);
      const unreconciled = hidAdjs.filter(a => a.already_included_in_factors !== true);
      if (unreconciled.length > 0) {
        addIssue(issues, 'warning', `CONFIDENCE_${hid}_ADJUSTMENTS_UNRECONCILED`,
          `${hid} 有 ${unreconciled.length} 条 adjustment_log 未声明 already_included_in_factors:true 且五因子之和不闭合——要么补声明，要么给出可对账的基线→扣减链。`);
      }
    }
  }
}
const adjLog = confidence.adjustment_log || [];
if (!nonEmptyArray(adjLog)) {
  addIssue(issues, 'warning', 'CONFIDENCE_ADJUSTMENT_LOG_EMPTY',
    'confidence.json 的 adjustment_log 为空，所有假设无置信度调整。');
} else {
  for (const adj of adjLog) {
    // adjustment 0 是合法账目（计入考量、净值为零）—— 只缺字段才告警
    if (!adj.hypothesis_id || adj.adjustment === undefined || adj.adjustment === null || !adj.reason) {
      addIssue(issues, 'warning', 'CONFIDENCE_ADJUSTMENT_INCOMPLETE',
        'adjustment_log 某条缺少 hypothesis_id/adjustment/reason。');
    }
  }
}

// ----- CONFIDENCE CEILINGS -----
// Protocol caps (SKILL.md "Confidence ceilings"): an indistinguishable
// competing set may never be priced above 65 and a COMPETING_SET conclusion
// above 70. `confidence_ceilings_applied` is self-reported by the agent, so
// the gate re-checks the declared cap itself AND the score against it.
const CEILING_CAPS = { INDISTINGUISHABLE_COMPETING_SET: 65 };
const COMPETING_SET_CAP = 70;
const declaredCeilings = Array.isArray(confidence.confidence_ceilings_applied)
  ? confidence.confidence_ceilings_applied
  : [];
for (const ceiling of declaredCeilings) {
  const cap = CEILING_CAPS[ceiling?.reason];
  if (cap !== undefined && typeof ceiling.ceiling === 'number' && ceiling.ceiling > cap) {
    addIssue(issues, 'critical', 'CONFIDENCE_CEILING_ABOVE_PROTOCOL_CAP',
      `confidence_ceilings_applied 声明 ceiling=${ceiling.ceiling}（reason=${ceiling.reason}），协议上限为 ${cap}。`);
  }
  const hid = ceiling?.hypothesis_id;
  const score = hid ? cBreakdown[hid]?.confidence_score : undefined;
  if (typeof score === 'number' && typeof ceiling.ceiling === 'number' && score > ceiling.ceiling) {
    addIssue(issues, 'critical', 'CONFIDENCE_EXCEEDS_DECLARED_CEILING',
      `假设 ${hid} 的 confidence_score=${score} 超过其声明的 ceiling=${ceiling.ceiling}。`);
  }
}
// A DETERMINED conclusion must rest on at least one hypothesis that is NOT
// declared indistinguishable. Capping a single sub-hypothesis inside a
// competing set is legitimate (run 202611180341189: H4 capped at 65 while the
// primary finding H2 stands); capping every surviving hypothesis is not.
if (dt === 'DETERMINED' && nonEmptyArray(surviving)) {
  const indistinguishable = new Set(
    declaredCeilings
      .filter((c) => c?.reason === 'INDISTINGUISHABLE_COMPETING_SET' && c?.hypothesis_id)
      .map((c) => c.hypothesis_id),
  );
  const uncapped = surviving.filter((h) => h?.id && !indistinguishable.has(h.id));
  if (indistinguishable.size > 0 && uncapped.length === 0) {
    addIssue(issues, 'critical', 'INDISTINGUISHABLE_CEILING_ON_DETERMINED',
      `diagnosis_type=DETERMINED，但全部存续假设（${surviving.map((h) => h?.id).join(', ')}）都被声明为 INDISTINGUISHABLE_COMPETING_SET——不可区分的竞争集不能判为唯一存续。`);
  }
}
if (dt === 'COMPETING_SET') {
  for (const surv of surviving) {
    const score = typeof surv.confidence === 'number' ? surv.confidence : cBreakdown[surv.id]?.confidence_score;
    if (typeof score === 'number' && score > COMPETING_SET_CAP) {
      addIssue(issues, 'critical', 'COMPETING_SET_CONFIDENCE_ABOVE_CAP',
        `diagnosis_type=COMPETING_SET 但假设 ${surv.id} 置信度 ${score} 超过协议上限 ${COMPETING_SET_CAP}。`);
    }
  }
}

// ----- P1 CHECK 5: EVIDENCE -----
const eviInv = evidence.evidence_inventory || {};
if (!nonEmptyArray(eviInv.visual_evidence) && !nonEmptyArray(eviInv.numerical_evidence)) {
  addIssue(issues, 'critical', 'EVIDENCE_INVENTORY_EMPTY',
    'evidence.json 的 visual_evidence 和 numerical_evidence 都为空。');
}
if (!nonEmptyArray(eviInv.validation_evidence)) {
  addIssue(issues, 'warning', 'VALIDATION_EVIDENCE_MISSING',
    'evidence.json 缺少 validation_evidence，无法追踪统计验证结果的传递。');
}
if (!nonEmptyArray(eviInv.physical_evidence)) {
  addIssue(issues, 'warning', 'PHYSICAL_EVIDENCE_MISSING',
    'evidence.json 缺少 physical_evidence。');
}

for (const hyp of surviving) {
  const id = hyp.id || '(unknown)';
  const proof = hyp.ontology_data_physics_proof;

  if (!proof || typeof proof !== 'object') {
    addIssue(issues, 'critical', 'HYPOTHESIS_PROOF_MISSING', `假设 ${id} 缺少 ontology_data_physics_proof。`);
    continue;
  }

  if (['WEAK', 'CONTRADICTED'].includes(proof.overall_proof_strength) && hyp.confidence > 50) {
    addIssue(
      issues,
      'critical',
      'CONFIDENCE_EXCEEDS_PROOF',
      `假设 ${id} 的 proof_strength=${proof.overall_proof_strength}，但 confidence=${hyp.confidence}，置信度超过证据强度。`
    );
  }

  if (!nonEmptyArray(proof.data_sources)) {
    addIssue(issues, 'critical', 'PROOF_DATA_SOURCE_MISSING', `假设 ${id} 的本体-数据-物理证明缺少 data_sources。`);
  }
  if (!nonEmptyArray(proof.physics_sources)) {
    addIssue(issues, 'critical', 'PROOF_PHYSICS_SOURCE_MISSING', `假设 ${id} 的本体-数据-物理证明缺少 physics_sources。`);
  }
  if (!nonEmptyArray(proof.ontology_sources)) {
    addIssue(issues, 'critical', 'PROOF_ONTOLOGY_SOURCE_MISSING', `假设 ${id} 的本体-数据-物理证明缺少 ontology_sources。`);
  }
  if (!nonEmptyArray(hyp.physical_logic_chain)) {
    addIssue(issues, 'critical', 'PHYSICAL_CHAIN_MISSING', `假设 ${id} 缺少 physical_logic_chain。`);
  }
  if (!nonEmptyArray(hyp.falsification_conditions)) {
    addIssue(issues, 'critical', 'FALSIFICATION_MISSING', `假设 ${id} 缺少 falsification_conditions。`);
  }
}

// ----- Cross-skill contract read (B1) -----
// Field paths consumers rely on are declared in
// .claude/shared/schemas/cross_skill_contracts.json. Primary path miss with a
// fallback hit = CONTRACT_DRIFT (warning — the producer renamed a field; fix
// the path, do not silently absorb it). All paths miss = the original issue.
function readDualDriveInputs(anomaly) {
  const primary = anomaly.dual_drive_analysis?.cross_domain_links;
  const fb = anomaly.dual_drive_diagnostic_layer?.linkage;
  const fbHasData = Array.isArray(fb) && fb.length > 0;
  // primary populated -> clean; primary empty/missing AND fallback carries the
  // data -> the producer's normalize step never projected the field (drift).
  if (Array.isArray(primary) && (primary.length > 0 || !fbHasData)) {
    return { value: primary, drifted: false };
  }
  if (fbHasData) {
    // normalize legacy string-linkage shape to the object shape the gate expects
    return {
      value: fb.map(t => (typeof t === 'string' ? { link: t, projected_from: 'dual_drive_diagnostic_layer.linkage' } : t)),
      drifted: true,
    };
  }
  return { value: [], drifted: false };
}

const dualDriveRead = readDualDriveInputs(anomaly);
const dualDriveInputs = dualDriveRead.value;
if (dualDriveRead.drifted) {
  addIssue(issues, 'warning', 'CONTRACT_DRIFT_DUAL_DRIVE_INPUTS',
    'anomaly_report.json 缺少 dual_drive_analysis.cross_domain_links（契约主路径），gate 经 fallback dual_drive_diagnostic_layer.linkage 读取——生产端字段路径漂移，请在 data-processor-finalize 归一化时投影该字段（见 .claude/shared/schemas/cross_skill_contracts.json）。');
}
const dualDriveOutputs = diagnosis.integrated_dual_drive_analysis?.process_to_quality_links || [];
const dataViewMode =
  dataConclusion.adaptive_decision_audit?.data_view_mode ||
  anomaly.summary?.data_view_mode ||
  anomaly.dual_drive_analysis?.data_view_mode ||
  'unknown';
const dualDriveApplicable = dataViewMode === 'process_plus_inspection' ||
  diagnosis.integrated_dual_drive_analysis?.has_quality_or_inspection_targets === true;

if (diagnosis.integrated_dual_drive_analysis?.analysis_performed === true && dualDriveApplicable) {
  if (!nonEmptyArray(dualDriveInputs)) {
    addIssue(
      issues,
      'critical',
      'DUAL_DRIVE_OUTPUT_WITHOUT_INPUT',
      'diagnosis.json 声称执行双驱动诊断，但 anomaly_report.json 缺少 cross_domain_links。'
    );
  }
  if (!nonEmptyArray(dualDriveOutputs)) {
    addIssue(
      issues,
      'critical',
      'DUAL_DRIVE_LINKS_MISSING',
      'integrated_dual_drive_analysis.process_to_quality_links 为空，无法证明工艺异常进入质量链。'
    );
  }
}

if (!dualDriveApplicable) {
  const markedNotApplicable =
    diagnosis.integrated_dual_drive_analysis?.has_quality_or_inspection_targets === false ||
    dataConclusion.analysis_coverage_matrix?.process_inspection_dual_drive?.status === 'not_applicable';
  if (!markedNotApplicable) {
    addIssue(
      issues,
      'critical',
      'DUAL_DRIVE_NA_NOT_RECORDED',
      '当前数据模式不适用双驱动诊断，但 diagnosis 或 data_analysis_conclusion 没有明确记录不适用。'
    );
  }
}

const checksPerformed = physics?.checks_performed ??
  physics?.summary?.checks_performed ??
  anomaly.physics_check_summary?.checks_performed ??
  Object.keys(physicalChecks).length;
if (Number(checksPerformed) === 0 && !exists('02_processed/physics_manual_verification.md')) {
  addIssue(
    issues,
    'critical',
    'PHYSICS_ZERO_CHECKS_WITHOUT_MANUAL_VERIFICATION',
    'physics_check.py 没有执行自动物理检查，但缺少 physics_manual_verification.md 的 L1-L5 手工量级证明。'
  );
}

const visualProvenance = visual.analysis_provenance || {};
if (exists('03_figures/visual_analysis.json')) {
  if (visual.observation_mode === 'skeleton_pre_vlm') {
    addIssue(issues, 'critical', 'VLM_LEFT_AS_SKELETON', 'visual_analysis.json 仍为 skeleton_pre_vlm。');
  }
  // Metadata modes come in two shapes:
  //   (a) VLM was NEVER dispatched → data-processor authored the fallback
  //       (vlm_dispatched:false, source_agent:data-processor);
  //   (b) VLM WAS dispatched but failed (e.g. VISION_API_KEY missing) → the
  //       vlm-visual-analyzer authored the fallback and MUST declare
  //       vlm_dispatched:true + vlm_failure_reason.
  // Treating (b) as (a) rejected a legitimate fallback (run 9257ab5a).
  const metadataModes = ['metadata_backed_inference', 'metadata_fallback', 'skeleton_pre_vlm'];
  const inMetadataMode = metadataModes.includes(visual.observation_mode)
    || metadataModes.includes(visualProvenance.stage);
  const failureReason = String(visual.vlm_failure_reason || visualProvenance.vlm_failure_reason || '').trim();
  const dispatchedFallback = inMetadataMode && visual.vlm_dispatched === true && failureReason.length > 0;
  // Metadata mode without vlm_dispatched:true means the VLM never ran (old
  // contract); outside metadata mode only an explicit vlm_dispatched:false says so.
  const vlmDidNotRun = !dispatchedFallback
    && (inMetadataMode ? visual.vlm_dispatched !== true : visual.vlm_dispatched === false);
  if (vlmDidNotRun) {
    if (visualProvenance.source_agent !== 'data-processor') {
      addIssue(issues, 'critical', 'VLM_METADATA_SOURCE_INVALID', 'metadata_fallback 的 visual_analysis.json 必须由 data-processor 署名（vlm_dispatched:false）；若 VLM 已派发但失败，须写 vlm_dispatched:true + vlm_failure_reason 并由 vlm-visual-analyzer 署名。');
    }
  } else if (dispatchedFallback) {
    if (visualProvenance.source_agent !== 'vlm-visual-analyzer') {
      addIssue(issues, 'critical', 'VLM_SOURCE_NOT_PROVEN', '降级产物声明了 vlm_dispatched:true，必须由 vlm-visual-analyzer 署名。');
    }
  } else if (visual.vlm_dispatched === true && inMetadataMode && failureReason.length === 0) {
    addIssue(issues, 'critical', 'VLM_FALLBACK_REASON_MISSING', 'vlm_dispatched:true 的 metadata 降级必须写 vlm_failure_reason。');
  } else if (visualProvenance.source_agent !== 'vlm-visual-analyzer') {
    addIssue(issues, 'critical', 'VLM_SOURCE_NOT_PROVEN', 'visual_analysis.json 未证明由 vlm-visual-analyzer 生成。');
  }
}

if (!nonEmptyArray(evidence.evidence_inventory?.physical_evidence)) {
  addIssue(issues, 'critical', 'PHYSICAL_EVIDENCE_INVENTORY_MISSING', 'evidence.json 缺少 physical_evidence。');
}

if (exists('05_review/judge_feedback.json')) {
  const verdict = judge.verdict || judge.overall_verdict;
  const score = judge.overall_score ?? judge.score;
  if (typeof score === 'number' && score < 90 && String(verdict).toLowerCase() === 'pass') {
    addIssue(issues, 'critical', 'JUDGE_PASS_WITH_LOW_SCORE', `judge score=${score} 但 verdict=PASS。`);
  }
}

const criticalIssues = issues.filter((item) => item.severity === 'critical');
const warnings = issues.filter((item) => item.severity === 'warning');
const report = {
  run_dir: runDir,
  checked_at: new Date().toISOString(),
  status: criticalIssues.length === 0 ? 'PASS' : 'FAIL',
  summary: {
    critical_issues: criticalIssues.length,
    warnings: warnings.length,
    surviving_hypotheses: surviving.length,
    eliminated_hypotheses: eliminated.length,
    reasoning_chain_segments: rChains.length,
    confidence_breakdown_hypotheses: cHypIds.length,
    adjustment_log_entries: adjLog.length,
    data_view_mode: dataViewMode,
    dual_drive_applicable: dualDriveApplicable,
    dual_drive_inputs: dualDriveInputs.length,
    dual_drive_outputs: dualDriveOutputs.length,
    physics_checks_performed: checksPerformed ?? null
  },
  issues
};

console.log(JSON.stringify(report, null, 2));
process.exit(report.status === 'PASS' ? 0 : 1);
