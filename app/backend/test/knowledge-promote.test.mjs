// Review promote + ontology scene ownership/copy.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'idd-promote-'));
process.env.DATABASE_PATH = join(work, 'promote.sqlite');
process.env.AUTH_JWT_SECRET = 'promote-test-only-secret-abcdefghijk';
process.env.ONTOSTORE_DIR = join(work, 'ontology_store');

let db, promote, publication, review, lines, auth;
let manager, stranger, lineId, otherLine, runId;

const actor = (user) => ({ ...user, auth_type: 'session' });

before(async () => {
  promote = await import('../src/services/knowledge-promote.service.mjs');
  publication = await import('../src/services/knowledge-publication.service.mjs');
  review = await import('../src/services/human-review.service.mjs');
  ({ db } = await import('../src/db/database.mjs'));
  auth = await import('../src/services/auth.service.mjs');
  lines = await import('../src/services/production-line.service.mjs');
  const { registerUser } = auth;
  const { createLine } = lines;
  registerUser({ username: 'promote_boot_admin', password: 'TestOnly1234' });
  manager = registerUser({ username: 'promote_mgr', password: 'TestOnly1234' }).user;
  stranger = registerUser({ username: 'promote_stranger', password: 'TestOnly1234' }).user;
  lineId = createLine(manager, { name: '提升线' }).line_id;
  otherLine = createLine(manager, { name: '第二线' }).line_id;

  runId = `promote_run_${suffix()}`;
  const workspace = join(work, 'runs', runId);
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, 'report.md'), '# r');
  db.prepare(`INSERT INTO diagnostic_runs
    (run_id,name,scene_name,data_path,status,owner_user_id,user_id,line_id,harness,analysis_intent,
     completion_revision,completed_at,workspace_path,dataset_refs_json,knowledge_policy_json,report_language)
    VALUES (?,?,?,?,?,?,?,?, 'omp','quick-screen',1,datetime('now'),?,'[]','{}','zh')`)
    .run(runId, runId, 'promote_scene', 'data/x.csv', 'completed', manager.id, String(manager.id), lineId, workspace);
  review.updateReview(runId, { revision: 0, status: 'confirmed', takeaway: '压力连续上行时应先排查供气链路再考虑温控参数调整。', reuse_enabled: true }, manager, 'session');
});

function suffix() { return `${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`; }

after(() => {
  try {
    db.prepare('DELETE FROM diagnosis_review_revisions WHERE run_id = ?').run(runId);
    db.prepare('DELETE FROM diagnostic_runs WHERE run_id = ?').run(runId);
    db.prepare('DELETE FROM knowledge_assets WHERE line_id = ?').run(lineId);
    db.prepare('DELETE FROM knowledge_publication_audit WHERE asset_id IN (SELECT asset_id FROM knowledge_assets)');
    db.prepare('DELETE FROM ontology_scene_lines WHERE line_id IN (?,?)').run(lineId, otherLine);
    db.prepare('DELETE FROM production_line_members WHERE line_id IN (?,?)').run(lineId, otherLine);
    db.prepare('DELETE FROM production_lines WHERE line_id IN (?,?)').run(lineId, otherLine);
    db.prepare('DELETE FROM users WHERE id IN (?,?)').run(manager.id, stranger.id);
  } catch { /* best effort */ }
  db?.close();
  rmSync(work, { recursive: true, force: true });
});

describe('review promote', () => {
  test('a confirmed review promotes into an experience draft', () => {
    const result = promote.promoteReviewToAsset(actor(manager), { lineId, runId }, {});
    assert.equal(result.state, 'draft');
    assert.equal(result.run_id, runId);
    assert.match(result.title, /复核经验/);
    const draft = publication.getPublishedVersion === undefined ? null : null;
    void draft;
  });

  test('API-token actor is refused (human session required upstream)', () => {
    assert.throws(() => promote.promoteReviewToAsset({ ...manager, auth_type: 'token' }, { lineId, runId }, {}),
      (e) => e.code === 'KNOWLEDGE_SESSION_REQUIRED' || e.status === 403);
  });

  test('a non-manager is refused', () => {
    assert.throws(() => promote.promoteReviewToAsset(actor(stranger), { lineId, runId }, {}),
      (e) => e.status === 403 || e.status === 404);
  });
});

describe('scene ownership', () => {
  test('claim, visibility, foreign refusal', () => {
    promote.registerSceneLine(actor(manager), 'owned_scene', lineId, 'manual');
    assert.equal(promote.sceneVisibleToLine('owned_scene', lineId), true);
    assert.equal(promote.sceneVisibleToLine('owned_scene', randomUUID()), false);
    assert.equal(promote.sceneVisibleToLine('legacy_scene', lineId), true, 'unowned stays visible');
    assert.throws(() => promote.registerSceneLine(actor(manager), 'owned_scene', otherLine, 'manual'),
      (e) => e.code === 'ONTOLOGY_SCENE_OWNED');
  });

  test('line-scoped listing', () => {
    const scenes = promote.listLineScenes(actor(manager), lineId);
    assert.ok(scenes.some((row) => row.scene_key === 'owned_scene'));
  });
});
