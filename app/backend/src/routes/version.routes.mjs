// Version registry routes — mounted at /api/versions:
//   GET  /   any authenticated user: the ledger, newest first, plus the current entry
//   POST /   admin only: record a release { version, title, description }
import { Router } from 'express';
import * as service from '../services/version.service.mjs';

const router = Router();

function requireAdmin(req) {
  if (!req.user || req.user.role !== 'admin') {
    throw Object.assign(new Error('只有管理员可以登记版本'), { status: 403, code: 'VERSION_FORBIDDEN' });
  }
}

router.get('/', (req, res) => {
  res.json({ success: true, data: service.listVersions() });
});

router.post('/', (req, res) => {
  try {
    requireAdmin(req);
    res.status(201).json({ success: true, data: service.createVersion(req.user, req.body || {}) });
  } catch (err) {
    res.status(err.status || 500).json({ success: false, code: err.code || 'VERSION_ERROR', error: err.message });
  }
});

export default router;
