// Review promote + ontology line scope — the write path from a confirmed
// human review into the shared-capable experience assets, and scene→line
// ownership for the ontology store fallback.
import { randomUUID } from 'node:crypto';
import { readIndex } from '../../../../.claude/shared/scripts/ontology_store.mjs';
import { db } from '../db/database.mjs';
import { requireLineAction } from './production-line.service.mjs';
import { getReview } from './human-review.service.mjs';
import { createAsset } from './knowledge-publication.service.mjs';
import { stmts } from '../db/database.mjs';

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const clean = (value, max) => String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, max);

// ── Ontology scene → line ownership ─────────────────────────────────────────

// Prepared lazily: isolated/legacy DBs may lack the table, and preparing at
// import time would throw before the fault-tolerant paths can run.
let sceneLine = null;
function stmtsScene() {
  if (!sceneLine) {
    sceneLine = {
      get: db.prepare('SELECT * FROM ontology_scene_lines WHERE scene_key = ?'),
      byLine: db.prepare('SELECT * FROM ontology_scene_lines WHERE line_id = ? ORDER BY created_at DESC'),
      insert: db.prepare(`INSERT INTO ontology_scene_lines(scene_key, line_id, registered_by_user_id, source, created_at)
        VALUES (@scene_key, @line_id, @registered_by, @source, @created_at)`),
    };
  }
  return sceneLine;
}

/**
 * Register a scene to a line. Idempotent per (scene, line); the first
 * registration wins — a scene claimed by another line stays claimed there
 * (move requires the store clone/copy flow, not a silent re-own).
 */
export function registerSceneLine(actor, sceneKey, lineId, source = 'manual') {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'manage');
  const key = clean(sceneKey, 64);
  if (!key) fail(400, 'ONTOLOGY_SCENE_INVALID', 'scene_key 无效');
  const existing = stmtsScene().get.get(key);
  if (existing) {
    if (existing.line_id !== lineId) fail(409, 'ONTOLOGY_SCENE_OWNED', `场景已归属其他产线: ${existing.line_id}`);
    return existing;
  }
  const row = {
    scene_key: key, line_id: lineId, registered_by: actor.id,
    source, created_at: new Date().toISOString(),
  };
  stmtsScene().insert.run(row);
  return stmtsScene().get.get(key);
}

// The publisher may derive its scene from ontology.scene.name, while the
// backend claims run.scene_name. Resolve such aliases only from a matching
// backend run id AND workspace, never from an agent-supplied line id.
export function ontologySceneOwners(entries = readIndex().entries) {
  const owners = new Map(db.prepare('SELECT scene_key, line_id FROM ontology_scene_lines').all()
    .map(({ scene_key, line_id }) => [scene_key, line_id]));
  const lookup = db.prepare('SELECT line_id, workspace_path FROM diagnostic_runs WHERE run_id = ?');
  for (const { scene_key: key, built_from_run: origin } of entries) {
    const id = /_iddline_([a-z0-9]+)$/i.exec(origin)?.[1];
    if (!id) continue;
    const row = lookup.get(id);
    const owner = row?.workspace_path?.split(/[\\/]/).at(-1) === origin ? row.line_id : null;
    // An unresolved line workspace or conflicting versions must never turn
    // into a public legacy scene or compete in a fingerprint lookup.
    owners.set(key, owners.has(key) && owners.get(key) !== owner ? null : owner);
  }
  return owners;
}

/** Legacy scenes are available by explicit selection, never by header alone. */
export function sceneVisibleToLine(sceneKey, lineId, { owners, allowLegacy = true } = {}) {
  try {
    const index = owners || ontologySceneOwners();
    if (!index.has(sceneKey)) return allowLegacy;
    return Boolean(lineId) && index.get(sceneKey) === lineId;
  } catch {
    return false;
  }
}

export function listLineScenes(actor, lineId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'read');
  return stmtsScene().byLine.all(lineId);
}

/** Best-effort ownership claim when a line-bound run builds/uses a scene. */
export function claimSceneForRun(run) {
  try {
    if (!run?.line_id) return;
    const sceneKey = clean(run.scene_name || run.name || '', 64);
    if (!sceneKey) return;
    const existing = stmtsScene().get.get(sceneKey);
    if (existing) return;
    const owner = run.owner_user_id && db.prepare('SELECT id FROM users WHERE id = ?').get(run.owner_user_id);
    if (!owner) return;
    stmtsScene().insert.run({
      scene_key: sceneKey, line_id: run.line_id, registered_by: owner.id,
      source: 'run', created_at: new Date().toISOString(),
    });
  } catch { /* ownership is an advisory layer; never break a run */ }
}

// ── Promote a confirmed review into an experience asset draft ───────────────

/**
 * @param {object} actor line manager
 * @param {{ lineId: string, runId: string }} params
 * @param {{ applicability?: string, title?: string }} body
 */
export function promoteReviewToAsset(actor, { lineId, runId }, body = {}) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'manage');
  const run = stmts.getRunById.get(String(runId || ''));
  if (!run || run.deleted_at) fail(404, 'RUN_NOT_FOUND', '作业不存在');
  if (run.line_id !== lineId) fail(404, 'RUN_NOT_FOUND', '作业不存在');
  const review = getReview(runId, actor);
  if (review.status !== 'confirmed') fail(409, 'REVIEW_NOT_CONFIRMED', '只有人工确认过的复核才能提升为经验资产');
  const takeaway = clean(review.takeaway, 1500);
  if (takeaway.length < 10) fail(409, 'REVIEW_TAKEAWAY_TOO_SHORT', '复核结论过短，请先在复核中补充结论');
  const title = clean(body.title || `复核经验 ${runId}`, 120);
  const applicability = clean(body.applicability || review.takeaway ? (body.applicability || '以复核工况为适用范围') : '', 240);
  const content = clean(
    `${takeaway}\n\n（提升自作业 ${runId} 复核 rev${review.revision}；复用状态 ${review.reuse_enabled ? '开启' : '已关闭'}）`,
    1600,
  );
  const asset = createAsset({ ...actor, auth_type: actor.auth_type || 'session' }, lineId, {
    kind: 'experience',
    title,
    summary: clean(takeaway, 240),
    content,
    applicability,
  });
  return {
    asset_id: asset.asset_id, version: asset.version, state: asset.state,
    run_id: runId, review_revision: review.revision, title,
  };
}

export { randomUUID };
