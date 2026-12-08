// Agent memory proposals — the tool-facing WRITE path of the line-knowledge
// loop, gated by human review.
//
// Agent proposes (memory_propose) → row is pending (NOT retrievable) → a human
// approves → approval writes a normal diagnosis_review_revisions row
// (confirmed + reuse_enabled=1) → memory_search returns it as a human-confirmed
// `local_review`. Rejections and edits are audited. Everything is line-scoped:
// creation needs `run` on the run's line, listing `read`, review `manage`.
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { config, PROJECT_ROOT } from '../../../../config/loader.mjs';
import { db, stmts } from '../db/database.mjs';
import logger from '../utils/logger.mjs';
import { isInside } from '../utils/pathGuard.mjs';
import { resolveRunDir } from './artifact-manifest.service.mjs';
import { requireLineAction } from './production-line.service.mjs';
import { requireRun } from './history.service.mjs';
import { getReview, updateReview } from './human-review.service.mjs';

const STATUSES = new Set(['pending', 'approved', 'rejected']);
const KINDS = new Set(['observation', 'experience']);
const MAX_PER_RUN = 5;
const MAX_SUBJECT = 160;
const MAX_DETAIL = 1600;
const MAX_REFS = 5;
const MAX_REF_LEN = 200;

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const clean = (value, max) => String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

const insertProposal = db.prepare(`INSERT INTO memory_proposals
  (proposal_id, line_id, run_id, owner_user_id, kind, subject, detail, evidence_json, status, created_at, updated_at)
  VALUES (@proposal_id, @line_id, @run_id, @owner_user_id, @kind, @subject, @detail, @evidence_json, 'pending', @created_at, @created_at)`);
const byId = db.prepare('SELECT * FROM memory_proposals WHERE proposal_id = ?');
const byRun = db.prepare('SELECT * FROM memory_proposals WHERE run_id = ? AND (? IS NULL OR status = ?) ORDER BY id');
const byLine = db.prepare('SELECT * FROM memory_proposals WHERE line_id = ? AND (? IS NULL OR status = ?) ORDER BY id DESC LIMIT 200');
const countRun = db.prepare('SELECT COUNT(*) AS n FROM memory_proposals WHERE run_id = ?').pluck();
const editProposal = db.prepare('UPDATE memory_proposals SET subject = ?, detail = ?, updated_at = ? WHERE proposal_id = ? AND status = \'pending\'');
const markReviewed = db.prepare(`UPDATE memory_proposals
  SET status = ?, reviewed_by = ?, reviewed_at = ?, review_comment = ?, updated_at = ?
  WHERE proposal_id = ? AND status = 'pending'`);
const insertAudit = db.prepare(`INSERT INTO memory_proposal_audit
  (proposal_id, action, actor_id, actor_username, detail_json, created_at)
  VALUES (?, ?, ?, ?, ?, ?)`);

function audit(proposalId, action, actor, detail = null) {
  try {
    insertAudit.run(proposalId, action, actor?.id ?? null, actor?.username ?? null,
      detail === null ? null : JSON.stringify(detail), new Date().toISOString());
  } catch (err) {
    logger.warn(`Memory proposal audit failed: ${err.message}`, { context: 'MemoryProposal', proposalId });
  }
}

function view(row) {
  if (!row) return null;
  let evidence = [];
  try { evidence = JSON.parse(row.evidence_json || '[]'); } catch { evidence = []; }
  return {
    proposal_id: row.proposal_id,
    line_id: row.line_id,
    run_id: row.run_id,
    owner_user_id: row.owner_user_id,
    kind: row.kind,
    subject: row.subject,
    detail: row.detail,
    evidence_refs: Array.isArray(evidence) ? evidence : [],
    status: row.status,
    created_at: row.created_at,
    updated_at: row.updated_at,
    reviewed_by: row.reviewed_by ?? null,
    reviewed_at: row.reviewed_at ?? null,
    review_comment: row.review_comment ?? null,
  };
}

/** The run's own workspace. Line-bound runs are named `<ts>_iddline_<runId>`. */
export function findRunDirForProposal(run) {
  if (!run) return null;
  if (run.workspace_path) {
    const dir = resolveRunDir(PROJECT_ROOT, run.workspace_path);
    if (dir && existsSync(dir)) return dir;
  }
  const root = join(PROJECT_ROOT, config.data?.workspace_dir || 'workspace/diagnostic-runs');
  let best = null;
  let bestMtime = 0;
  try {
    for (const entry of readdirSync(root)) {
      if (!entry.endsWith(`_iddline_${run.run_id}`)) continue;
      const full = join(root, entry);
      try {
        const stat = statSync(full);
        if (stat.isDirectory() && stat.mtimeMs > bestMtime) { best = full; bestMtime = stat.mtimeMs; }
      } catch { /* skip */ }
    }
  } catch { /* root absent */ }
  return best;
}

