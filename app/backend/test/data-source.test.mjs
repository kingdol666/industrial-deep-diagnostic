// Server-side line-data pull: configured sources only, capped, CSV-only,
// staged under DATA_DIR with a folder owned by the calling user.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { config, PROJECT_ROOT } from '../../../config/loader.mjs';
import { db, stmts } from '../src/db/database.mjs';
import { listDataSources, pullDataSource } from '../src/services/data-source.service.mjs';

const TEST_DATA_DIR = `.tmp-data-source-${process.pid}`;
const previousDataDir = config.data.dir;
const previousIntegrations = config.integrations;
config.data.dir = TEST_DATA_DIR;
mkdirSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true });

const user = { id: 900001, role: 'user' };
// A line-bound source requires `run` on its line (line-api plan PR2). Seed the
// test user, a dedicated line and the membership; remove them when the file ends.
const LINE = '7d5a0001-0000-4000-8000-000000000001';
db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?, 'ds-test-user', 'x', 'user')").run(user.id);
db.prepare('INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?, ? , ?)').run(LINE, 'ds-test-line', user.id);
db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?, ?, 'run')").run(LINE, user.id);
test.after(() => {
  try {
    db.prepare('DELETE FROM production_line_members WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_lines WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  } catch { /* best effort */ }
});
const folders = new Set();
function cleanup(t) {
  config.data.dir = TEST_DATA_DIR;
  t.after(() => {
    for (const name of folders) {
      try { stmts.deleteFolder.run(name); } catch { /* ignore */ }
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

// The production guard rejects loopback; tests inject a no-op guard and keep
// the SSRF validator itself covered by dataset-spec.test.mjs.
const pull = (args) => pullDataSource({ ...args, urlGuard: async () => {} });

const CSV = 'timestamp,temp_C,pressure_bar\n2026-12-01T00:00:00Z,180.1,4.21\n2026-12-01T00:01:00Z,180.3,4.20\n';

test('GET source: params → query, CSV staged with sha256 and an owned folder', async (t) => {
  cleanup(t);
  let seenUrl = null;
  let seenAuth = null;
  const { server, url } = await listen((req, res) => {
    seenUrl = new URL(req.url, 'http://x');
    seenAuth = req.headers.authorization;
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
    res.end(CSV);
  });
  t.after(() => server.close());
  config.integrations = {
    data_sources: {
      linea: {
        url: `${url}/export`, method: 'GET', format: 'csv',
        headers: { Authorization: 'Bearer test-token' },
        max_bytes: 1024 * 1024,
        min_rows: 2,
        default_line_id: LINE,
        default_intent: 'quick-screen',
      },
    },
  };

  const out = await pull({
    user, sourceId: 'linea',
    params: { from: '2026-12-01', to: '2026-12-02', lines: 2 },
    filename: 'linea-window.csv',
  });
  folders.add(out.folder);
  assert.equal(seenUrl.pathname, '/export');
  assert.equal(seenUrl.searchParams.get('from'), '2026-12-01');
  assert.equal(seenUrl.searchParams.get('lines'), '2');
  assert.equal(seenAuth, 'Bearer test-token');
  assert.equal(out.data_path, `${TEST_DATA_DIR}/ingest-linea-u900001/linea-window.csv`);
  assert.equal(out.bytes, Buffer.byteLength(CSV));
  assert.equal(out.sha256, createHash('sha256').update(CSV).digest('hex'));
  assert.equal(out.default_line_id, LINE);
  assert.equal(out.default_intent, 'quick-screen');
  const staged = join(PROJECT_ROOT, out.data_path);
  assert.ok(existsSync(staged));
  assert.equal(readFileSync(staged, 'utf8'), CSV);
  const folderRow = stmts.getFolderByName.get(out.folder);
  assert.ok(folderRow, 'folder row is registered');
  assert.equal(Number(folderRow.owner_user_id), user.id);
  assert.equal(JSON.stringify(listDataSources()).includes('test-token'), false, 'list must not leak headers');
});

test('POST source sends params as a JSON body', async (t) => {
  cleanup(t);
  let body = null;
  const { server, url } = await listen((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      body = raw;
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(CSV);
    });
  });
  t.after(() => server.close());
  config.integrations = { data_sources: { postline: { url: `${url}/q`, method: 'POST' } } };
  const out = await pull({ user, sourceId: 'postline', params: { batch: 7 } });
  folders.add(out.folder);
  assert.deepEqual(JSON.parse(body), { batch: 7 });
  assert.ok(out.data_path.endsWith('.csv'));
});

test('unknown/disabled/malformed sources fail before any network access', async (t) => {
  cleanup(t);
  config.integrations = {
    data_sources: {
      off: { url: 'https://example.invalid/x', enabled: false },
      bad: { url: 'file:///etc/passwd' },
    },
  };
  await assert.rejects(() => pull({ user, sourceId: 'nope' }), (e) => e.status === 404 && e.code === 'DATA_SOURCE_UNKNOWN');
  await assert.rejects(() => pull({ user, sourceId: 'off' }), (e) => e.status === 403 && e.code === 'DATA_SOURCE_DISABLED');
  await assert.rejects(() => pull({ user, sourceId: 'bad' }), (e) => e.status === 500 && e.code === 'DATA_SOURCE_CONFIG_INVALID');
  await assert.rejects(() => pull({ user, sourceId: '../x' }), (e) => e.status === 400 && e.code === 'DATA_SOURCE_ID_INVALID');
});

test('oversize and non-CSV bodies are rejected; the partial file never appears', async (t) => {
  cleanup(t);
  const { server, url } = await listen((req, res) => {
    if (req.url === '/html') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<html>login</html>');
    } else if (req.url === '/html-as-text') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('<!doctype html><html>nope</html>');
    } else {
      res.writeHead(200, { 'Content-Type': 'text/csv' });
      res.end('x'.repeat(4096));
    }
  });
  t.after(() => server.close());
  config.integrations = {
    data_sources: {
      small: { url: `${url}/big`, max_bytes: 1024 },
      html: { url: `${url}/html` },
      htmltext: { url: `${url}/html-as-text` },
    },
  };
  await assert.rejects(() => pull({ user, sourceId: 'small' }), (e) => e.status === 413 && e.code === 'DATA_SOURCE_TOO_LARGE');
  await assert.rejects(() => pull({ user, sourceId: 'html' }), (e) => e.status === 415 && e.code === 'DATA_SOURCE_CONTENT_INVALID');
  await assert.rejects(() => pull({ user, sourceId: 'htmltext' }), (e) => e.status === 415 && e.code === 'DATA_SOURCE_CONTENT_INVALID');
  assert.equal(existsSync(join(PROJECT_ROOT, TEST_DATA_DIR, 'ingest-small-u900001', 'small-test.csv')), false);
});

test('bad filenames are refused and cross-host redirects are blocked', async (t) => {
  cleanup(t);
  const target = await listen((req, res) => { res.writeHead(200, { 'Content-Type': 'text/csv' }); res.end(CSV); });
  t.after(() => target.server.close());
  const front = await listen((req, res) => {
    res.writeHead(302, { Location: `${target.url}/steal.csv` });
    res.end();
  });
  t.after(() => front.server.close());
  config.integrations = {
    data_sources: {
      redir: { url: `${front.url}/export` },
      plain: { url: `${target.url}/csv` },
    },
  };
  await assert.rejects(
    () => pull({ user, sourceId: 'plain', filename: 'evil.exe' }),
    (e) => e.status === 400 && e.code === 'DATA_SOURCE_FILENAME_INVALID',
  );
  await assert.rejects(
    () => pull({ user, sourceId: 'redir' }),
    (e) => e.status === 502 && e.code === 'DATA_SOURCE_REDIRECT_BLOCKED',
  );
});

test('params are validated (flat, bounded, no nested objects)', async (t) => {
  cleanup(t);
  config.integrations = { data_sources: { pp: { url: 'https://example.invalid/csv' } } };
  await assert.rejects(() => pull({ user, sourceId: 'pp', params: { nested: { a: 1 } } }),
    (e) => e.status === 400 && e.code === 'DATA_SOURCE_PARAMS_INVALID');
  await assert.rejects(() => pull({ user, sourceId: 'pp', params: { 'bad key': 1 } }),
    (e) => e.status === 400 && e.code === 'DATA_SOURCE_PARAMS_INVALID');
  const many = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`k${i}`, 1]));
  await assert.rejects(() => pull({ user, sourceId: 'pp', params: many }),
    (e) => e.status === 400 && e.code === 'DATA_SOURCE_PARAMS_INVALID');
});
