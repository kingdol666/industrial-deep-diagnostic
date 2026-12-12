// HITL review queue — one line-scoped surface for everything a line engineer
// must act on:
//   - pending agent memory proposals (memory_proposals)
//   - confirmed reviews past the review-due horizon (re-check prompting)
//   - knowledge drafts awaiting publish (this line)
//
// Read-time computation only; nothing here mutates state. Access: line
// `read` to view, actions stay on their own endpoints (manage).
import { db } from '../db/database.mjs';
import { requireLineAction } from './production-line.service.mjs';

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const REVIEW_DUE_DAYS = Number(process.env.IDD_REVIEW_DUE_DAYS) > 0 ? Number(process.env.IDD_REVIEW_DUE_DAYS) : 90;
const DAY_MS = 86_400_000;

const pendingProposals = db.prepare(`SELECT proposal_id, run_id, kind, subject, detail, evidence_json,
    owner_user_id, created_at FROM memory_proposals WHERE line_id = ? AND status = 'pending'
  ORDER BY created_at ASC LIMIT 200`);
const confirmedReviews = db.prepare(`SELECT h.run_id, h.revision, h.status, h.takeaway, h.created_at,
    r.completed_at, r.scene_name FROM diagnosis_review_revisions h
  JOIN diagnostic_runs r ON r.run_id = h.run_id
  JOIN memory_proposals mp ON mp.run_id = h.run_id
  WHERE mp.line_id = ? AND h.status = 'confirmed' AND h.reuse_enabled = 1
    AND h.revision = (SELECT MAX(v.revision) FROM diagnosis_review_revisions v WHERE v.run_id = h.run_id)
  ORDER BY h.created_at ASC LIMIT 200`);
const draftAssets = db.prepare(`SELECT a.asset_id, v.version, v.title, a.kind, v.created_at
  FROM knowledge_assets a JOIN knowledge_asset_versions v USING (asset_id)
  WHERE a.line_id = ? AND v.state = 'draft' ORDER BY v.created_at ASC LIMIT 200`);
// Watchdog incidents (PR9): open/analyzing/advised incidents surface in the
// same HITL queue — one place the line engineer looks each shift.
const activeIncidents = db.prepare(`SELECT incident_id, title, status, severity_peak, windows_detected,
    first_seen_at, last_seen_at FROM incidents
  WHERE line_id = ? AND status IN ('open','analyzing','advised')
  ORDER BY last_seen_at DESC LIMIT 200`);

function dueReviews(lineId) {
  const cutoff = Date.now() - REVIEW_DUE_DAYS * DAY_MS;
  return confirmedReviews.all(lineId)
    .filter((row) => Date.parse(`${String(row.created_at).replace(' ', 'T')}Z`) < cutoff)
    .map((row) => ({
      kind: 'review_due',
      run_id: row.run_id,
      revision: row.revision,
      scene: row.scene_name,
      takeaway: row.takeaway,
      reviewed_at: row.created_at,
      due_after_days: REVIEW_DUE_DAYS,
      hint: '经验已超过复核有效期，请重新确认或关闭复用',
    }));
}

/** Aggregated HITL queue for one production line. */
export function reviewQueue(actor, lineId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'read');
  const proposals = pendingProposals.all(lineId).map((row) => {
    let evidence = [];
    try { evidence = JSON.parse(row.evidence_json || '[]'); } catch { evidence = []; }
    return {
      kind: 'memory_proposal',
      proposal_id: row.proposal_id,
      run_id: row.run_id,
      subject: row.subject,
      detail: row.detail,
      kind_of: row.kind,
      evidence_refs: Array.isArray(evidence) ? evidence : [],
      created_at: row.created_at,
    };
  });
  const drafts = draftAssets.all(lineId).map((row) => ({
    kind: 'knowledge_draft',
    asset_id: row.asset_id,
    version: row.version,
    title: row.title,
    asset_kind: row.kind,
    created_at: row.created_at,
    hint: '草稿待发布或复制给其他产线',
  }));
  const incidents = activeIncidents.all(lineId).map((row) => ({
    kind: 'incident',
    incident_id: row.incident_id,
    title: row.title,
    status: row.status,
    severity_peak: row.severity_peak,
    windows_detected: row.windows_detected,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
    hint: '值守事故处理中，复核派单结论或关闭',
  }));
  const items = [...proposals, ...drafts, ...dueReviews(lineId), ...incidents];
  return {
    line_id: lineId,
    review_due_days: REVIEW_DUE_DAYS,
    counts: {
      memory_proposals: proposals.length,
      knowledge_drafts: drafts.length,
      review_due: items.filter((item) => item.kind === 'review_due').length,
      incidents: incidents.length,
    },
    items,
  };
}
