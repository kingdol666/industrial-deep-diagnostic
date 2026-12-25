// 值班会话服务 (watchdog plan PR4): the per-line, append-only operations log
// that makes unattended watching auditable.
//
// Three guarantees:
//   1. Full record — `content_json` keeps the complete structured cycle/decision
//      payload; `content_text` is only the human rendering.
//   2. Replay — every compaction appends its own `compaction` entry (input seq
//      range + digest), and each run's digest is snapshotted into the run
//      workspace (`00_input/context/watch_session_digest.json`).
//   3. Budget — the digest injected into the next run is deterministic and
//      bounded (watch-session-compactor); the stats skeleton is never dropped.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { db } from '../db/database.mjs';
import { config, PROJECT_ROOT } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import { requireLineAction } from './production-line.service.mjs';
import { compactSession, DIGEST_VERSION } from './watch-session-compactor.mjs';
import { publishServerEvent } from '../transport/event-bus.mjs';

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const nowIso = () => new Date().toISOString();

// Watch runs are created and triggered immediately, before the engine has a
// workspace. Keep the digest here and flush it from the completion chokepoint
// (`appendCycleFromRun`) once `diagnostic_runs.workspace_path` is known.
const pendingDigests = new Map();

function writeDigestSnapshot(wsRel, digest) {
  const dir = join(PROJECT_ROOT, wsRel, '00_input', 'context');
  mkdirSync(dir, { recursive: true });
  const target = join(dir, 'watch_session_digest.json');
  writeFileSync(target, `${JSON.stringify(digest, null, 2)}\n`, { mode: 0o600 });
  return target;
}

let stmts = null;
function S() {
  if (stmts) return stmts;
  stmts = {
    maxSeq: db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM watch_session_entries WHERE line_id = ?'),
    insert: db.prepare(`INSERT INTO watch_session_entries
      (line_id, seq, kind, refs_json, title, content_json, content_text, digest_snapshot, created_at)
      VALUES (@line_id, @seq, @kind, @refs_json, @title, @content_json, @content_text, @digest_snapshot, @created_at)`),
    byId: db.prepare('SELECT * FROM watch_session_entries WHERE id = ?'),
    all: db.prepare('SELECT * FROM watch_session_entries WHERE line_id = ? ORDER BY seq ASC'),
    page: db.prepare(`SELECT * FROM watch_session_entries WHERE line_id = ?
      ORDER BY seq DESC LIMIT ? OFFSET ?`),
    pageKind: db.prepare(`SELECT * FROM watch_session_entries WHERE line_id = ? AND kind = ?
      ORDER BY seq DESC LIMIT ? OFFSET ?`),
    count: db.prepare('SELECT COUNT(*) AS n FROM watch_session_entries WHERE line_id = ?'),
    policy: db.prepare('SELECT * FROM watch_policies WHERE line_id = ?'),
    run: db.prepare('SELECT * FROM diagnostic_runs WHERE run_id = ?'),
  };
  return stmts;
}

function entryView(row) {
  if (!row) return null;
  return {
    seq: row.seq,
    kind: row.kind,
    title: row.title,
    refs: row.refs_json ? JSON.parse(row.refs_json) : {},
    content: row.content_json ? JSON.parse(row.content_json) : {},
    text: row.content_text,
    digest_snapshot: row.digest_snapshot ? JSON.parse(row.digest_snapshot) : null,
    created_at: row.created_at,
  };
}

/** Append one entry, allocating the per-line seq atomically. */
export function appendEntry({ lineId, kind, title, refs = {}, content = {}, text, digestSnapshot = null }) {
  if (!lineId) throw new Error('appendEntry requires lineId');
  return db.transaction(() => {
    const seq = S().maxSeq.get(lineId).n + 1;
    const info = S().insert.run({
      line_id: lineId,
      seq,
      kind,
      refs_json: JSON.stringify(refs),
      title: String(title ?? '').slice(0, 200),
      content_json: JSON.stringify(content ?? {}),
      content_text: String(text ?? '').slice(0, 4000),
      digest_snapshot: digestSnapshot ? JSON.stringify(digestSnapshot) : null,
      created_at: nowIso(),
    });
    return entryView(S().byId.get(info.lastInsertRowid));
  }).immediate();
}

