// Guard for live-found defect #39 (2026-12-12): a line run whose agent created
// the workspace under a wrong name (e.g. `run_<epoch>` instead of the given
// `iddline_<runId>` scene) must still be adoptable when the single new dir
// carries the intent's required artifacts — and must stay refused otherwise
// (empty candidate / ambiguity / claimed or pre-existing dirs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { WORKSPACE_DIR } from '../src/engine/claude-client.mjs';
import { findLatestRunDir } from '../src/services/diagnosis.service.mjs';

const QUICK_SCREEN_ARTIFACTS = ['sentinel/alert.json', 'sentinel/quick_screen_report.html'];
const created = [];

function makeRunDir(name, { artifacts = [], report = false } = {}) {
  const full = join(WORKSPACE_DIR, name);
  mkdirSync(full, { recursive: true });
  for (const rel of artifacts) {
    mkdirSync(join(full, rel, '..'), { recursive: true });
    writeFileSync(join(full, rel), '{"contract_version":"1.0"}');
  }
  if (report) writeFileSync(join(full, 'report.md'), '# 报告\n');
  created.push(full);
  return full;
}

/** Only these fixtures belong to this test's simulated run interval. A
 *  parallel worker can create directories after we build the filter. */
function knownExcept(...names) {
  const open = new Set(names);
  return { has: (entry) => !open.has(entry) };
}

test('exact run: single wrong-named dir WITH required artifacts is adopted (#39)', async () => {
  const wrong = makeRunDir('1599999900001_run_fix39a', {
    artifacts: QUICK_SCREEN_ARTIFACTS, report: true,
  });
  const got = await findLatestRunDir('iddline_fix39a', knownExcept('1599999900001_run_fix39a'), true, QUICK_SCREEN_ARTIFACTS);
  assert.equal(got, wrong, 'artifact-bearing wrong-named dir adopted');
});

test('exact run: single wrong-named dir WITHOUT artifacts is refused (gate stays honest)', async () => {
  makeRunDir('1599999900002_run_fix39b', { report: true }); // report only — no sentinel products
  const got = await findLatestRunDir('iddline_fix39b', knownExcept('1599999900002_run_fix39b'), true, QUICK_SCREEN_ARTIFACTS);
  assert.equal(got, null, 'artifact-less candidate must not be adopted');
});

test('exact run: suffixed match still wins over wrong-named dir', async () => {
  makeRunDir('1599999900003_run_fix39c', { artifacts: QUICK_SCREEN_ARTIFACTS });
  const proper = makeRunDir('1599999900004_iddline_fix39c', { artifacts: QUICK_SCREEN_ARTIFACTS });
  const got = await findLatestRunDir('iddline_fix39c', knownExcept('1599999900003_run_fix39c', '1599999900004_iddline_fix39c'), true, QUICK_SCREEN_ARTIFACTS);
  assert.equal(got, proper, 'scene-suffixed dir preferred');
});

test('exact run: two artifact-bearing wrong-named dirs are ambiguous → refused', async () => {
  makeRunDir('1599999900005_run_fix39d1', { artifacts: QUICK_SCREEN_ARTIFACTS });
  makeRunDir('1599999900006_run_fix39d2', { artifacts: QUICK_SCREEN_ARTIFACTS });
  const got = await findLatestRunDir('iddline_fix39d', knownExcept('1599999900005_run_fix39d1', '1599999900006_run_fix39d2'), true, QUICK_SCREEN_ARTIFACTS);
  assert.equal(got, null, 'ambiguity must refuse adoption');
});

test('non-exact run: single new dir adopted without artifact requirement (unchanged)', async () => {
  const plain = makeRunDir('1599999900007_scene_fix39e', {});
  const got = await findLatestRunDir('scene_fix39e', knownExcept('1599999900007_scene_fix39e'), false, null);
  assert.equal(got, plain, 'legacy single-new-dir fallback preserved');
});

test('intent without required artifacts: exact run keeps legacy refusal', async () => {
  makeRunDir('1599999900008_run_fix39f', {});
  const got = await findLatestRunDir('iddline_fix39f', knownExcept('1599999900008_run_fix39f'), true, null);
  assert.equal(got, null, 'no artifacts to vouch for the candidate → refuse');
});

test('resume cannot use a concurrent job’s single new directory, even with matching products', async () => {
  const name = '1599999900009_other_job';
  makeRunDir(name, { artifacts: QUICK_SCREEN_ARTIFACTS, report: true });
  for (const exact of [false, true]) {
    assert.equal(await findLatestRunDir('resume_owner', knownExcept(name), exact,
      QUICK_SCREEN_ARTIFACTS, { allowFallback: false }), null);
  }
});

test.after(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true });
});
