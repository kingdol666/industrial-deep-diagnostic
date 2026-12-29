import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeCausalEvidenceMap, normalizeValidationReport } from '../../../.claude/skills/industrial-data-processor/scripts/validation_report.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const adapter = join(root, '.claude/skills/industrial-data-processor/scripts/validation_report.mjs');
const validator = join(root, '.claude/shared/scripts/validate.mjs');
const schema = join(root, '.claude/shared/schemas/validate_report_schema.json');
function fixture(t, raw) {
  const dir = mkdtempSync(join(tmpdir(), 'idd-validate-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, '02_processed'));
  const path = join(dir, '02_processed/validate_report.json');
  writeFileSync(path, JSON.stringify(raw));
  return { dir, path, read: () => JSON.parse(readFileSync(path)) };
}
const correlation = {
  data_summary: { total_rows: 200, alpha: 0.01, target_columns: [] },
  target_analysis: {},
  correlation_matrices: { pearson: { a: { a: 1, b: 0.3 }, b: { a: 0.3, b: 1 } } },
};
const anti = { summary: { total_targets: 0 }, distribution_analysis: { a: {}, b: {}, c: {} } };
const batch = { applicable: false, duplicate_batches: [] };

test('process-only keeps raw sections and separates matrix and column counts from target tests', t => {
  const source = { correlation, anti_spurious: anti, batch };
  const { dir, path, read } = fixture(t, source);
  const r = spawnSync(process.execPath, [adapter, '--run-dir', dir], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { status: 'normalized', pairs: 0 });
  const report = read();
  for (const [k, value] of Object.entries(source)) assert.deepEqual(report[k], value);
  assert.deepEqual(report.validations, []);
  assert.equal(report.summary.total_pairs_analyzed, 0);
  assert.equal(report.summary.simpson_safe_pairs, 0);
  assert.equal(report.summary.matrix_pairs, 1);
  assert.equal(report.summary.distribution_columns, 3);
  assert.equal(normalizeValidationReport(dir).status, 'unchanged');
  const gate = spawnSync(process.execPath, [validator, schema, path], { encoding: 'utf8' });
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
});

test('pipeline_raw repairs an inaccurate wrapper using measured p, configured alpha and observed strata', t => {
  const raw = { correlation: {
    ...correlation,
    data_summary: { ...correlation.data_summary, target_columns: ['y'] },
    target_analysis: { y: {
      pearson_correlations: {
        a: { r: -0.6, p: 0.001, n: 80 },
        b: { r: 0.3, p: 0.02, n: 65 },
        c: { r: 0.6, p: null, n: 30 },
        d: { r: 0, p: 1, n: 2 },
      },
      spearman_correlations: { a: { r: -0.7 } },
      detrended_correlations: { a: { detrended_r: -0.58, detrended_p: 0.002 } },
    } },
    stratified_analysis: [
      { target: 'y', parameter: 'a', simpson_paradox: false, strata: { A: { r: -0.5, n: 40 }, B: { r: -0.6, n: 40 } } },
      { target: 'y', parameter: 'b', simpson_paradox: false, strata: { A: {} } },
    ],
  } };
  const { dir, path, read } = fixture(t, { pipeline_raw: raw, summary: { total_pairs_analyzed: 110 }, validations: [{}] });
  assert.equal(normalizeValidationReport(dir).pairs, 2);
  const report = read();
  assert.deepEqual(report.correlation, raw.correlation);
  assert.deepEqual(report.pipeline_raw, raw);
  assert.equal(report.summary.significant_pairs, 1);
  assert.equal(report.summary.simpson_safe_pairs, 1);
  assert.equal(report.summary.omitted_target_pairs, 2);
  assert.equal(report.validations[0].p_value, 0.001);
  assert.equal(report.validations[0].detrended_r, -0.58);
  assert.equal(report.validations[0].spearman_rho, -0.7);
  assert.equal(report.validations[1].significance, 'not_significant');
  assert.equal(report.validations[1].simpson_check, undefined);
  assert.equal(normalizeValidationReport(dir).status, 'unchanged');
  const gate = spawnSync(process.execPath, [validator, schema, path], { encoding: 'utf8' });
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
});

test('standalone stats modes retain their original scope', t => {
  for (const raw of [{ batch }, { anti_spurious: anti }, { correlation }]) {
    const { dir, read } = fixture(t, raw);
    assert.equal(normalizeValidationReport(dir).status, 'normalized');
    assert.deepEqual(read().metadata.sections, Object.keys(raw));
    assert.deepEqual(read().validations, []);
  }
});

test('unknown or incomplete historical reports remain byte-identical', t => {
  for (const raw of [null, { validations: [1] }, { correlation: { a: 1 } }, { pipeline_raw: { batch: {} } }]) {
    const { dir, path } = fixture(t, raw);
    assert.equal(normalizeValidationReport(dir).status, 'skipped');
    assert.equal(readFileSync(path, 'utf8'), JSON.stringify(raw));
  }
});

const finalizer = join(root, '.claude/skills/industrial-data-processor/scripts/data-processor-finalize.mjs');
const causalSchema = join(root, '.claude/shared/schemas/causal_evidence_map_schema.json');
const edge = { from: 'temperature', to: 'load', r: 0.8, p_value: 0.003, method: 'pearson' };

test('only testable pairs and strata contribute to safe counts, including a genuine zero coefficient', t => {
  const pairs = { a: { valid: false, r: 0, p: 1, n: 24 }, b: { r: 0, p: 1, n: 24 }, c: { r: 0.86, p: 0.001, n: 24 } };
  const { dir, read } = fixture(t, { correlation: {
    ...correlation, data_summary: { ...correlation.data_summary, target_columns: ['y'] },
    target_analysis: { y: { pearson_correlations: pairs } },
    stratified_analysis: [
      { target: 'y', parameter: 'b', simpson_paradox: false, strata: { A: { r: 0, n: 12 }, B: { valid: false, r: 0, n: 12 } } },
      { target: 'y', parameter: 'c', simpson_paradox: false, severity: 'SERIOUS', strata: { A: { r: 0.1, n: 12 }, B: { r: 0.1, n: 12 } } },
    ],
  } });
  assert.equal(normalizeValidationReport(dir).pairs, 2);
  const { summary, validations } = read();
  assert.equal(summary.simpson_checked_pairs, 1);
  assert.equal(summary.simpson_safe_pairs, 0);
  assert.equal(validations[0].parameter, 'b');
  assert.equal(validations[0].pearson_r, 0);
  assert.equal(validations[0].simpson_check, undefined);
});

test('reject impossible coefficients without losing existing condition or interpretation', t => {
  const { dir } = fixture(t, { correlation });
  const path = join(dir, '02_processed/causal_evidence_map.json');
  const invalid = [{ ...edge, r: 1.5 }, { ...edge, r: -1.1, method: 'spearman' }];
  const valid = [{ ...edge, r: 1 }, { ...edge, r: -1, method: 'spearman' }, { ...edge, r: 1.5, method: 'mutual_information' }];
  const group = { group_id: 'CG1', members: ['a', 'b'], mean_intra_r: 0.9, description: 'legacy',
    physical_interpretation: 'current', break_down_condition: 'steady only' };
  writeFileSync(path, JSON.stringify({ edges: [...invalid, ...valid], colinear_groups: [group], root_cause_candidates: [],
    evidence_limitations: { interpretation: 'only within grade A' } }));
  let first;
  for (let i = 0; i < 2; ++i) {
    const result = spawnSync(process.execPath, [finalizer, dir], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const map = JSON.parse(readFileSync(path));
    assert.deepEqual(map.edges, valid);
    assert.deepEqual(map.unverified_associations, invalid);
    assert.equal(map.evidence_limitations.interpretation, 'only within grade A');
    assert.ok(map.evidence_limitations.association_caveat);
    assert.deepEqual(map.colinear_groups, [group]);
    if (first) assert.deepEqual(map, first);
    first = map;
  }
});

test('finalize keeps matrix associations and ontology priors out of the causal edges', t => {
  const { dir } = fixture(t, { correlation });
  const path = join(dir, '02_processed/causal_evidence_map.json');
  const matrix = [{ from: 'a', to: 'b', r: 0.83, population: 'steady' }];
  const priors = [{ from: 'a', to: 'b', type: 'causal', inferred: true }];
  writeFileSync(path, JSON.stringify({ method: 'pearson matrix', edges: matrix, ontology_edges: priors }));
  const result = spawnSync(process.execPath, [finalizer, dir], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const map = JSON.parse(readFileSync(path));
  assert.deepEqual(map.edges, []);
  assert.deepEqual(map.unverified_associations, matrix);
  assert.deepEqual(map.ontology_edges, priors);
  assert.deepEqual(map.colinear_groups, []);
  assert.deepEqual(map.root_cause_candidates, []);
  assert.deepEqual(map.evidence_limitations.not_evaluated, ['colinear_groups', 'root_cause_candidates']);
  for (const artifact of ['stage_digest.json', 'evidence_pack.json']) {
    const { causal_evidence_limits: limits } = JSON.parse(readFileSync(join(dir, '02_processed', artifact)));
    assert.equal(limits.unverified_associations, 1);
    assert.deepEqual(limits.not_evaluated, map.evidence_limitations.not_evaluated);
  }
  const gate = spawnSync(process.execPath, [validator, causalSchema, path], { encoding: 'utf8' });
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.equal(normalizeCausalEvidenceMap(dir).status, 'unchanged');
});

test('mixed causal map preserves valid rows, rejects malformed entries without inventing scores or p-values', t => {
  const { dir } = fixture(t, {});
  const path = join(dir, '02_processed/causal_evidence_map.json');
  const invalid = [{ ...edge, p_value: null }, { ...edge, p_value: 1.1 }, { ...edge, method: 'guess' },
    { from: 'a', to: 'b', r: 0.7, p_value: 0.02 }, null];
  const prior = { from: 'z', to: 'x', r: 0.78 };
  const group = { group_id: 'CG1', members: ['a', 'b'], mean_intra_r: 0.78 };
  const candidate = { parameter: 'temperature', score: 0.64, reason: 'provided by source' };
  const noScore = { parameter: 'load' };
  writeFileSync(path, JSON.stringify({
    edges: [...invalid, edge], unverified_associations: [prior],
    colinear_groups: [group, { members: ['a'] }], root_cause_candidates: [candidate, noScore],
  }));
  assert.equal(normalizeCausalEvidenceMap(dir).status, 'normalized');
  const map = JSON.parse(readFileSync(path));
  assert.deepEqual(map.edges, [edge]);
  assert.deepEqual(map.unverified_associations, [prior, ...invalid]);
  assert.deepEqual(map.colinear_groups, [group]);
  assert.deepEqual(map.unverified_colinear_groups, [{ members: ['a'] }]);
  assert.deepEqual(map.root_cause_candidates, [candidate]);
  assert.deepEqual(map.unverified_root_cause_candidates, [noScore]);
  const text = readFileSync(path, 'utf8');
  assert.equal(normalizeCausalEvidenceMap(dir).status, 'unchanged');
  assert.equal(readFileSync(path, 'utf8'), text);
});

test('valid maps stay byte-identical and missing or unreadable maps are left alone', t => {
  const { dir } = fixture(t, {});
  const path = join(dir, '02_processed/causal_evidence_map.json');
  assert.equal(normalizeCausalEvidenceMap(dir).status, 'skipped');
  const text = JSON.stringify({ edges: [edge], colinear_groups: [], root_cause_candidates: [], extra: 'keep' });
  writeFileSync(path, text);
  assert.equal(normalizeCausalEvidenceMap(dir).status, 'unchanged');
  assert.equal(readFileSync(path, 'utf8'), text);
  writeFileSync(path, '{');
  assert.equal(normalizeCausalEvidenceMap(dir).status, 'skipped');
  assert.equal(readFileSync(path, 'utf8'), '{');
});