function budgetsFor(lineId, overrides = {}) {
  const policy = S().policy.get(lineId);
  return {
    maxChars: overrides.maxChars ?? policy?.session_digest_max_chars ?? 1600,
    tailEntries: overrides.tailEntries ?? policy?.session_tail_entries ?? 8,
  };
}

/** Compute the current digest WITHOUT persisting anything. */
export function computeDigest(lineId, overrides = {}) {
  const entries = S().all.all(lineId).map((row) => ({ ...row, content: row.content_json ? JSON.parse(row.content_json) : {} }));
  if (!entries.length) {
    return { digest: null, text: '（暂无值班会话摘要）', input: { from_seq: 0, to_seq: 0, count: 0 }, trimmed: [] };
  }
  return compactSession(entries, budgetsFor(lineId, overrides));
}

/**
 * Pre-cycle compaction (called by the watch runner BEFORE each round): compute
 * the digest and append a `compaction` entry ONLY when new logged entries exist
 * since the last compaction entry (otherwise re-compaction would double the
 * log without new information). Returns the digest to inject.
 */
export function compactBeforeCycle(lineId, overrides = {}) {
  const rows = S().all.all(lineId);
  if (!rows.length) return { digest: null, text: '（暂无值班会话摘要）', input: { from_seq: 0, to_seq: 0, count: 0 }, trimmed: [], compaction_seq: null };
  const lastCompaction = [...rows].reverse().find((row) => row.kind === 'compaction');
  const fresh = rows.filter((row) => !lastCompaction || row.seq > lastCompaction.seq);
  const result = compactSession(
    rows.map((row) => ({ ...row, content: row.content_json ? JSON.parse(row.content_json) : {} })),
    budgetsFor(lineId, overrides),
  );
  if (!fresh.length) return { ...result, compaction_seq: lastCompaction?.seq ?? null };

  const entry = appendEntry({
    lineId,
    kind: 'compaction',
    title: `压缩 #${result.input.from_seq}–#${result.input.to_seq}（${result.input.count} 条 → ${result.text.length} 字符）`,
    refs: {},
    content: {
      digest_version: DIGEST_VERSION,
      input: result.input,
      budget: result.digest?.budget ?? null,
      trimmed: result.trimmed,
    },
    text: result.text,
    digestSnapshot: result.digest,
  });
  return { ...result, compaction_seq: entry.seq };
}

/** Manual compaction (console API): always records a compaction entry. */
export function compactWatchSession(actor, lineId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'manage');
  const result = compactBeforeCycle(lineId);
  publishServerEvent('watch_health', { line_id: lineId, status: 'compacted', compaction_seq: result.compaction_seq });
  return result;
}

export function getWatchSessionDigest(actor, lineId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'read');
  const result = computeDigest(lineId);
  return {
    digest: result.digest,
    text: result.text,
    budget: result.digest?.budget ?? { max_chars: budgetsFor(lineId).maxChars, used_chars: result.text.length, ...budgetsFor(lineId) },
    input: result.input,
  };
}

export function listWatchSession(actor, lineId, { page = 1, pageSize = 50, kind = null } = {}) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  requireLineAction(actor, lineId, 'read');
  const size = Math.min(200, Math.max(1, Number(pageSize) || 50));
  const offset = (Math.max(1, Number(page) || 1) - 1) * size;
  const rows = kind
    ? S().pageKind.all(lineId, String(kind), size, offset)
    : S().page.all(lineId, size, offset);
  return { items: rows.map(entryView), total: S().count.get(lineId).n, page: Number(page) || 1, page_size: size };
}

// ── Completion chokepoint: log one cycle per finished watch run ─────────────

function readJsonIfExists(path) {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, 'utf-8')) : null; } catch { return null; }
}

/**
 * Called from the diagnosis completion chokepoint. Only watch-scene runs are
 * logged (the caller catches everything — a logging failure must never disturb
 * a run's terminal state).
 */
