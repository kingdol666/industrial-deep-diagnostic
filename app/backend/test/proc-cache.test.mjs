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
const ENV = { ...process.env, PROC_CACHE_DIR: STORE };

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
