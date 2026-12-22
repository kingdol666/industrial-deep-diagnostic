// R21 IDD-01 — nested directory upload contract.
//
// The AWS diag-bridge exports a snapshot into a multi-level folder such as
// `aw-snapshots/exp-<id>` without pre-creating the directory. The upload
// endpoint must provision missing levels inside DATA_DIR and register them,
// while keeping traversal / symlink / ownership guards intact.
//
// Isolation: DATA_DIR and DATABASE_PATH are overridden before any module
// loads, so every fixture lives under a throwaway root. The files router is
// mounted on a bare express app (the same pattern as files-read-guard.test.mjs)
// so the test does not boot the whole diagnosis backend.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'path';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'fs';
import { tmpdir } from 'os';
import { mkdtempSync } from 'fs';

const TMP_ROOT = mkdtempSync(join(tmpdir(), 'idd-r21-upload-'));
const TMP_DATA_REL = `data/r21-upload-${process.pid}-${Date.now()}`;
process.env.DATA_DIR = TMP_DATA_REL;
process.env.DATABASE_PATH = join(TMP_ROOT, 'r21-upload.db');
process.env.AUTH_ENABLED = '1';

const {
  ensureUploadFolder, readDataFile, listDataFolder, DATA_DIR,
} = await import('../src/services/files.service.mjs');
const { stmts } = await import('../src/db/database.mjs');
const { INTERNAL } = await import('../src/services/tenancy.mjs');

after(() => {
  try { rmSync(DATA_DIR, { recursive: true, force: true }); } catch { /* best-effort */ }
  try { rmSync(TMP_ROOT, { recursive: true, force: true }); } catch { /* best-effort */ }
});

describe('ensureUploadFolder — provisioning inside DATA_DIR', () => {
  test('a not-pre-created two-level folder is created and registered; the file reads back', async () => {
    const folder = 'aw-snapshots/exp-r21-001';
    const target = await ensureUploadFolder(folder, INTERNAL);
    assert.ok(existsSync(target));

    // Both levels are registered in data_folders.
    const topRow = stmts.getFolderByName.get('aw-snapshots');
    const nestedRow = stmts.getFolderByName.get(folder);
    assert.ok(topRow, 'top-level folder registered');
    assert.ok(nestedRow, 'nested folder registered');

    const manifest = JSON.stringify({ experiment: 'r21-001', rows: 24 });
    writeFileSync(join(target, 'manifest.json'), manifest, 'utf-8');

    const read = await readDataFile(`${TMP_DATA_REL}/${folder}/manifest.json`, INTERNAL);
    assert.equal(read.content, manifest);

    // Listing walks both levels.
    const top = await listDataFolder('aw-snapshots', INTERNAL);
    assert.ok(top.some((e) => e.name === 'exp-r21-001'));
    const nested = await listDataFolder(folder, INTERNAL);
    assert.ok(nested.some((e) => e.name === 'manifest.json'));
  });

  test('a second upload to the same nested folder reuses the provisioned directory', async () => {
    const folder = 'aw-snapshots/exp-r21-001';
    const target = await ensureUploadFolder(folder, INTERNAL);
    writeFileSync(join(target, 'readme.txt'), 'snapshot bundle', 'utf-8');
    const nested = await listDataFolder(folder, INTERNAL);
    assert.ok(nested.some((e) => e.name === 'manifest.json'));
    assert.ok(nested.some((e) => e.name === 'readme.txt'));
  });

  test('a three-level nested folder is provisioned end to end', async () => {
    const folder = 'aw-snapshots/exp-r21-002/partition-a';
    const target = await ensureUploadFolder(folder, INTERNAL);
    assert.ok(existsSync(target));
    writeFileSync(join(target, 'bundle.json'), '{"ok":true}', 'utf-8');
    const read = await readDataFile(`${TMP_DATA_REL}/${folder}/bundle.json`, INTERNAL);
    assert.equal(read.content, '{"ok":true}');
  });

  test('a foreign registered top folder cannot be provisioned under (404)', async () => {
    stmts.insertFolder.run({
      name: 'alice-private',
      path: join(DATA_DIR, 'alice-private'),
      description: '',
      fileCount: 0,
      ownerUserId: 1,
    });
    const foreignViewer = { id: 2, role: 'user' };
    await assert.rejects(
      () => ensureUploadFolder('alice-private/bob-attempt', foreignViewer),
      (err) => err.status === 404,
    );
    assert.ok(!existsSync(join(DATA_DIR, 'alice-private', 'bob-attempt')));
  });

  test('traversal targets are refused before any provisioning (400 PATH_OUTSIDE_BASE)', async () => {
    await assert.rejects(
      () => ensureUploadFolder('../escape-r21-001/x', INTERNAL),
      (err) => err.status === 400 && err.code === 'PATH_OUTSIDE_BASE',
    );
  });
});

describe('POST /api/files/data/upload — HTTP contract', () => {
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

  test('multipart upload to a nested folder returns 200 and the artifact reads back', async () => {
    const folder = 'aw-snapshots/exp-http-001';
    const form = new FormData();
    form.append('folder', folder);
    form.append('files', new Blob(['{"ok":true}'], { type: 'application/json' }), 'manifest.json');
    const res = await fetch(`${baseUrl}/api/files/data/upload`, { method: 'POST', body: form });
    const body = await res.json().catch(() => null);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.success, true);
    assert.ok(body.data.some((f) => f.name === 'manifest.json'));

    const readUrl = `${baseUrl}/api/files/data/file/${encodeURIComponent(`${TMP_DATA_REL}/${folder}/manifest.json`)}`;
    const read = await fetch(readUrl);
    assert.equal(read.status, 200);
    const readBody = await read.json();
    assert.equal(readBody.data.content, '{"ok":true}');
  });

  test('upload with a traversal folder answers 400 and writes nothing', async () => {
    const form = new FormData();
    form.append('folder', '../escape-http-001/x');
    form.append('files', new Blob(['leak']), 'leak.csv');
    const res = await fetch(`${baseUrl}/api/files/data/upload`, { method: 'POST', body: form });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.code, 'PATH_OUTSIDE_BASE');
  });
});
