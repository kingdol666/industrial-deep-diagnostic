// Per-line watch policies (watchdog plan PR2).
//
//   GET  /lines/:lineId/watch/policy      read (line read; null when unset)
//   PUT  /lines/:lineId/watch/policy      upsert (line manage) — full or partial
//   POST /lines/:lineId/watch/enable      materialise/refresh the watch schedule
//   POST /lines/:lineId/watch/disable     disarm (policy row is kept)
//   POST /lines/:lineId/watch/run-now     immediate cycle (501 until PR3)
//   GET  /lines/:lineId/watch/overview    policy + schedule + health snapshot
import { Router } from 'express';
import {
  getWatchPolicy, upsertWatchPolicy, enableWatch, disableWatch, watchOverview, watchRunNow, watchSummary,
} from '../services/watch-policy.service.mjs';
import { listWatchSession, getWatchSessionDigest, compactWatchSession } from '../services/watch-session.service.mjs';
import { isLineApiError } from '../services/line-api/errors.mjs';
import { listIncidents, getIncident, incidentForRun, closeIncident } from '../services/dispatch.service.mjs';
import { replayIncidentDispatch } from '../services/dispatch-executor.service.mjs';
import { createChannel, listChannels, updateChannel, deleteChannel, testChannel } from '../services/notify.service.mjs';
import logger from '../utils/logger.mjs';

const router = Router();

function wrap(handler) {
  return async (req, res) => {
    try {
      res.json({ success: true, data: await handler(req) });
    } catch (err) {
      const status = err.status || 500;
      // Typed engine failures (a line-API pull inside a run-now cycle) keep
      // their code / retryable / hint so the operator can self-correct.
      if (isLineApiError(err)) {
        return res.status(status).json({
          success: false, code: err.code, error: err.message,
          retryable: err.retryable, hint: err.hint,
          ...(err.details ? { details: err.details } : {}),
        });
      }
      if (status >= 500) logger.error(err.stack || err.message, { context: 'Watch' });
      res.status(status).json({
        success: false,
        code: err.code || 'WATCH_ERROR',
        error: status >= 500 ? '值守服务异常，请查看后端日志' : err.message,
      });
    }
  };
}

router.get('/lines/:lineId/watch/policy', wrap((req) => ({ policy: getWatchPolicy(req.user, req.params.lineId) })));
router.put('/lines/:lineId/watch/policy', wrap((req) => ({ policy: upsertWatchPolicy(req.user, req.params.lineId, req.body || {}) })));
router.post('/lines/:lineId/watch/enable', wrap((req) => enableWatch(req.user, req.params.lineId)));
router.post('/lines/:lineId/watch/disable', wrap((req) => disableWatch(req.user, req.params.lineId)));
router.post('/lines/:lineId/watch/run-now', wrap((req) => watchRunNow(req.user, req.params.lineId)));
router.get('/lines/:lineId/watch/overview', wrap((req) => watchOverview(req.user, req.params.lineId)));

// 值班会话 (PR4): append-only operations log + budgeted digest.
router.get('/lines/:lineId/watch/session', wrap((req) => listWatchSession(req.user, req.params.lineId, {
  page: req.query.page, pageSize: req.query.page_size ?? req.query.pageSize, kind: req.query.kind,
})));
router.get('/lines/:lineId/watch/session/digest', wrap((req) => getWatchSessionDigest(req.user, req.params.lineId)));
router.post('/lines/:lineId/watch/session/compact', wrap((req) => compactWatchSession(req.user, req.params.lineId)));

// Incidents (PR5): durable alert signatures + their routing decisions.
router.get('/lines/:lineId/watch/incidents', wrap((req) => ({ items: listIncidents(req.user, req.params.lineId, {
  status: req.query.status ?? null,
}) })));
router.get('/watch/summary', wrap((req) => watchSummary(req.user)));
router.get('/incidents/by-run/:runId', wrap((req) => ({ incident: incidentForRun(req.user, req.params.runId) })));
router.get('/incidents/:id', wrap((req) => getIncident(req.user, req.params.id)));
router.post('/incidents/:id/close', wrap((req) => closeIncident(req.user, req.params.id, { comment: req.body?.comment ?? null })));
router.post('/incidents/:id/dispatch-now', wrap((req) => replayIncidentDispatch(req.user, req.params.id)));

// Notification channels (PR9): line-scoped webhooks, HMAC-signed, retried.
router.get('/lines/:lineId/watch/notify', wrap((req) => ({ items: listChannels(req.user, req.params.lineId) })));
router.post('/lines/:lineId/watch/notify', wrap((req) => createChannel(req.user, {
  lineId: req.params.lineId, url: req.body?.url, secret: req.body?.secret,
  events: req.body?.events, enabled: req.body?.enabled,
})));
router.patch('/lines/:lineId/watch/notify/:channelId', wrap((req) => updateChannel(req.user, req.params.channelId, req.body || {})));
router.delete('/lines/:lineId/watch/notify/:channelId', wrap((req) => deleteChannel(req.user, req.params.channelId)));
router.post('/lines/:lineId/watch/notify/:channelId/test', wrap((req) => testChannel(req.user, req.params.channelId)));

export default router;