export function appendCycleFromRun(runId) {
  const run = S().run.get(String(runId || ''));
  if (!run || !run.line_id) return null;
  // Flush a digest deferred at run creation now that the workspace exists.
  const pendingDigest = pendingDigests.get(run.run_id);
  if (pendingDigest && run.workspace_path && String(run.workspace_path).startsWith('workspace')) {
    try {
      writeDigestSnapshot(run.workspace_path, pendingDigest);
      pendingDigests.delete(run.run_id);
    } catch (err) {
      logger.warn(`Watch digest snapshot flush failed for ${run.run_id}: ${err.message}`, { context: 'Watch' });
    }
  }
  if (!String(run.scene_name || '').startsWith('watch_')) return null;

  const ws = run.workspace_path ? join(PROJECT_ROOT, run.workspace_path) : null;
  const alert = ws ? readJsonIfExists(join(ws, 'sentinel', 'alert.json')) : null;
  const context = ws
    ? (readJsonIfExists(join(ws, '00_input', 'report_context.json')) ?? readJsonIfExists(join(ws, 'report_context.json')))
    : null;
  const reportExists = Boolean(ws && existsSync(join(ws, 'report.md')));
  const htmlExists = Boolean(ws && existsSync(join(ws, 'sentinel', 'quick_screen_report.html')));

  const alerts = Array.isArray(alert?.alerts) ? alert.alerts : [];
  const byRule = {};
  let critical = 0;
  let high = 0;
  let warn = 0;
  for (const a of alerts) {
    const rule = a.check_type && a.rule_name ? `${a.check_type}:${a.rule_name}` : (a.rule_name || 'unknown');
    byRule[rule] = (byRule[rule] || 0) + 1;
    if (a.severity === 'critical') critical += 1;
    else if (a.severity === 'high') high += 1;
    else if (a.severity === 'warn') warn += 1;
  }
  const window = context?.window ? { from: context.window.from, to: context.window.to } : null;
  const rows = context?.rows ?? alert?.source?.rows ?? null;

  const previousCycles = db.prepare("SELECT COUNT(*) AS n FROM watch_session_entries WHERE line_id = ? AND kind = 'cycle'").get(run.line_id).n;
  const cycleNo = previousCycles + 1;
  const title = `第 ${cycleNo} 轮快筛（${run.run_id}）`;
  const severityText = `${critical ? `${critical} critical / ` : ''}${high} high / ${warn} warn`;
  const summary = `窗口 ${window?.from ?? '-'}..${window?.to ?? '-'}，告警 ${severityText}${alerts.length ? `（${Object.entries(byRule).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([r, n]) => `${r}×${n}`).join(', ')}）` : '（无）'}`;
  const entry = appendEntry({
    lineId: run.line_id,
    kind: 'cycle',
    title,
    refs: { run_id: run.run_id, report_path: run.report_path ?? null },
    content: {
      run_id: run.run_id,
      status: run.status,
      window,
      rows,
      alerts: { total: alerts.length, critical, high, warn, by_rule: byRule },
      artifacts: {
        alert: alert ? 'sentinel/alert.json' : null,
        quick_screen_html: htmlExists ? 'sentinel/quick_screen_report.html' : null,
        report: reportExists ? 'report.md' : null,
      },
      error: run.error_message || null,
    },
    text: `${title}：${summary}${run.status !== 'completed' ? `（终态 ${run.status}）` : ''}`,
  });
  publishServerEvent('watch_session_entry', { line_id: run.line_id, seq: entry.seq, kind: entry.kind, title: entry.title });
  logger.info(`Watch session cycle logged: line=${run.line_id} seq=${entry.seq} run=${run.run_id}`, { context: 'Watch' });
  return entry;
}

/** Best-effort: snapshot the injected digest next to the run (audit trail). */
export function snapshotDigestForRun(runId, digest) {
  if (!digest) return null;
  const id = String(runId || '');
  try {
    const run = S().run.get(id);
    const ws = run?.workspace_path;
    if (ws && String(ws).startsWith('workspace')) return writeDigestSnapshot(ws, digest);
    if (id) {
      if (pendingDigests.size > 200) pendingDigests.delete(pendingDigests.keys().next().value);
      pendingDigests.set(id, digest);
    }
    return null;
  } catch (err) {
    logger.warn(`Watch digest snapshot failed for ${runId}: ${err.message}`, { context: 'Watch' });
    return null;
  }
}
