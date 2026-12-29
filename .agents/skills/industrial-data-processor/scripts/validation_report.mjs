#!/usr/bin/env node
// Adapt stats/run.py output for validate_report_schema.json. Never compute a
// missing p-value or substitute a matrix cell for a tested target pair.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateFiles } from '../../../../.claude/shared/scripts/validate.mjs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validR = value => Number.isFinite(value) && Math.abs(value) <= 1;
const validP = value => Number.isFinite(value) && value >= 0 && value <= 1;

function isStatsOutput(raw) {
  if (!object(raw)) return false;
  const { correlation, anti_spurious: anti, batch } = raw;
  if ('correlation' in raw) {
    const data = correlation?.data_summary;
    if (!Number.isInteger(data?.total_rows) || data.total_rows < 1 || !Array.isArray(data.target_columns)
        || !validP(data.alpha) || !object(correlation.target_analysis)) return false;
    if (correlation.stratified_analysis != null && (!Array.isArray(correlation.stratified_analysis)
        || !correlation.stratified_analysis.every(object))) return false;
    for (const target of data.target_columns) {
      if (typeof target !== 'string' || !object(correlation.target_analysis[target]?.pearson_correlations)) return false;
    }
  }
  if ('anti_spurious' in raw && (!object(anti?.summary) || !object(anti.distribution_analysis))) return false;
  if ('batch' in raw && (typeof batch?.applicable !== 'boolean' || !Array.isArray(batch.duplicate_batches))) return false;
  return !!(correlation || anti || batch);
}

function matrixPairs(matrix) {
  // Count distinct recorded off-diagonal entries, without claiming any tests.
  let count = 0;
  for (const [a, row] of Object.entries(matrix || {})) {
    for (const [b, r] of Object.entries(row || {})) {
      if (a < b && validR(r)) count++;
    }
  }
  return count;
}

function buildFields({ correlation: corr, anti_spurious: anti, batch }) {
  const data = corr?.data_summary;
  const validations = [];
  let omitted = 0;
  const strata = Array.isArray(corr?.stratified_analysis) ? corr.stratified_analysis : [];
  const checks = new Map(strata.map(item => [JSON.stringify([item.target, item.parameter]), item]));
  for (const target of new Set(data?.target_columns || [])) {
    const analysis = corr.target_analysis[target];
    for (const [parameter, pair] of Object.entries(analysis.pearson_correlations)) {
      if (pair?.valid === false || !validR(pair?.r) || !validP(pair.p) || !Number.isInteger(pair.n) || pair.n < 3 || pair.n > data.total_rows) {
        omitted++;
        continue;
      }
      const record = {
        target, parameter, n: pair.n, pearson_r: pair.r, p_value: pair.p,
        significance: pair.p < data.alpha ? 'significant' : 'not_significant',
      };
      const rank = analysis.spearman_correlations?.[parameter];
      if (rank?.valid !== false && validR(rank?.r)) record.spearman_rho = rank.r;
      const det = analysis.detrended_correlations?.[parameter];
      if (validR(det?.detrended_r)) record.detrended_r = det.detrended_r;
      if (validP(det?.detrended_p)) record.detrended_p_value = det.detrended_p;
      const check = checks.get(JSON.stringify([target, parameter]));
      const groups = object(check?.strata) ? Object.values(check.strata) : [];
      if (typeof check?.simpson_paradox === 'boolean' && check.severity !== 'UNTESTABLE' && groups.length >= 2
          && groups.every(group => group?.valid !== false && validR(group?.r) && Number.isInteger(group.n) && group.n >= 10)
          && groups.reduce((n, g) => n + g.n, 0) <= pair.n) {
        record.simpson_check = {
          safe: !check.simpson_paradox && !['SERIOUS', 'CRITICAL'].includes(check.severity),
          strata_count: groups.length,
        };
      }
      validations.push(record);
    }
  }
  const summary = {
    total_pairs_analyzed: validations.length,
    significant_pairs: validations.filter(v => v.significance === 'significant').length,
    simpson_safe_pairs: validations.filter(v => v.simpson_check?.safe).length,
    simpson_checked_pairs: validations.filter(v => v.simpson_check).length,
    omitted_target_pairs: omitted,
  };
  const metadata = {
    generated_by: 'stats/run.py + validation_report.mjs',
    pipeline_phase: 'Phase 2',
    pair_scope: 'target_analysis.pearson_correlations',
    sections: [corr && 'correlation', anti && 'anti_spurious', batch && 'batch'].filter(Boolean),
  };
  if (corr) {
    metadata.sample_size = data.total_rows;
    metadata.nominal_alpha = data.alpha;
    if (object(corr.correlation_matrices?.pearson)) summary.matrix_pairs = matrixPairs(corr.correlation_matrices.pearson);
  }
  if (anti) summary.distribution_columns = Object.keys(anti.distribution_analysis).length;
  return { validations, summary, metadata };
}

