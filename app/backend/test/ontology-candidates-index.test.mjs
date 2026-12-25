// Candidate index: listCandidates must not re-read/re-hash/re-validate every
// run dir on every call. The index is keyed by run name + (mtime, size); it
// re-parses only changed entries, prunes vanished dirs, and `in_store` stays
// live (derived from the store index, never cached).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';

const svc = await import('../src/services/ontology.service.mjs');

const NAME = `ci_cand_idx_${process.pid}`;
const DIR = join(svc.RUNS_DIR, NAME);
const ONT = join(DIR, '01_ontology', 'ontology.json');

function writeOntology(sceneName) {
  mkdirSync(join(DIR, '01_ontology'), { recursive: true });
  writeFileSync(ONT, JSON.stringify({
    ontology_version: '6.4',
    scene: { name: sceneName, process_type: 'index fixture', production_goal: 'exercise candidate index' },
    signals: { inspection_signals: [], process_parameters: [], control_variables: [], events: [], metadata_columns: [] },
    relationships: [],
    metadata: { generated_at: new Date().toISOString() },
  }, null, 2));
}

describe('ontology candidates index', () => {
  test('first scan indexes a new run dir, the next call is cache-only', (t) => {
    t.after(() => rmSync(DIR, { recursive: true, force: true }));
    writeOntology('cand_idx_scene_v1');

    const first = svc.listCandidates({ includeInStore: true, limit: 1000 });
    const mine = first.candidates.find((c) => c.run_name === NAME);
    assert.ok(mine, 'new run dir is listed');
    assert.equal(mine.scene_name, 'cand_idx_scene_v1');
    assert.ok(first.index.scanned_runs.includes(NAME), 'first call parsed the new entry');
    assert.equal(typeof mine.adoptable, 'boolean');

    const second = svc.listCandidates({ includeInStore: true, limit: 1000 });
    // Other test files run in parallel and may add run dirs; only OUR entry is asserted.
    assert.equal(second.index.scanned_runs.includes(NAME), false, 'unchanged entry is not re-parsed');
    assert.ok(second.index.cached >= 1);
    assert.ok(second.candidates.some((c) => c.run_name === NAME), 'cached entry still listed');
  });

  test('a changed ontology is re-parsed; a removed run dir is pruned', (t) => {
    t.after(() => rmSync(DIR, { recursive: true, force: true }));
    writeOntology('cand_idx_scene_a');
    svc.listCandidates({ includeInStore: true, limit: 1000 }); // prime

    writeOntology('cand_idx_scene_b');
    const after = svc.listCandidates({ includeInStore: true, limit: 1000 });
    assert.ok(after.index.scanned_runs.includes(NAME), 'changed file re-parsed');
    assert.equal(after.candidates.find((c) => c.run_name === NAME)?.scene_name, 'cand_idx_scene_b');

    rmSync(DIR, { recursive: true, force: true });
    const gone = svc.listCandidates({ includeInStore: true, limit: 1000 });
    assert.equal(gone.candidates.some((c) => c.run_name === NAME), false, 'removed run dir disappears');
  });
});
