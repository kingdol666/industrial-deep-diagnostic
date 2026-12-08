// Per-line online schedules.
//
//   GET    /?lineId=            list
//   POST   /                    create (line manage)
//   GET    /:id                 detail
//   PATCH  /:id                 update
//   DELETE /:id                 delete
//   POST   /:id/run-now         execute now (line manage)
//   POST   /:id/pause|resume    enable toggles
//   GET    /:id/runs            execution history
import { Router } from 'express';
import {
  listSchedules, getSchedule, createSchedule, updateSchedule, deleteSchedule,
  setScheduleEnabled, listScheduleRuns, runScheduleNow,
} from '../services/schedule.service.mjs';
import logger from '../utils/logger.mjs';

const router = Router();

function wrap(handler) {
  return async (req, res) => {
    try {
      res.json({ success: true, data: await handler(req) });
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) logger.error(err.stack || err.message, { context: 'Scheduler' });
      res.status(status).json({
        success: false,
        code: err.code || 'SCHEDULE_ERROR',
        error: status >= 500 ? '调度服务异常，请查看后端日志' : err.message,
      });
    }
  };
}

router.get('/', wrap((req) => ({ items: listSchedules(req.user, { lineId: req.query.line_id ?? req.query.lineId }) })));
router.post('/', wrap((req) => createSchedule(req.user, req.body || {})));
router.get('/:id', wrap((req) => getSchedule(req.user, req.params.id)));
router.patch('/:id', wrap((req) => updateSchedule(req.user, req.params.id, req.body || {})));
router.delete('/:id', wrap((req) => deleteSchedule(req.user, req.params.id)));
router.get('/:id/runs', wrap((req) => ({ items: listScheduleRuns(req.user, req.params.id) })));
router.post('/:id/run-now', wrap((req) => runScheduleNow(req.user, req.params.id)));
router.post('/:id/pause', wrap((req) => setScheduleEnabled(req.user, req.params.id, false)));
router.post('/:id/resume', wrap((req) => setScheduleEnabled(req.user, req.params.id, true)));

export default router;
