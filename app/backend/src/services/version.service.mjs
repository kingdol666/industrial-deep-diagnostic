// Version registry — the release ledger of this deployment. Every version
// entry is one recorded update with a human-written description of what
// changed; the newest entry is what the UI badge shows. Reading is open to
// every authenticated user; recording a version is an admin action (a release
// is a decision, not a note).
import { db } from '../db/database.mjs';

// Core semver: major.minor.patch, an optional -prerelease suffix.
const VERSION_RE = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;

const rowOf = (row) => row && {
  id: row.id,
  version: row.version,
  title: row.title,
  description: row.description,
  created_by: row.created_by ?? null,
  created_by_name: row.created_by_name ?? null,
  created_at: row.created_at,
};

const selectAll = () => db.prepare(`
  SELECT v.*, u.username AS created_by_name
  FROM system_versions v LEFT JOIN users u ON u.id = v.created_by
  ORDER BY v.id DESC
`).all();

export function listVersions() {
  const rows = selectAll();
  return { versions: rows.map(rowOf), current: rows.length ? rowOf(rows[0]) : null };
}

export function getCurrentVersion() {
  const rows = selectAll();
  return rows.length ? rowOf(rows[0]) : null;
}

function fail(status, code, error) {
  throw Object.assign(new Error(error), { status, code });
}

export function createVersion(actor, input = {}) {
  if (!actor || actor.role !== 'admin') {
    fail(403, 'VERSION_FORBIDDEN', '只有管理员可以登记版本');
  }
  const version = String(input.version ?? '').trim();
  const title = String(input.title ?? '').trim();
  const description = String(input.description ?? '').trim();
  if (!VERSION_RE.test(version)) {
    fail(400, 'VERSION_INVALID', '版本号须是 major.minor.patch（可带 -预发布后缀），例如 4.3.0');
  }
  if (!title || title.length > 120) {
    fail(400, 'VERSION_INVALID', '标题必填且不超过 120 字');
  }
  if (!description || description.length > 4000) {
    fail(400, 'VERSION_INVALID', '版本更新描述必填且不超过 4000 字');
  }
  const exists = db.prepare('SELECT id FROM system_versions WHERE version = ?').get(version);
  if (exists) {
    fail(409, 'VERSION_EXISTS', `版本 ${version} 已登记`);
  }
  const info = db.prepare(
    'INSERT INTO system_versions(version, title, description, created_by) VALUES (?, ?, ?, ?)',
  ).run(version, title, description, actor.id ?? null);
  const row = db.prepare(`
    SELECT v.*, u.username AS created_by_name
    FROM system_versions v LEFT JOIN users u ON u.id = v.created_by
    WHERE v.id = ?
  `).get(info.lastInsertRowid);
  return rowOf(row);
}
