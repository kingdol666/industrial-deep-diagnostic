// Files service — system database artifacts are infrastructure, never user data.
// The data page must not list data/diagnostic.db (+ WAL/SHM siblings), and the
// destructive endpoints must refuse those names even when called exactly.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, utimesSync } from 'fs';
import { tmpdir } from 'os';
import { join, basename } from 'path';

const { isSystemDatabaseFile, listDataDir, listDataFolder, deleteDataFolder, readDataFile, getWorkspaceAsset, DATA_DIR } = await import('../src/services/files.service.mjs');
const { config, PROJECT_ROOT } = await import('../../../config/loader.mjs');

const DB_FILE = basename(config.database.path);

describe('isSystemDatabaseFile — configured db name plus WAL/SHM siblings', () => {
  test('matches the db file and its -wal/-shm siblings', () => {
    assert.equal(isSystemDatabaseFile(DB_FILE), true);
    assert.equal(isSystemDatabaseFile(`${DB_FILE}-wal`), true);
    assert.equal(isSystemDatabaseFile(`${DB_FILE}-shm`), true);
  });

  test('leaves regular user data alone', () => {
    assert.equal(isSystemDatabaseFile('sensor.csv'), false);
    assert.equal(isSystemDatabaseFile(`my${DB_FILE}`), false);
    assert.equal(isSystemDatabaseFile(`${DB_FILE}.bak`), false);
    assert.equal(isSystemDatabaseFile('references'), false);
    assert.equal(isSystemDatabaseFile(undefined), false);
  });
});