export function normalizeValidationReport(runDir) {
  const path = join(runDir, '02_processed', 'validate_report.json');
  if (!existsSync(path)) return { status: 'skipped', reason: 'missing report' };
  const text = readFileSync(path, 'utf8');
  let source;
  try { source = JSON.parse(text); }
  catch { return { status: 'skipped', reason: 'invalid JSON' }; }
  const raw = source?.pipeline_raw ?? source;
  if (!isStatsOutput(raw)) return { status: 'skipped', reason: 'unrecognized stats format' };
  // Keep historic pipeline_raw wrappers and expose the same raw sections to
  // readers expecting the native top-level fields. No repeated nesting.
  const fields = buildFields(raw);
  const next = JSON.stringify({ ...source, ...raw, ...fields }, null, 2) + '\n';
  const pairs = fields.validations.length;
  if (next === text) return { status: 'unchanged', pairs };
  replaceReport(path, next);
  return { status: 'normalized', pairs };
}

function replaceReport(path, next) {
  const temp = path + '.' + process.pid + '.tmp';
  try {
    writeFileSync(temp, next, { flag: 'wx' });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

// Apply the same item rules as CP-4. A matrix coefficient and an ontology
// link are separate leads, even when both name the same two parameters.
export function normalizeCausalEvidenceMap(runDir) {
  const path = join(runDir, '02_processed', 'causal_evidence_map.json');
  if (!existsSync(path)) return { status: 'skipped', reason: 'missing map' };
  let map;
  try { map = JSON.parse(readFileSync(path, 'utf8')); }
  catch { return { status: 'skipped', reason: 'unreadable map' }; }
  if (!object(map)) return { status: 'skipped', reason: 'unrecognized map' };
  const schema = fileURLToPath(new URL('../../../../.claude/shared/schemas/causal_evidence_map_schema.json', import.meta.url));
  const { errors } = validateFiles(schema, path);
  // Include errors on nested properties such as $.edges[3].p_value.
  const rejected = new Set(errors.map(error => error.path.match(/^\$\.(\w+\[\d+\])/)?.[1]));
  // The generic schema also covers methods whose scores aren't bounded by 1.
  if (Array.isArray(map.edges)) map.edges.forEach((edge, index) => {
    if (['pearson', 'spearman'].includes(edge?.method) &&
        (!validR(edge.r) || ('detrended_r' in edge && !validR(edge.detrended_r)))) rejected.add('edges[' + index + ']');
  });
  if (!rejected.size) return { status: 'unchanged' };
  const missing = [];
  const removed = {};
  for (const [field, archive] of Object.entries({
    edges: 'unverified_associations',
    colinear_groups: 'unverified_colinear_groups',
    root_cause_candidates: 'unverified_root_cause_candidates',
  })) {
    const rows = map[field];
    let invalid;
    if (!Array.isArray(rows)) {
      missing.push(field);
      invalid = field in map ? [rows] : [];
      map[field] = [];
    } else {
      invalid = [];
      map[field] = rows.filter((row, index) => {
        if (!rejected.has(field + '[' + index + ']')) return true;
        invalid.push(row);
        return false;
      });
    }
    if (invalid.length) {
      map[archive] = [].concat(map[archive] ?? [], invalid);
      removed[field] = invalid.length;
    }
  }
  if (!missing.length && !Object.keys(removed).length) return { status: 'unchanged' };
  const previous = object(map.evidence_limitations) ? map.evidence_limitations : {};
  map.evidence_limitations = {
    ...previous,
    not_evaluated: [...new Set([].concat(previous.not_evaluated ?? [], missing))],
    association_caveat: 'Unverified entries and ontology links are leads only. Correlation alone cannot establish causation.',
  };
  replaceReport(path, JSON.stringify(map, null, 2) + '\n');
  return { status: 'normalized', removed, not_evaluated: missing };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const runDir = process.argv[2] === '--run-dir' ? process.argv[3] : process.argv[2];
  if (runDir) console.log(JSON.stringify(normalizeValidationReport(runDir)));
  else {
    console.error('Usage: node validation_report.mjs --run-dir <run_dir>');
    process.exitCode = 2;
  }
}
