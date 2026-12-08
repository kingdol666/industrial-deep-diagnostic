// Review promote (→ experience asset draft) + ontology scene ownership/copy.
//
//   POST /lines/:lineId/memory/:runId/promote      confirmed review → experience draft
//   POST /lines/:lineId/ontology/:scene/copy       store scene → target line namespace
//   GET  /lines/:lineId/ontology/scenes            scene ownership list
//
// Writes require a real human session plus line `manage`.
import { Router } from 'express';
import { db } from '../db/database.mjs';
import { promoteReviewToAsset, registerSceneLine, listLineScenes } from '../services/knowledge-promote.service.mjs';
import * as ontologyService from '../services/ontology.service.mjs';
import { requireLineAction } from '../services/production-line.service.mjs';
import logger from '../utils/logger.mjs';

const router = Router();

const wrap = (fn) => async (req, res) => {
  try {
    res.json({ success: true, data: await fn(req) });
  } catch (err) {
    const status = err.status || 500;
    if (status >= 500) logger.error(err.stack || err.message, { context: 'Promote' });
    res.status(status).json({
      success: false,
      code: err.code || 'PROMOTE_ERROR',
      error: status >= 500 ? '知识提升服务异常，请查看后端日志' : err.message,
    });
  }
};

function requireSession(req) {
  if (req.auth_type !== 'session') {
    throw Object.assign(new Error('知识提升/复制需要登录会话'), { status: 403, code: 'HUMAN_SESSION_REQUIRED' });
  }
}

router.post('/lines/:lineId/memory/:runId/promote', wrap((req) => {
  requireSession(req);
  return promoteReviewToAsset(req.user, { lineId: req.params.lineId, runId: req.params.runId }, req.body || {});
}));

router.get('/lines/:lineId/ontology/scenes', wrap((req) => ({
  items: listLineScenes(req.user, req.params.lineId),
})));

router.post('/lines/:lineId/ontology/:scene/copy', wrap((req) => {
  requireSession(req);
  requireLineAction(req.user, req.params.lineId, 'manage');
  const version = Number(req.body?.version) > 0 ? Number(req.body.version) : null;
  if (!version) throw Object.assign(new Error('body.version 必填（正整数）'), { status: 400, code: 'ONTOLOGY_VERSION_REQUIRED' });
  const sceneKey = String(req.params.scene || '');
  // Visibility: the caller's line must own the source scene, or the scene is
  // unowned (legacy). Owned-by-another-line scenes are refused.
  const owner = db.prepare('SELECT line_id FROM ontology_scene_lines WHERE scene_key = ?').get(sceneKey)?.line_id ?? null;
  if (owner && owner !== req.params.lineId) {
    throw Object.assign(new Error('场景归属其他产线；请先由归属产线共享/授权'), { status: 403, code: 'ONTOLOGY_SCENE_FOREIGN' });
  }
  const target = `${sceneKey}.line-${req.params.lineId.replace(/[^a-z0-9]/gi, '').slice(0, 12)}.${Date.now().toString(36)}`;
  const cloned = ontologyService.cloneAsset({
    sceneKey, version, targetScene: target,
    title: req.body?.title || `${sceneKey} (复制)`,
    tags: Array.isArray(req.body?.tags) ? req.body.tags : [],
  });
  registerSceneLine(req.user, target, req.params.lineId, 'copy');
  return { scene_key: target, source_scene: sceneKey, source_version: version, cloned };
}));

export default router;
