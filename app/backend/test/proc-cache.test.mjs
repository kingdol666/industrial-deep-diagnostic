// proc_cache.mjs — data-processing cache (content-addressed, zero-LLM).
// Pins: key composition (data sha + profile + ontology fp), put/get round-trip with whitelist
// enforcement, conclusion reuse marker, manifest-derived sha, miss → exit 2, isolated store.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const CLI = join(ROOT, '.claude', 'shared', 'scripts', 'proc_cache.mjs');
const DATA_SHA = 'a36070da89e7bfb71f99ea8f71dd5b05fa0ab752f7f4b425f89e60ae24487add';
const STORE = mkdtempSync(join(tmpdir(), 'idd-proc-store-'));
const ENV = { ...process.env, PROC_CACHE_DIR: STORE, IDD_LINE_ID: '' };

function run(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env: ENV });
}
function makeRun(dir) {
  mkdirSync(join(dir, '02_processed'), { recursive: true });
  writeFileSync(join(dir, '02_processed', 'data_quality_report.json'), JSON.stringify({ rows: 721, ok: true }));
  writeFileSync(join(dir, '02_processed', 'evidence_pack.json'), JSON.stringify({ stats: { correlation: 1 } }));
  writeFileSync(join(dir, '02_processed', 'validate_report.json'), JSON.stringify({ checks: 4 }));
  writeFileSync(join(dir, '02_processed', 'data_analysis_conclusion.json'), JSON.stringify({ handoff: 'v6.7', notes: 'cleaned' }));
  return dir;
}
test.after(() => { rmSync(STORE, { recursive: true, force: true }); });

test('put stores whitelisted artifacts; get restores them with a hit marker and the conclusion', () => {
  const runDir = mkdtempSync(join(tmpdir(), 'idd-proc-src-'));
  makeRun(runDir);
  const put = run(['put', '--run-dir', runDir, '--sha', DATA_SHA, '--profile', 'deep', '--ontology-fp', 'fp01', '--source-run-id', 'src-run', '--with-conclusion']);
  assert.equal(put.status, 0, put.stderr);
  const putOut = JSON.parse(put.stdout);
  assert.equal(putOut.stored, true);
  assert.ok(putOut.files >= 4, `expected the whitelist files, got ${putOut.files}`);

  const dest = mkdtempSync(join(tmpdir(), 'idd-proc-dst-'));
  const get = run(['get', '--run-dir', dest, '--sha', DATA_SHA, '--profile', 'deep', '--ontology-fp', 'fp01', '--with-conclusion']);
  assert.equal(get.status, 0, get.stderr);
  const getOut = JSON.parse(get.stdout);
  assert.equal(getOut.hit, true);
  assert.equal(getOut.conclusion_reused, true);
  assert.equal(getOut.source_run_id, 'src-run');
  assert.equal(JSON.parse(readFileSync(join(dest, '02_processed', 'evidence_pack.json'), 'utf8')).stats.correlation, 1);
  const marker = JSON.parse(readFileSync(join(dest, '02_processed', 'proc_cache_hit.json'), 'utf8'));
  assert.equal(marker.schema, 'proc-cache-hit/1.0');
  assert.ok(marker.restored.includes('02_processed/data_analysis_conclusion.json'));
});

test('a key change (profile or ontology fp) is a miss with exit 2 and no invented hit', () => {
  const dest = mkdtempSync(join(tmpdir(), 'idd-proc-miss-'));
  const get = run(['get', '--run-dir', dest, '--sha', DATA_SHA, '--profile', 'fast', '--ontology-fp', 'fp01']);
  assert.equal(get.status, 2, 'a different profile must be a miss');
  assert.equal(JSON.parse(get.stdout).hit, false);
  const get2 = run(['get', '--run-dir', dest, '--sha', DATA_SHA, '--profile', 'deep', '--ontology-fp', 'other-fp']);
  assert.equal(get2.status, 2, 'a different ontology fp must be a miss');
  assert.equal(existsSync(join(dest, '02_processed', 'proc_cache_hit.json')), false);
});

test('the data sha is resolved from a landed manifest when --sha is absent (same data → same entry)', () => {
  const src = mkdtempSync(join(tmpdir(), 'idd-proc-src2-'));
  makeRun(src);
  mkdirSync(join(src, '00_input'), { recursive: true });
  writeFileSync(join(src, '00_input', 'tool-20260506T16.manifest.json'), JSON.stringify({ sha256: DATA_SHA }));
  const put = run(['put', '--run-dir', src, '--profile', 'deep', '--ontology-fp', 'fp02', '--with-conclusion']);
  assert.equal(put.status, 0, put.stderr);
  const dest = mkdtempSync(join(tmpdir(), 'idd-proc-dst2-'));
  mkdirSync(join(dest, '00_input'), { recursive: true });
  writeFileSync(join(dest, '00_input', 'tool-20260506T16.manifest.json'), JSON.stringify({ sha256: DATA_SHA }));
  const get = run(['get', '--run-dir', dest, '--profile', 'deep', '--ontology-fp', 'fp02']);
  assert.equal(get.status, 0, get.stderr);
  assert.equal(JSON.parse(get.stdout).hit, true);
  assert.equal(existsSync(join(dest, '02_processed', 'data_analysis_conclusion.json')), false);
});

