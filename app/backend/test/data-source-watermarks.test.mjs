// Incremental pull watermarks (watchdog PR1): per (source, line) cursor,
// `from` injection, advance-only-on-success, honest duplicate detection.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { config, PROJECT_ROOT } from '../../../config/loader.mjs';
import { db, stmts } from '../src/db/database.mjs';
import { dbWatermarkStore, getWatermark, pullDataSource } from '../src/services/data-source.service.mjs';

const TEST_DATA_DIR = `.tmp-data-source-wm-${process.pid}`;
const previousDataDir = config.data.dir;
const previousIntegrations = config.integrations;
config.data.dir = TEST_DATA_DIR;
mkdirSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true });

const LINE = '7d5a0002-0000-4000-8000-000000000002';
const user = { id: 900002, role: 'user' };
// A line-bound source requires `run` on its line (line-api plan PR2). Seed the
// test user, a dedicated line and the membership; remove them when the file ends.
db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?, 'wm-test-user', 'x', 'user')").run(user.id);
db.prepare('INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?, ?, ?)').run(LINE, 'wm-test-line', user.id);
db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?, ?, 'run')").run(LINE, user.id);
test.after(() => {
  try {
    db.prepare('DELETE FROM production_line_members WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_lines WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  } catch { /* best effort */ }
});
const folders = new Set();
const wmKeys = new Set();
function cleanup(t) {
  config.data.dir = TEST_DATA_DIR;
  t.after(() => {
    for (const name of folders) {
      try { stmts.deleteFolder.run(name); } catch { /* ignore */ }
    }
    for (const [sourceId, lineId] of wmKeys) {
      try { db.prepare('DELETE FROM source_watermarks WHERE source_id = ? AND line_id = ?').run(sourceId, lineId); } catch { /* ignore */ }
    }
    rmSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true, force: true });
    config.data.dir = previousDataDir;
    config.integrations = previousIntegrations;
  });
}

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

const pull = (args) => pullDataSource({ ...args, urlGuard: async () => {} });

/** In-memory watermark store mirroring the DB contract. */
function memoryStore(initial = null) {
  const state = { row: initial, advances: 0 };
  return {
    state,
    get: async () => state.row,
    advance: async (sourceId, lineId, { lastTs, sha256, at }) => {
      state.advances += 1;
      state.row = { source_id: sourceId, line_id: lineId, last_ts: lastTs, last_sha256: sha256, updated_at: at };
      return state.row;
    },
  };
}

function csvRows(timestamps) {
  const header = 'timestamp,temp_C,pressure_bar\n';
  return header + timestamps.map((ts, i) => `${ts},${(180 + i / 10).toFixed(1)},${(4.2 - i / 100).toFixed(2)}`).join('\n') + '\n';
}

const FULL = csvRows([
  '2026-12-01T00:00:00Z', '2026-12-01T00:01:00Z',
  '2026-12-01T00:02:00Z', '2026-12-01T00:03:00.000Z',
]);

function sourceConfig(url) {
  return {
    wmline: {
      url: `${url}/export`, method: 'GET', format: 'csv',
      sample_interval_s: 60, min_rows: 2,
      default_line_id: LINE,
    },
  };
}

test('first incremental pull: full window, watermark advances to window end, auto filename has the interval', async (t) => {
  cleanup(t);
  let seenFrom = null;
  const { server, url } = await listen((req, res) => {
    seenFrom = new URL(req.url, 'http://x').searchParams.get('from');
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(FULL);
  });
  t.after(() => server.close());
  config.integrations = { data_sources: sourceConfig(url) };
  const store = memoryStore(null);

  const out = await pull({ user, sourceId: 'wmline', incremental: true, watermarkStore: store });
  folders.add(out.folder);
  wmKeys.add(['wmline', LINE]);

  assert.equal(seenFrom, null, 'first run sends no from cursor');
  assert.equal(out.incremental.first_run, true);
  assert.equal(out.incremental.previous_last_ts, null);
  assert.equal(out.incremental.advanced, true);
  assert.equal(out.incremental.last_ts, '2026-12-01T00:03:00.000Z');
  assert.equal(store.state.row.last_ts, '2026-12-01T00:03:00.000Z');
  assert.equal(store.state.advances, 1);
  assert.match(out.filename, /^wmline-\d+T\d+Z?_\d+T\d+Z?\.csv$/);
  assert.ok(existsSync(join(PROJECT_ROOT, out.data_path)));
});

test('second incremental pull sends from=last end, only new rows, advances cursor', async (t) => {
  cleanup(t);
  let seenFrom = null;
  const { server, url } = await listen((req, res) => {
    const from = new URL(req.url, 'http://x').searchParams.get('from');
    seenFrom = from;
    const rows = from
      ? ['2026-12-01T00:04:00Z', '2026-12-01T00:05:00.000Z']
      : ['2026-12-01T00:00:00Z', '2026-12-01T00:01:00Z', '2026-12-01T00:02:00Z', '2026-12-01T00:03:00.000Z'];
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(csvRows(rows));
  });
  t.after(() => server.close());
  config.integrations = { data_sources: sourceConfig(url) };
  const store = memoryStore({ source_id: 'wmline', line_id: LINE, last_ts: '2026-12-01T00:03:00.000Z', last_sha256: 'x' });

  const out = await pull({ user, sourceId: 'wmline', incremental: true, watermarkStore: store });
  folders.add(out.folder);
  wmKeys.add(['wmline', LINE]);

  assert.equal(seenFrom, '2026-12-01T00:03:00.000Z');
  assert.equal(out.validation.rows, 2);
  assert.equal(out.incremental.previous_last_ts, '2026-12-01T00:03:00.000Z');
  assert.equal(out.incremental.new_rows, 2);
  assert.equal(out.incremental.duplicate, false);
  assert.equal(out.incremental.advanced, true);
  assert.equal(store.state.row.last_ts, '2026-12-01T00:05:00.000Z');
});