export function normalizeEvidenceRefs(refs) {
  if (!Array.isArray(refs) || refs.length === 0 || refs.length > MAX_REFS) {
    fail(400, 'MEMORY_EVIDENCE_INVALID', `evidence_refs must contain 1..${MAX_REFS} run-relative paths`);
  }
  const out = [];
  for (const raw of refs) {
    if (typeof raw !== 'string') fail(400, 'MEMORY_EVIDENCE_INVALID', 'evidence_refs entries must be strings');
    const ref = raw.trim().replace(/\\/g, '/');
    if (!ref || ref.length > MAX_REF_LEN || isAbsolute(ref) || ref.startsWith('/')
        || ref.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
      fail(400, 'MEMORY_EVIDENCE_INVALID', `invalid evidence path: ${raw}`);
    }
    if (!out.includes(ref)) out.push(ref);
  }
  return out;
}

export function validateEvidence(runDir, refs) {
  if (!runDir || !existsSync(runDir)) {
    fail(409, 'MEMORY_RUN_DIR_UNAVAILABLE', '本次 run 的工作目录尚不可用，暂时不能提交记忆提案');
  }
  const root = resolve(runDir);
  const missing = [];
  for (const ref of refs) {
    const abs = resolve(root, ref);
    if (!isInside(root, abs) || !existsSync(abs) || !statSync(abs).isFile()) missing.push(ref);
  }
  if (missing.length) {
    fail(400, 'MEMORY_EVIDENCE_INVALID', `证据文件不存在或越界: ${missing.join(', ')}`);
  }
}

function authorizeLine(actor, lineId, action) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  if (actor.role === 'admin') return;
  requireLineAction(actor, lineId, action);
}

/**
 * Tool-facing create. Host-bound: actor/run come from the attempt, never the model.
 * @param {{ actor: object, run: object, kind?: string, subject: string, detail: string, evidenceRefs: string[] }} input
 */
export const createMemoryProposal = db.transaction(({ actor, run, kind = 'observation', subject, detail, evidenceRefs }) => {
  const current = run?.run_id ? stmts.getRunById.get(run.run_id) : null;
  if (!current) fail(404, 'RUN_NOT_FOUND', '作业不存在');
  if (!current.line_id) fail(409, 'MEMORY_LINE_REQUIRED', '记忆提案只适用于已绑定产线的作业');
  authorizeLine(actor, current.line_id, 'run');

  const type = String(kind || 'observation');
  if (!KINDS.has(type)) fail(400, 'MEMORY_PROPOSAL_INVALID', 'kind must be observation|experience');
  const cleanSubject = clean(subject, MAX_SUBJECT);
  const cleanDetail = clean(detail, MAX_DETAIL);
  if (cleanSubject.length < 2) fail(400, 'MEMORY_PROPOSAL_INVALID', 'subject is too short');
  if (cleanDetail.length < 10) fail(400, 'MEMORY_PROPOSAL_INVALID', 'detail must carry a concrete reusable finding (>=10 chars)');

  const refs = normalizeEvidenceRefs(evidenceRefs);
  validateEvidence(findRunDirForProposal(current), refs);

  if (countRun.get(current.run_id) >= MAX_PER_RUN) {
    fail(429, 'MEMORY_PROPOSAL_LIMIT', `每个 run 最多提交 ${MAX_PER_RUN} 条记忆提案`);
  }
  const now = new Date().toISOString();
  const row = {
    proposal_id: `MP-${randomUUID()}`,
    line_id: current.line_id,
    run_id: current.run_id,
    owner_user_id: actor?.id ?? null,
    kind: type,
    subject: cleanSubject,
    detail: cleanDetail,
    evidence_json: JSON.stringify(refs),
    created_at: now,
  };
  try {
    insertProposal.run(row);
  } catch (err) {
    if (/UNIQUE/i.test(err.message || '') || String(err.code || '').startsWith('SQLITE_CONSTRAINT')) {
      fail(409, 'MEMORY_PROPOSAL_DUPLICATE', '同一 run 内已有相同 subject 的提案');
    }
    throw err;
  }
  audit(row.proposal_id, 'propose', actor, { kind: type, subject: cleanSubject, evidence_refs: refs });
  return view(byId.get(row.proposal_id));
}).immediate;

/** List proposals by run (review UI) or by line (line manager view). */
export function listMemoryProposals(actor, { runId, lineId, status } = {}) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  if (status !== undefined && status !== null && !STATUSES.has(status)) {
    fail(400, 'MEMORY_PROPOSAL_STATUS_INVALID', 'status must be pending|approved|rejected');
  }
  if (runId) {
    const run = requireRun(runId, actor);
    if (run.line_id) authorizeLine(actor, run.line_id, 'read');
    const rows = byRun.all(runId, status ?? null, status ?? null);
    return { items: rows.map(view), total: rows.length, scope: { run_id: runId, line_id: run.line_id ?? null } };
  }
  if (lineId) {
    authorizeLine(actor, lineId, 'read');
    const rows = byLine.all(lineId, status ?? null, status ?? null);
    return { items: rows.map(view), total: rows.length, scope: { line_id: lineId } };
  }
  fail(400, 'MEMORY_SCOPE_REQUIRED', 'runId or lineId is required');
}