test('whitelist enforcement — nothing outside the whitelist (and no conclusion without --with-conclusion) is stored', () => {
  const runDir = mkdtempSync(join(tmpdir(), 'idd-proc-wl-'));
  makeRun(runDir);
  mkdirSync(join(runDir, '05_review'), { recursive: true });
  writeFileSync(join(runDir, '05_review', 'judge_feedback.json'), '{"overall_score":95}');
  const put = run(['put', '--run-dir', runDir, '--sha', DATA_SHA, '--profile', 'deep', '--ontology-fp', 'fp03']);
  assert.equal(put.status, 0);
  const bundleDir = join(STORE, 'proc_cache');
  const bundles = readdirSync(bundleDir).map((f) => readFileSync(join(bundleDir, f), 'utf8')).join('\n');
  assert.equal(bundles.includes('judge_feedback'), false, '05_review must never enter the cache');
  // this put ran without --with-conclusion: the conclusion must be absent from the fp03 entry
  const fp03Name = readdirSync(bundleDir).find((f) => {
    try { return JSON.parse(readFileSync(join(bundleDir, f), 'utf8')).parts.ontology_fp === 'fp03'; } catch { return false; }
  });
  assert.ok(fp03Name, 'the fp03 entry must exist');
  const fp03 = JSON.parse(readFileSync(join(bundleDir, fp03Name), 'utf8'));
  assert.equal(fp03.files['02_processed/data_analysis_conclusion.json'], undefined);
});

test('line, actual ontology and objective changes miss; damaged bundles cannot overwrite current files', () => {
  const dir = makeRun(mkdtempSync(join(STORE, 'scope-')));
  mkdirSync(join(dir, '00_input'));
  mkdirSync(join(dir, '01_ontology'));
  const args = ['--run-dir', dir, '--sha', DATA_SHA, '--line-key', 'line-a'];
  const ontology = join(dir, '01_ontology', 'ontology.json');
  const question = join(dir, '00_input', 'user_context.json');
  writeFileSync(ontology, '{"v":1}');
  const { key } = JSON.parse(run(['put', ...args]).stdout);
  assert.equal(run(['get', ...args.slice(0, -1), 'line-b']).status, 2);
  writeFileSync(ontology, '{"v":2}');
  assert.equal(run(['get', ...args]).status, 2);
  writeFileSync(ontology, '{"v":1}');
  writeFileSync(question, '{"objective":"check a different target"}');
  assert.equal(run(['get', ...args]).status, 2);
  rmSync(question);
  const path = join(STORE, 'proc_cache', key + '.json');
  const bundle = JSON.parse(readFileSync(path));
  bundle.files['02_processed/validate_report.json'] = '{}';
  bundle.files['04_diagnostics/diagnosis.json'] = '{}';
  writeFileSync(path, JSON.stringify(bundle));
  assert.equal(run(['get', ...args]).status, 2);
  assert.equal(existsSync(join(dir, '04_diagnostics')), false);
  assert.equal(JSON.parse(readFileSync(join(dir, '02_processed/validate_report.json'))).checks, 4);
});

const python = join(ROOT, '.claude/shared/scripts/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const stats = join(ROOT, '.claude/skills/industrial-data-processor/scripts/stats');
test('vectorized kNN and symmetric matrices agree with direct pair calculations including ties and missing values', {
  skip: !existsSync(python) && 'shared venv required',
}, () => {
  const r = spawnSync(python, ['-c', `
import core_stats as cs, random
from unittest.mock import patch
assert cs.np is not None
rng = random.Random(207)
for n in (7, 128, 131, 721):
    for points in ([(0, 0)] * n, [(rng.random(), rng.random()) for _ in range(n)],
                   [(rng.randrange(5), rng.randrange(10)) for _ in range(n)]):
        fast = list(cs._neighbor_counts(points, 3))
        with patch.object(cs, 'np', None):
            assert fast == list(cs._neighbor_counts(points, 3))
rows = [dict(a=i%3, b=i+0.1, c=None if i%5==0 else 4-i, d=9) for i in range(34)]
matrices = cs.run_correlation_analysis(rows, None, data_view_mode='process_only')['correlation_matrices']
for key, method in [('pearson', cs.pearson), ('spearman', cs.spearman)]:
    for a in rows[0]:
        for b in rows[0]:
            direct = method([row[a] for row in rows], [row[b] for row in rows])
            assert direct['r'] == matrices[key][a][b]
`], { cwd: stats, env: { ...ENV, PYTHONDONTWRITEBYTECODE: '1' }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
});

test('real stats invocation restores exactly the selected evidence; change of target or bytes recomputes', {
  skip: !existsSync(python) && 'shared venv required',
}, () => {
  const dir = mkdtempSync(join(STORE, 'stats-'));
  const processed = join(dir, '02_processed');
  mkdirSync(processed);
  mkdirSync(join(dir, '01_ontology'));
  writeFileSync(join(dir, '01_ontology/ontology.json'), '{}');
  const data = join(processed, 'cleaned_data.json');
  const rows = Array.from({ length: 24 }, (_, i) => ({ x: i, y: i % 4, batch: 'B' + (i % 3) }));
  writeFileSync(data, JSON.stringify(rows));
  function invoke(target) {
    const r = spawnSync(python, [join(stats, 'run.py'), '--run-dir', dir, '--mode', 'full', '--target-cols', target],
      { env: { ...ENV, PYTHONUTF8: '1', IDD_PROC_CACHE: '1', IDD_LINE_ID: 'test-line' }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return existsSync(join(processed, 'proc_cache_hit.json'));
  }
  assert.equal(invoke('x'), false);
  const outputs = ['validate_report.json', 'batch_integrity.json', 'duplicate_batch_report.csv'].map(name => join(processed, name));
  const baseline = outputs.map(path => readFileSync(path));
  for (const path of outputs) rmSync(path);
  assert.equal(invoke('x'), true);
  assert.deepEqual(outputs.map(path => readFileSync(path)), baseline);
  assert.equal(invoke('y'), false);
  rows[0].x = 99;
  writeFileSync(data, JSON.stringify(rows));
  assert.equal(invoke('y'), false);
});
