// HITL review queue: aggregation + line isolation + review-due horizon.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'idd-review-queue-'));
process.env.DATABASE_PATH = join(work, 'queue.sqlite');
process.env.AUTH_JWT_SECRET = 'review-queue-test-only-secret-abcdef';
process.env.IDD_REVIEW_DUE_DAYS = '90';

let db, queue, lines, auth, publication;
let manager, stranger, lineId, otherLine;
let proposalId;

before(async () => {
  queue = await import('../src/services/review-queue.service.mjs');
  ({ db } = await import('../src/db/database.mjs'));
  auth = await import('../src/services/auth.service.mjs');
  lines = await import('../src/services/production-line.service.mjs');
  publication = await import('../src/services/knowledge-publication.service.mjs');
  const { registerUser } = auth;
  const { createLine } = lines;
  registerUser({ username: 'queue_boot_admin', password: 'TestOnly1234' });
  manager = registerUser({ username: 'queue_mgr', password: 'TestOnly1234' }).user;
  stranger = registerUser({ username: 'queue_stranger', password: 'TestOnly1234' }).user;
  lineId = createLine(manager, { name: '队列线' }).line_id;
  otherLine = createLine(stranger, { name: '他线' }).line_id;

  const runId = `queue_run_${Date.now().toString(36)}`;
  db.prepare(`INSERT INTO diagnostic_runs
    (run_id,name,scene_name,data_path,status,owner_user_id,user_id,line_id,harness,analysis_intent,
     completion_revision,completed_at,dataset_refs_json,knowledge_policy_json,report_language)
    VALUES (?,?,?,?,?,?,?,?, 'omp','quick-screen',1,datetime('now'),'[]','{}','zh')`)
    .run(runId, runId, 'queue_scene', 'data/x.csv', 'completed', manager.id, String(manager.id), lineId);
  db.prepare(`INSERT INTO diagnosis_review_revisions
    (run_id, revision, status, reuse_enabled, takeaway, comment, original_summary, manual_summary,
     actor_id, actor_username, created_at)
    VALUES (?, 1, 'confirmed', 1, '旧经验结论，需要重新确认。', NULL, 'orig', NULL, ?, ?, datetime('now', '-120 days'))`)
    .run(runId, manager.id, manager.username);
  // Backdate the review to force review-due.
  db.prepare(`UPDATE diagnosis_review_revisions SET created_at = datetime('now', '-120 days') WHERE run_id = ?`).run(runId);

  const proposal = db.prepare(`INSERT INTO memory_proposals
    (proposal_id, line_id, run_id, owner_user_id, kind, subject, detail, evidence_json, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, 'experience', '待审压力漂移经验', '压力连续上行时先查供气链路。', '["report.md"]', 'pending', datetime('now'), datetime('now'))`)
    .run(`MP-${randomUUID()}`, lineId, runId, manager.id);
  proposalId = proposal.lastInsertRowid;

  const draft = publication.createAsset({ ...manager, auth_type: 'session' }, lineId, {
    kind: 'experience', title: '待发布草稿', summary: '摘要', content: '待发布的正文内容。', applicability: '稳定工况',
  });
  globalThis.__draftRef = { asset_id: draft.asset_id, version: draft.version };
  globalThis.__runId = runId;
});

after(() => {
  try {
    db.prepare('DELETE FROM memory_proposal_audit WHERE proposal_id = ?').run(proposalId);
    db.prepare('DELETE FROM memory_proposals WHERE line_id IN (?,?)').run(lineId, otherLine);
    db.prepare('DELETE FROM diagnosis_review_revisions WHERE run_id = ?').run(globalThis.__runId);
    db.prepare('DELETE FROM knowledge_publication_audit WHERE asset_id = ?').run(globalThis.__draftRef.asset_id);
    db.prepare('DELETE FROM knowledge_asset_versions WHERE asset_id = ?').run(globalThis.__draftRef.asset_id);
    db.prepare('DELETE FROM knowledge_assets WHERE asset_id = ?').run(globalThis.__draftRef.asset_id);
    db.prepare('DELETE FROM diagnostic_runs WHERE run_id = ?').run(globalThis.__runId);
    db.prepare('DELETE FROM production_line_members WHERE line_id IN (?,?)').run(lineId, otherLine);
    db.prepare('DELETE FROM production_lines WHERE line_id IN (?,?)').run(lineId, otherLine);
    db.prepare('DELETE FROM users WHERE id IN (?,?)').run(manager.id, stranger.id);
  } catch { /* best effort */ }
  db?.close();
  rmSync(work, { recursive: true, force: true });
});

describe('review queue', () => {
  test('aggregates proposals, drafts and due reviews for the line', () => {
    const view = queue.reviewQueue({ ...manager, auth_type: 'session' }, lineId);
    assert.equal(view.line_id, lineId);
    assert.equal(view.counts.memory_proposals, 1);
    assert.equal(view.counts.knowledge_drafts, 1);
    assert.equal(view.counts.review_due, 1);
    const proposal = view.items.find((item) => item.kind === 'memory_proposal');
    assert.equal(proposal.proposal_id.startsWith('MP-'), true);
    assert.deepEqual(proposal.evidence_refs, ['report.md']);
    const due = view.items.find((item) => item.kind === 'review_due');
    assert.match(due.hint, /复核有效期/);
    const draft = view.items.find((item) => item.kind === 'knowledge_draft');
    assert.equal(draft.asset_id, globalThis.__draftRef.asset_id);
  });

  test('a foreign line sees none of it', () => {
    assert.throws(() => queue.reviewQueue({ ...stranger, auth_type: 'session' }, lineId),
      (e) => e.status === 403 || e.status === 404);
  });

  test('lineId is required', () => {
    assert.throws(() => queue.reviewQueue({ ...manager, auth_type: 'session' }, undefined),
      (e) => e.status >= 400);
  });
});
