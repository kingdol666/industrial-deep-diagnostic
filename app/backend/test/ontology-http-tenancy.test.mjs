// Ontology HTTP read tenancy: a scene owned by one line must be invisible to
// users of another line (same rule as the agent tool's sceneVisibleToLine),
// while unowned legacy scenes stay visible and admins see everything.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'idd-onto-tenancy-'));
process.env.DATABASE_PATH = join(work, 'tenancy.db');
process.env.ONTOLOGY_STORE_DIR = join(work, 'ontology_store');
process.env.AUTH_JWT_SECRET = 'ontology-tenancy-test-secret-abcdefghijk';

const store = await import('../../../.claude/shared/scripts/ontology_store.mjs');
const svc = await import('../src/services/ontology.service.mjs');
const auth = await import('../src/services/auth.service.mjs');
const lines = await import('../src/services/production-line.service.mjs');
const promote = await import('../src/services/knowledge-promote.service.mjs');

const S = (tag) => `tenancy_${tag}_${process.pid}`;
const OWNED = S('owned');
const LEGACY = S('legacy');
const RUN_NAME = `ci_tenancy_cand_${process.pid}`;
const RUN_DIR = join(svc.RUNS_DIR, RUN_NAME);

const mkOntology = (name) => ({
  ontology_version: '6.4',
  scene: { name, process_type: 'tenancy fixture', production_goal: 'prove line visibility' },
  signals: { inspection_signals: [], process_parameters: [], control_variables: [], events: [], metadata_columns: [] },
  relationships: [],
  metadata: { units: {}, padding: 'x'.repeat(1200) },
});

let admin; let manager; let stranger; let lineM;
process.on('exit', () => {
  try {
    store.removeScene(OWNED);
    store.removeScene(LEGACY);
  } catch { /* ignore */ }
  try { rmSync(RUN_DIR, { recursive: true, force: true }); } catch { /* windows lock */ }
  try { rmSync(work, { recursive: true, force: true }); } catch { /* windows lock */ }
});

describe('ontology read tenancy (service level, same predicate the HTTP routes use)', () => {
  test('setup: users, lines, store scenes, ownership', () => {
    const boot = auth.registerUser({ username: `tenancy_boot_${process.pid}`, password: 'TestOnly1234' });
    admin = boot.user;
    manager = auth.registerUser({ username: `tenancy_mgr_${process.pid}`, password: 'TestOnly1234' }).user;
    stranger = auth.registerUser({ username: `tenancy_str_${process.pid}`, password: 'TestOnly1234' }).user;
    assert.equal(admin.role, 'admin', 'first registered user is admin');
    lineM = lines.createLine(manager, { name: 'tenancy line M' }).line_id;
    lines.createLine(stranger, { name: 'tenancy line S' });

    store.addVersion({ sceneKey: OWNED, ontology: mkOntology(OWNED), buildMode: 'edit' });
    store.addVersion({ sceneKey: LEGACY, ontology: mkOntology(LEGACY), buildMode: 'edit' });
    promote.registerSceneLine({ ...manager, auth_type: 'session' }, OWNED, lineM, 'manual');
  });

  test('sceneVisibility: owner line sees it, another line does not, admin/unowned/legacy always visible', () => {
    assert.equal(svc.sceneVisibility(manager)(OWNED), true);
    assert.equal(svc.sceneVisibility(stranger)(OWNED), false, 'stranger must not see a scene owned by another line');
    assert.equal(svc.sceneVisibility(admin)(OWNED), true, 'admin sees everything');
    assert.equal(svc.sceneVisibility(stranger)(LEGACY), true, 'unowned legacy scene stays visible');
    assert.equal(svc.sceneVisibility(undefined)(OWNED), true, 'AUTH_ENABLED=0 dev mode has no identity → open');
  });

  test('listAssets / storeOverview filter by actor', () => {
    const forStranger = svc.listAssets({ actor: stranger });
    const keysStranger = forStranger.assets.map((a) => a.scene_key);
    assert.ok(keysStranger.includes(LEGACY));
    assert.equal(keysStranger.includes(OWNED), false, 'owned scene hidden from stranger listing');

    const forManager = svc.listAssets({ actor: manager }).assets.map((a) => a.scene_key);
    assert.ok(forManager.includes(OWNED));
    assert.ok(forManager.includes(LEGACY));

    const ovStranger = svc.storeOverview({ actor: stranger }).scenes.map((s) => s.scene_key);
    assert.equal(ovStranger.includes(OWNED), false);
    assert.ok(svc.storeOverview({ actor: manager }).scenes.some((s) => s.scene_key === OWNED));
  });

  test('listCandidates filters run-dir candidates by the proposed scene ownership', () => {
    mkdirSync(join(RUN_DIR, '01_ontology'), { recursive: true });
    writeFileSync(join(RUN_DIR, '01_ontology', 'ontology.json'), JSON.stringify(mkOntology(OWNED)));
    try {
      const forStranger = svc.listCandidates({ actor: stranger, includeInStore: true, limit: 1000 });
      assert.equal(forStranger.candidates.some((c) => c.run_name === RUN_NAME), false);
      const forManager = svc.listCandidates({ actor: manager, includeInStore: true, limit: 1000 });
      assert.ok(forManager.candidates.some((c) => c.run_name === RUN_NAME));
    } finally {
      rmSync(RUN_DIR, { recursive: true, force: true });
      svc.listCandidates({ includeInStore: true, limit: 10 }); // prune the index entry
    }
  });
});
