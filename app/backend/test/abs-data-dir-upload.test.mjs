// R21 IDD-01 follow-up — nested upload against an ABSOLUTE DATA_DIR.
//
// Regression for risk #4: when the deployment points DATA_DIR at an absolute
// path (e.g. a volume mount), `join(PROJECT_ROOT, data.dir)` does not rebase on
// the absolute segment. On Windows a drive letter inside a segment produces an
// invalid mixed-drive path, and `mkdir(..., { recursive: true })` fails with
// ENOENT, surfacing as HTTP 500 on the nested upload.
//
// Isolation: DATA_DIR and DATABASE_PATH are overridden before any module loads,
// so every fixture lives under a throwaway absolute root.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join, isAbsolute } from 'path';
import { mkdtempSync, rmSync, existsSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';

const ABS_DATA = mkdtempSync(join(tmpdir(), 'idd-abs-upload-'));
process.env.DATA_DIR = ABS_DATA;
process.env.DATABASE_PATH = join(ABS_DATA, 'abs-upload.db');
process.env.AUTH_ENABLED = '1';

const {
  ensureUploadFolder, listDataFolder, DATA_DIR,
} = await import('../src/services/files.service.mjs');
const { stmts } = await import('../src/db/database.mjs');
const { INTERNAL } = await import('../src/services/tenancy.mjs');

after(() => {
  try { rmSync(ABS_DATA, { recursive: true, force: true }); } catch { /* best-effort */ }
});

describe('absolute DATA_DIR — provisioning inside the configured root', () => {
  test('DATA_DIR resolves to the configured absolute path (not PROJECT_ROOT/<abs>)', () => {
    assert.ok(isAbsolute(ABS_DATA));
    assert.equal(DATA_DIR, ABS_DATA);
  });

  test('a two-level folder is created and registered; the file lands under DATA_DIR', async () => {
    const folder = 'aw-snapshots/exp-r21e2e-fix';
    const target = await ensureUploadFolder(folder, INTERNAL);
    assert.ok(existsSync(target));
    assert.ok(target.startsWith(ABS_DATA), `target ${target} outside DATA_DIR ${ABS_DATA}`);

    const topRow = stmts.getFolderByName.get('aw-snapshots');
    const nestedRow = stmts.getFolderByName.get(folder);
    assert.ok(topRow, 'top-level folder registered');
    assert.ok(nestedRow, 'nested folder registered');

    const manifest = JSON.stringify({ experiment: 'r21e2e-fix', rows: 24 });
    const dest = join(target, 'manifest.json');
    writeFileSync(dest, manifest, 'utf-8');
    assert.equal(readFileSync(dest, 'utf-8'), manifest);

    const nested = await listDataFolder(folder, INTERNAL);
    assert.ok(nested.some((e) => e.name === 'manifest.json'));
  });

  test('traversal targets are refused before any provisioning (400 PATH_OUTSIDE_BASE)', async () => {
    await assert.rejects(
      () => ensureUploadFolder('../escape-abs-r21/x', INTERNAL),
      (err) => err.status === 400 && err.code === 'PATH_OUTSIDE_BASE',
    );
    assert.ok(!existsSync(join(DATA_DIR, 'escape-abs-r21')));
  });
});

describe('POST /api/files/data/upload — HTTP contract on absolute DATA_DIR', () => {
  let server;
  let baseUrl;

  before(async () => {
    const express = (await import('express')).default;
    const { default: filesRoutes } = await import('../src/routes/files.routes.mjs');
    const app = express();
    app.use(express.json());
    app.use('/api/files', filesRoutes);
    server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    if (server) server.close();
  });

  test('multipart upload to a nested folder returns 200 and lands under DATA_DIR', async () => {
    const folder = 'aw-snapshots/exp-http-abs-001';
    const form = new FormData();
    form.append('folder', folder);
    form.append('files', new Blob(['{"ok":true}'], { type: 'application/json' }), 'bundle.json');
    const res = await fetch(`${baseUrl}/api/files/data/upload`, { method: 'POST', body: form });
    const body = await res.json().catch(() => null);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.success, true);
    assert.ok(body.data.some((f) => f.name === 'bundle.json'));

    const dest = join(DATA_DIR, folder, 'bundle.json');
    assert.ok(existsSync(dest), `artifact missing at ${dest}`);
    assert.equal(readFileSync(dest, 'utf-8'), '{"ok":true}');
  });

  test('upload with a traversal folder answers 400 and writes nothing', async () => {
    const form = new FormData();
    form.append('folder', '../escape-http-abs-001/x');
    form.append('files', new Blob(['leak']), 'leak.csv');
    const res = await fetch(`${baseUrl}/api/files/data/upload`, { method: 'POST', body: form });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, 'PATH_OUTSIDE_BASE');
    assert.ok(!existsSync(join(DATA_DIR, 'escape-http-abs-001')));
  });
});
