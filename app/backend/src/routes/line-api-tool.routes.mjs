// Line-API tool management — mounted beside the production-line routes, same
// `/api/lines` prefix:
//
//   GET    /:lineId/api-tools                 read     list (metadata only)
//   POST   /:lineId/api-tools                 manage   create (201) — session only
//   GET    /:lineId/api-tools/cache           read     data-cache usage + policy
//   POST   /:lineId/api-tools/cache/sweep     manage   sweep now (dry_run / before_days)
//   POST   /:lineId/api-tools/preflight       manage   resolve a DRAFT: request, params, policy, cURL — no request sent — session only
//   POST   /:lineId/api-tools/test            manage   real request for a DRAFT { spec, params, range }, lands nothing — session only
//   GET    /:lineId/api-tools/:toolId         read     detail (contract; credentials as env: refs)
//   PATCH  /:lineId/api-tools/:toolId         manage   edit / enable / disable — session only
//   DELETE /:lineId/api-tools/:toolId         manage   delete — session only
//   POST   /:lineId/api-tools/:toolId/preflight  manage   the same pre-flight for a saved tool — session only
//   POST   /:lineId/api-tools/:toolId/test    manage   real request, lands nothing
//   POST   /:lineId/api-tools/:toolId/pull    run      formal pull, lands the dataset
//   GET    /:lineId/api-tools/:toolId/calls   read     recent calls
//
// Writes need a human session (API tokens may read and pull, not reconfigure).
import { Router } from 'express';
import { config } from '../../../../config/loader.mjs';
import { userRateLimit } from '../services/tenancy.mjs';
import * as service from '../services/line-api-tool.service.mjs';
import { isLineApiError } from '../services/line-api/errors.mjs';
import logger from '../utils/logger.mjs';

const router = Router();

const pullLimitCfg = config.security?.data_pull_rate_limit || {};
const pullRateLimit = userRateLimit({
  windowMs: Number(pullLimitCfg.window_ms ?? pullLimitCfg.windowMs ?? 60_000),
  max: Number(pullLimitCfg.max ?? 30),
});

function requireSession(req) {
  if (req.auth_type !== 'session') {
    throw Object.assign(new Error('请使用登录会话配置产线 API 工具'), { status: 403, code: 'HUMAN_SESSION_REQUIRED' });
  }
}

function sendError(res, err, fallbackCode = 'LINE_API_ERROR') {
  const status = err?.status || 500;
  const known = isLineApiError(err);
  if (status >= 500 && !known) {
    logger.error(`[line-api] ${err?.stack || err?.message || err}`, { context: 'LineApi' });
    return res.status(status).json({ success: false, code: err?.code || fallbackCode, error: '产线 API 工具服务异常，请查看后端日志' });
  }
  return res.status(status).json({
    success: false,
    code: err?.code || fallbackCode,
    error: err?.message || '请求无效',
    ...(known ? { retryable: err.retryable, hint: err.hint } : {}),
    ...(err?.details ? { details: err.details } : {}),
  });
}

const wrap = (fn, { status = 200 } = {}) => async (req, res) => {
  try {
    res.status(status).json({ success: true, data: await fn(req) });
  } catch (err) {
    sendError(res, err);
  }
};

const lineOf = (req) => req.params.lineId;

router.get('/:lineId/api-tools', wrap((req) => service.lineTools(req.user, lineOf(req))));
router.get('/:lineId/api-tools/cache', wrap((req) => service.lineCacheSummary(req.user, lineOf(req))));
router.post('/:lineId/api-tools/cache/sweep', wrap((req) => {
  requireSession(req);
  return service.sweepLineCache(req.user, lineOf(req), req.body || {});
}));
router.post('/:lineId/api-tools', wrap((req) => {
  requireSession(req);
  return service.createLineTool(req.user, lineOf(req), req.body || {});
}, { status: 201 }));
// Console test bench on the editor page: works on the definition being edited,
// before it is saved. Literal paths, registered before the `/:toolId` family.
router.post('/:lineId/api-tools/preflight', pullRateLimit, wrap((req) => {
  requireSession(req);
  return service.preflightLineToolDraft(req.user, lineOf(req), req.body || {});
}));
router.post('/:lineId/api-tools/test', pullRateLimit, wrap((req) => {
  requireSession(req);
  return service.testLineToolDraft(req.user, lineOf(req), req.body || {});
}));

router.get('/:lineId/api-tools/:toolId', wrap((req) => service.getLineTool(req.user, lineOf(req), req.params.toolId)));
router.post('/:lineId/api-tools/:toolId/preflight', pullRateLimit, wrap((req) => {
  requireSession(req);
  return service.preflightLineTool(req.user, lineOf(req), req.params.toolId, req.body || {});
}));
router.patch('/:lineId/api-tools/:toolId', wrap((req) => {
  requireSession(req);
  return service.updateLineTool(req.user, lineOf(req), req.params.toolId, req.body || {});
}));
router.delete('/:lineId/api-tools/:toolId', wrap((req) => {
  requireSession(req);
  return service.deleteLineTool(req.user, lineOf(req), req.params.toolId);
}));
router.post('/:lineId/api-tools/:toolId/test', wrap((req) => service.testLineTool(req.user, lineOf(req), req.params.toolId, req.body || {})));
router.post('/:lineId/api-tools/:toolId/pull', pullRateLimit, wrap(
  (req) => service.pullLineTool(req.user, lineOf(req), req.params.toolId, req.body || {}),
  { status: 201 },
));
router.get('/:lineId/api-tools/:toolId/calls', wrap((req) => service.lineToolCalls(req.user, lineOf(req), req.params.toolId, req.query.limit)));

export default router;