function loadPending(proposalId, actor) {
  const row = byId.get(String(proposalId || ''));
  if (!row) fail(404, 'MEMORY_PROPOSAL_NOT_FOUND', '记忆提案不存在');
  authorizeLine(actor, row.line_id, 'manage');
  if (row.status !== 'pending') fail(409, 'MEMORY_PROPOSAL_REVIEWED', '该提案已经处理');
  return row;
}

/** Human edit while pending (subject/detail only; evidence is immutable). */
export const updateMemoryProposal = db.transaction((proposalId, patch, actor) => {
  const row = loadPending(proposalId, actor);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)
      || Object.keys(patch).some((k) => !['subject', 'detail'].includes(k))) {
    fail(400, 'MEMORY_PROPOSAL_PATCH_INVALID', 'only subject/detail can be edited');
  }
  const subject = Object.hasOwn(patch, 'subject') ? clean(patch.subject, MAX_SUBJECT) : row.subject;
  const detail = Object.hasOwn(patch, 'detail') ? clean(patch.detail, MAX_DETAIL) : row.detail;
  if (subject.length < 2 || detail.length < 10) fail(400, 'MEMORY_PROPOSAL_INVALID', 'subject/detail is too short');
  editProposal.run(subject, detail, new Date().toISOString(), row.proposal_id);
  audit(row.proposal_id, 'edit', actor, { subject, detail });
  return view(byId.get(row.proposal_id));
}).immediate;

/**
 * Approve → write a CONFIRMED human-review revision (reuse_enabled), which is
 * the only way the text becomes retrievable through memory_search.
 */
export const approveMemoryProposal = db.transaction((proposalId, { comment, revision } = {}, actor) => {
  const row = loadPending(proposalId, actor);
  const run = requireRun(row.run_id, actor);
  if (run.status !== 'completed' || run.harness === 'mock') {
    fail(409, 'MEMORY_REVIEW_UNAVAILABLE', '只有已完成的非模拟 run 才能确认记忆提案');
  }
  const review = getReview(row.run_id, actor);
  if (revision !== undefined && Number(revision) !== review.revision) {
    fail(409, 'MEMORY_REVIEW_CONFLICT', '人工复核已更新，请重新加载后再确认');
  }
  const addition = row.detail.replace(/\s+/g, ' ').trim();
  const takeaway = (review.takeaway && review.takeaway.includes(addition)
    ? review.takeaway
    : [review.takeaway, addition].filter(Boolean).join('\n')).slice(0, 1500);
  const note = clean(comment, 500) || `人工确认 Agent 记忆提案 ${row.proposal_id}`;
  const updated = updateReview(row.run_id, {
    revision: review.revision,
    status: 'confirmed',
    takeaway,
    comment: note,
    reuse_enabled: true,
  }, actor, 'session');
  const now = new Date().toISOString();
  markReviewed.run('approved', actor?.id ?? null, now, note, now, row.proposal_id);
  audit(row.proposal_id, 'approve', actor, { review_revision: updated.revision, takeaway });
  return { proposal: view(byId.get(row.proposal_id)), review: updated };
}).immediate;

export const rejectMemoryProposal = db.transaction((proposalId, { comment } = {}, actor) => {
  const row = byId.get(String(proposalId || ''));
  if (!row) fail(404, 'MEMORY_PROPOSAL_NOT_FOUND', '记忆提案不存在');
  authorizeLine(actor, row.line_id, 'manage');
  if (row.status !== 'pending') fail(409, 'MEMORY_PROPOSAL_REVIEWED', '该提案已经处理');
  const note = clean(comment, 500) || '人工拒绝';
  const now = new Date().toISOString();
  markReviewed.run('rejected', actor?.id ?? null, now, note, now, row.proposal_id);
  audit(row.proposal_id, 'reject', actor, { comment: note });
  return view(byId.get(row.proposal_id));
}).immediate;

export function listProposalAudit(proposalId, actor) {
  const row = byId.get(String(proposalId || ''));
  if (!row) fail(404, 'MEMORY_PROPOSAL_NOT_FOUND', '记忆提案不存在');
  authorizeLine(actor, row.line_id, 'read');
  return db.prepare('SELECT action, actor_id, actor_username, detail_json, created_at FROM memory_proposal_audit WHERE proposal_id = ? ORDER BY id').all(row.proposal_id);
}
