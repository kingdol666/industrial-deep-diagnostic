// HITL review queue — line-scoped aggregation.
//   GET /api/reviews/queue?lineId=
import { Router } from 'express';
import { reviewQueue } from '../services/review-queue.service.mjs';
import logger from '../utils/logger.mjs';

const router = Router();

router.get('/reviews/queue', (req, res) => {
  try {
    const lineId = req.query.line_id ?? req.query.lineId;
    res.json({ success: true, data: reviewQueue(req.user, lineId) });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) logger.error(err.stack || err.message, { context: 'ReviewQueue' });
    res.status(status).json({ success: false, code: err.code || 'REVIEW_QUEUE_ERROR', error: err.message });
  }
});

export default router;