describe('listDataDir — hides system database artifacts from the user listing', () => {
  test('db + siblings are filtered, user files stay', async (t) => {
    mkdirSync(DATA_DIR, { recursive: true });
    const dir = mkdtempSync(join(DATA_DIR, 'idd-files-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, DB_FILE), 'db');
    writeFileSync(join(dir, `${DB_FILE}-wal`), 'wal');
    writeFileSync(join(dir, `${DB_FILE}-shm`), 'shm');
    writeFileSync(join(dir, 'sensor.csv'), 'timestamp,value\n');

    const entries = await listDataDir(dir);
    assert.deepEqual(entries.map((e) => e.name), ['sensor.csv']);
  });
});

describe('listDataFolder — safely browses nested directories under data root', () => {
  test('lists nested entries and rejects traversal or non-folder paths', async () => {
    // Non-dot name: dot directories are system areas and are refused outright.
    const dir = join(DATA_DIR, `browse-test-${process.pid}`);
    mkdirSync(join(dir, 'nested'), { recursive: true });
    writeFileSync(join(dir, 'nested', 'sample.csv'), 't,x\\n1,2\\n');
    try {
      const entries = await listDataFolder(`browse-test-${process.pid}/nested`);
      assert.deepEqual(entries.map((entry) => entry.name), ['sample.csv']);
      await assert.rejects(() => listDataFolder('../workspace'), (err) => err.status === 400);
      // A file browsed as a folder — and dot directories — answer the same
      // 404 as a missing path (no existence disclosure).
      await assert.rejects(() => listDataFolder(`browse-test-${process.pid}/nested/sample.csv`), (err) => err.status === 404);
      await assert.rejects(() => listDataFolder(`.browse-test-${process.pid}/nested`), (err) => err.status === 404);
      await assert.rejects(() => listDataFolder(`browse-test-${process.pid}/../..`), (err) => err.status === 400);
    } finally {
      const { rmSync } = await import('fs');
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('deleteDataFolder — refuses the system database by exact name', () => {
  test('400 with a human error, before any filesystem access', async () => {
    await assert.rejects(
      () => deleteDataFolder(DB_FILE),
      (err) => err.status === 400 && /System database file cannot be deleted/.test(err.message),
    );
    await assert.rejects(
      () => deleteDataFolder(`${DB_FILE}-wal`),
      (err) => err.status === 400,
    );
  });
});

describe('readDataFile — real-path containment, hidden files, system database', () => {
  const ws = join(PROJECT_ROOT, 'workspace');
  const pid = process.pid;
  const visible = `idd-probe-${pid}.txt`;
  const hidden = `.idd-probe-${pid}`;
  const dbDir = `idd-probe-db-${pid}`;

  test('a normal workspace file is readable', async () => {
    writeFileSync(join(ws, visible), 'hello');
    try {
      const r = await readDataFile(`workspace/${visible}`);
      assert.equal(r.content, 'hello');
      assert.equal(r.size, 5);
    } finally { rmSync(join(ws, visible), { force: true }); }
  });

  test('hidden files (e.g. data/.auth-jwt-secret) are refused', async () => {
    writeFileSync(join(ws, hidden), 'secret');
    writeFileSync(join(DATA_DIR, hidden), 'secret');
    try {
      await assert.rejects(() => readDataFile(`workspace/${hidden}`),
        (err) => err.status === 403);
      await assert.rejects(() => readDataFile(`data/${hidden}`),
        (err) => err.status === 403);
    } finally {
      rmSync(join(ws, hidden), { force: true });
      rmSync(join(DATA_DIR, hidden), { force: true });
    }
  });

  test('a system-database-named file is refused even outside data/', async () => {
    mkdirSync(join(ws, dbDir), { recursive: true });
    writeFileSync(join(ws, dbDir, DB_FILE), 'not-the-db');
    try {
      await assert.rejects(() => readDataFile(`workspace/${dbDir}/${DB_FILE}`),
        (err) => err.status === 403);
    } finally { rmSync(join(ws, dbDir), { recursive: true, force: true }); }
  });

  test('a project file outside data/ and workspace/ is refused', async () => {
    await assert.rejects(() => readDataFile('config/default.yaml'),
      (err) => err.status === 403);
  });
});

describe('getWorkspaceAsset — containment is the SERVED run dir, not the runs root', () => {
  // The asset route takes two user-supplied fragments (runName + wildcard
  // subpath). The cross-run vector `<runA>/../<runB>/report.md` never leaves
  // diagnostic-runs, so a runs-root containment base served run B's report.
  const RUNS_DIR = join(PROJECT_ROOT, config.data.workspace_dir);

  test('cross-run vector → 403 Access denied; legit asset inside the run still serves', async () => {
    const stamp = `${process.pid}-${Date.now()}`;
    const runA = join(RUNS_DIR, `asset-guard-a-${stamp}`);
    const runB = join(RUNS_DIR, `asset-guard-b-${stamp}`);
    mkdirSync(join(runA, '03_figures'), { recursive: true });
    mkdirSync(runB, { recursive: true });
    writeFileSync(join(runA, '03_figures', 'fig.png'), 'PNG-of-run-A');
    writeFileSync(join(runB, 'report.md'), 'SECRET of run B');
    writeFileSync(join(runB, 'other.png'), 'PNG-of-run-B');
    // Never let the run-dir discovery heuristics (mock engine fallback) claim
    // these fixtures as "the newest run dir" while they exist.
    const ancient = new Date(0);
    utimesSync(runA, ancient, ancient);
    utimesSync(runB, ancient, ancient);

    try {
      const runAName = basename(runA);
      const runBName = basename(runB);

      // Legit asset inside the served run → served.
      const asset = await getWorkspaceAsset(runAName, '03_figures/fig.png');
      assert.equal(asset.content.toString(), 'PNG-of-run-A');

      // Nested-relative navigation that STAYS inside the run is still allowed.
      const nested = await getWorkspaceAsset(runAName, '03_figures/../03_figures/fig.png');
      assert.equal(nested.content.toString(), 'PNG-of-run-A');

      // Cross-run read via the traversing subpath → Access denied (403).
      await assert.rejects(
        () => getWorkspaceAsset(runAName, `../${runBName}/report.md`),
        (err) => err.status === 403 && err.message === 'Access denied',
      );
      await assert.rejects(
        () => getWorkspaceAsset(runAName, `03_figures/../../${runBName}/other.png`),
        (err) => err.status === 403,
      );
      // Path escaping the runs root entirely (an existing repo-root file) → also 403.
      await assert.rejects(
        () => getWorkspaceAsset(runAName, '../../../package.json'),
        (err) => err.status === 403,
      );
      // Missing file → null (the route answers 404).
      assert.equal(await getWorkspaceAsset(runAName, '03_figures/missing.png'), null);
      assert.equal(await getWorkspaceAsset(runAName, `../${runBName}/missing.md`), null);
      // Broken run name (traversal in runName itself) → null, not another run.
      assert.equal(await getWorkspaceAsset(`../${runBName}`, 'report.md'), null);
    } finally {
      rmSync(runA, { recursive: true, force: true });
      rmSync(runB, { recursive: true, force: true });
    }
  });

  test('a junction-style runs root still serves assets (realpath on both sides)', async () => {
    // Guard against the regression the previous comment recorded: comparing the
    // file's realpath against an unresolved run dir 403s everything when the
    // run dir path traverses a symlink/junction. On this platform the fixtures
    // are plain dirs — assert the ordinary path still resolves identically.
    const stamp = `${process.pid}-${Date.now()}`;
    const runDir = join(RUNS_DIR, `asset-guard-c-${stamp}`);
    mkdirSync(runDir, { recursive: true });
    writeFileSync(join(runDir, 'report.md'), 'report of C');
    const ancient = new Date(0);
    utimesSync(runDir, ancient, ancient);
    try {
      const asset = await getWorkspaceAsset(basename(runDir), 'report.md');
      assert.equal(asset.content.toString(), 'report of C');
      assert.equal(asset.ext, '.md');
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });
});
