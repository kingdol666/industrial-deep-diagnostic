// Agent memory proposals — human review surface.
//
//   GET    /?run_id=|runId=|line_id=|lineId=&status=   list (session/token)
//   GET    /:id/audit                                  proposal audit trail
//   PATCH  /:id                                        edit subject/detail while pending
//   POST   /:id/approve                                human confirm → review revision → retrievable
//   POST   /:id/reject                                 human reject → never retrievable
//
// Writes require a real human session (API tokens can read, not approve);
// line membership is enforced inside the service.
import { Router } from 'express';
import {
  listMemoryProposals, updateMemoryProposal, approveMemoryProposal, rejectMemoryProposal, listProposalAudit,
} from '../services/memory-proposal.service.mjs';
import logger from '../utils/logger.mjs';

const router = Router();

const wrap = (fn) => (req, res) => {
  try {
    res.json({ success: true, data: fn(req) });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) logger.error(err.stack || err.message, { context: 'MemoryProposal' });
    res.status(status).json({
      success: false,
      code: err.code || 'MEMORY_PROPOSAL_ERROR',
      error: status >= 500 ? '记忆提案服务异常，请查看后端日志' : err.message,
    });
  }
};

function requireSession(req) {
  if (req.auth_type !== 'session') {
    throw Object.assign(new Error('请使用登录会话进行人工确认/编辑'), {
      status: 403, code: 'HUMAN_SESSION_REQUIRED',
    });
  }
}

router.get('/', wrap((req) => listMemoryProposals(req.user, {
  runId: req.query.run_id ?? req.query.runId,
  lineId: req.query.line_id ?? req.query.lineId,
  status: req.query.status,
})));

router.get('/:id/audit', wrap((req) => ({ items: listProposalAudit(req.params.id, req.user) })));

router.patch('/:id', wrap((req) => {
  requireSession(req);
  return updateMemoryProposal(req.params.id, req.body, req.user);
}));

router.post('/:id/approve', wrap((req) => {
  requireSession(req);
  return approveMemoryProposal(req.params.id, req.body || {}, req.user);
}));

router.post('/:id/reject', wrap((req) => {
  requireSession(req);
  return rejectMemoryProposal(req.params.id, req.body || {}, req.user);
}));

export default router;
