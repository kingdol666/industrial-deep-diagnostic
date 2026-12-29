import fs from 'node:fs';
import { join } from 'node:path';
import { validateFiles } from '../../../../.claude/shared/scripts/validate.mjs';

export { currentPreflightPassed as preflightPassed } from '../../../../.claude/shared/scripts/audit-verdict.mjs';

export function runSchemaValidation(runDir, skillPath, { processingOnly = false } = {}) {
  function readJsonIfExists(rel) {
    try { return JSON.parse(fs.readFileSync(join(runDir, rel), 'utf8')); } catch { return null; }
  }
  // fast 模式 + VLM 明确跳过 + L4 caption 兜底在场 → visual_analysis.json 按
  // NOT_APPLICABLE 处理（与 inventory 的执行策略一致），不再作 critical schema 项。
  const skipped = readJsonIfExists('run_manifest.json')?.execution_policy?.audit?.skipped_stages;
  const visualSkipped = readJsonIfExists('00_input/run_config.json')?.run_mode === 'fast'
    && !fs.existsSync(join(runDir,'03_figures/visual_analysis.json'))
    && fs.existsSync(join(runDir,'03_figures/image_captions.json'))
    && Array.isArray(skipped) && skipped.some(s => s?.stage === 'vlm_analysis' && s.reason && s.event);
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
    { label: 'Image Captions', schema: 'schemas/image_captions_schema.json', file: '03_figures/image_captions.json', critical: visualSkipped },
    { label: 'Causal Evidence Map', schema: 'schemas/causal_evidence_map_schema.json', file: '02_processed/causal_evidence_map.json', critical: false },
    { label: 'Diagnosis', schema: 'schemas/diagnosis_schema.json', file: '04_diagnostics/diagnosis.json', critical: true },
    { label: 'Evidence', schema: 'schemas/evidence_schema.json', file: '04_diagnostics/evidence.json', critical: true },
    { label: 'Confidence', schema: 'schemas/confidence_schema.json', file: '04_diagnostics/confidence.json', critical: true },
    { label: 'Reasoning Chain', schema: 'schemas/reasoning_chain_schema.json', file: '04_diagnostics/reasoning_chain.json', critical: true },
    { label: 'Judge Feedback', schema: 'schemas/judge_feedback_schema.json', file: '05_review/judge_feedback.json', critical: true },
    { label: 'Run Summary', schema: 'schemas/run_summary_schema.json', file: 'run_summary.json', critical: true },
  ];

  const results = schemaList.filter(row => !processingOnly || /^(02_processed|03_figures)\//.test(row.file)).map(({ label, schema, file, critical }) => {
    const schemaFull = join(skillPath, schema);
    const fileFull = join(runDir, file);
    if (!fs.existsSync(fileFull)) {
      return { label: `${label} Schema`, path: file, status: critical ? 'MISSING (critical)' : 'MISSING', critical };
    }
    if (!fs.existsSync(schemaFull)) {
      return { label: `${label} Schema`, path: schema, status: 'SCHEMA MISSING', critical };
    }
    try {
      const result = validateFiles(schemaFull, fileFull);
      const first = result.errors.slice(0, 4).map(e => e.path + ' ' + e.message).join(' | ');
      return { label: label + ' Schema', path: file, status: result.valid ? 'VALID' : 'INVALID: ' + first.slice(0, 500), critical };
    } catch (err) {
      return { label: label + ' Schema', path: file, status: 'INVALID: ' + err.message.slice(0, 250), critical };
    }
  });
  const critFail = results.filter(r => r.critical && r.status !== 'VALID');
  return {
    ok: results.filter(r => r.status === 'VALID').length,
    total: results.length,
    failed_critical: critFail.length,
    details: results,
  };
}