test('a failed pull never advances the watermark', async (t) => {
  cleanup(t);
  const { server, url } = await listen((req, res) => {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('boom');
  });
  t.after(() => server.close());
  config.integrations = { data_sources: sourceConfig(url) };
  const store = memoryStore({ source_id: 'wmline', line_id: LINE, last_ts: '2026-12-01T00:03:00.000Z', last_sha256: 'x' });

  await assert.rejects(
    () => pull({ user, sourceId: 'wmline', incremental: true, watermarkStore: store }),
    (err) => err.code === 'DATA_SOURCE_FETCH_FAILED',
  );
  assert.equal(store.state.advances, 0);
  assert.equal(store.state.row.last_ts, '2026-12-01T00:03:00.000Z');
});

test('duplicate window (source ignores from): staged but no advance, new_rows 0', async (t) => {
  cleanup(t);
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(FULL);
  });
  t.after(() => server.close());
  config.integrations = { data_sources: sourceConfig(url) };
  const store = memoryStore({ source_id: 'wmline', line_id: LINE, last_ts: '2026-12-01T00:03:00.000Z', last_sha256: 'x' });

  const out = await pull({ user, sourceId: 'wmline', incremental: true, watermarkStore: store });
  folders.add(out.folder);
  wmKeys.add(['wmline', LINE]);

  // The server ignored from= and returned the identical window.
  assert.equal(out.incremental.duplicate, true);
  assert.equal(out.incremental.new_rows, 0);
  assert.equal(out.incremental.advanced, false);
  assert.equal(store.state.advances, 0);
  assert.equal(store.state.row.last_ts, '2026-12-01T00:03:00.000Z');
  assert.ok(existsSync(join(PROJECT_ROOT, out.data_path)), 'duplicate still stages a consistent path');
});

test('an explicit from param wins over the stored watermark', async (t) => {
  cleanup(t);
  let seenFrom = null;
  const { server, url } = await listen((req, res) => {
    seenFrom = new URL(req.url, 'http://x').searchParams.get('from');
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(csvRows(['2026-12-01T00:10:00Z', '2026-12-01T00:11:00.000Z']));
  });
  t.after(() => server.close());
  config.integrations = { data_sources: sourceConfig(url) };
  const store = memoryStore({ source_id: 'wmline', line_id: LINE, last_ts: '2026-12-01T00:03:00.000Z', last_sha256: 'x' });

  const out = await pull({
    user, sourceId: 'wmline', incremental: true, watermarkStore: store,
    params: { from: '2026-12-01T00:10:00Z' },
  });
  folders.add(out.folder);
  wmKeys.add(['wmline', LINE]);

  assert.equal(seenFrom, '2026-12-01T00:10:00Z');
  assert.equal(out.incremental.requested_from, '2026-12-01T00:10:00Z');
  assert.equal(store.state.row.last_ts, '2026-12-01T00:11:00.000Z');
});

test('incremental without a line key fails before any network access', async () => {
  config.integrations = { data_sources: { noline: { url: 'https://example.invalid/x', format: 'csv' } } };
  await assert.rejects(
    () => pull({ user, sourceId: 'noline', incremental: true }),
    (err) => err.status === 400 && err.code === 'DATA_SOURCE_LINE_REQUIRED',
  );
});

test('non-incremental pull never touches the watermark store and omits the field', async (t) => {
  cleanup(t);
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(FULL);
  });
  t.after(() => server.close());
  config.integrations = { data_sources: sourceConfig(url) };
  const store = {
    get: async () => { throw new Error('watermark read must not happen'); },
    advance: async () => { throw new Error('watermark write must not happen'); },
  };

  const out = await pull({ user, sourceId: 'wmline', watermarkStore: store });
  folders.add(out.folder);
  assert.equal(Object.hasOwn(out, 'incremental'), false);
});

test('DB-backed watermark store: v14 table round-trips through the default store', async (t) => {
  cleanup(t);
  const { server, url } = await listen((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/csv' });
    res.end(FULL);
  });
  t.after(() => server.close());
  config.integrations = { data_sources: sourceConfig(url) };

  const out = await pull({ user, sourceId: 'wmline', incremental: true });
  folders.add(out.folder);
  wmKeys.add(['wmline', LINE]);

  const row = getWatermark('wmline', LINE);
  assert.ok(row, 'watermark row persisted');
  assert.equal(row.last_ts, '2026-12-01T00:03:00.000Z');
  assert.equal(row.last_sha256, out.sha256);

  // The public store delegates to the same row.
  const store = dbWatermarkStore();
  const fetched = await store.get('wmline', LINE);
  assert.equal(fetched.last_ts, '2026-12-01T00:03:00.000Z');
});
