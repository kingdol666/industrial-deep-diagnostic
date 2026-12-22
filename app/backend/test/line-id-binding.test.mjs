// R21 IDD-03 — lineId binding on the IDD side (service seam).
//
// Provenance chain (verified against the AWS diag-bridge source, NOT modeled
// here as an internal offline-data feature):
//   1. AWS diag-bridge config `plugins.diag-bridge.line_map` holds a JSON
//      object string {"<aws-line-id>": "<idd-line-uuid>"} (KV fallback
//      `diag.line_map`); helpers.mjs `lineMapOf` / `iddLineIdOf` resolve it.
//   2. diagnosis.mjs sends `lineId` to IDD `/v1/analyze` / `/v1/data/pull`;
//      an unmapped line keeps the old behaviour (lineId omitted).
//   3. IDD persists the run's `line_id`; line-input.service.authorizeBoundInputs
//      only audits bound inputs for a run that carries a line_id, against the
//      folders the run's owner may use.
//
// This file pins the IDD-side behaviour that does not depend on the engine:
// membership gate, unattributed (no line_id) runs, and the bound-input
// authorization. The mapping JSON itself is a runtime deployment setting in
// the diag-bridge plugin — there is no `line_map.json` file in this repo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const TMP_ROOT = mkdtempSync(join(tmpdir(), 'idd-r21-line-id-'));
const TMP_DATA_REL = `data/r21-line-id-${process.pid}-${Date.now()}`;
process.env.DATA_DIR = TMP_DATA_REL;
process.env.DATABASE_PATH = join(TMP_ROOT, 'line-id.db');
process.env.AUTH_ENABLED = '1';

const { db, stmts } = await import('../src/db/database.mjs');
const { createLine, requireLineAction } =
  await import('../src/services/production-line.service.mjs');
const { authorizeBoundInputs } =
  await import('../src/services/line-input.service.mjs');
const { DATA_DIR } = await import('../src/services/files.service.mjs');

const alice = { id: 101, role: 'user', username: 'line_alice' };
const bob = { id: 102, role: 'user', username: 'line_bob' };

before(() => {
  mkdirSync(DATA_DIR, { recursive: true });
  db.prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)')
    .run(alice.id, alice.username, 'test-only', alice.role);
  db.prepare('INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, ?, ?)')
    .run(bob.id, bob.username, 'test-only', bob.role);
});

after(() => {
  db.close();
  try { rmSync(TMP_ROOT, { recursive: true, force: true }); } catch { /* best-effort */ }
});

test('membership gate: the line owner can act on it, another member cannot', () => {
  const { line_id } = createLine(alice, { name: '绑定线' });
  assert.equal(typeof line_id, 'string');
  assert.doesNotThrow(() => requireLineAction(alice, line_id, 'read'));
  assert.throws(
    () => requireLineAction(bob, line_id, 'read'),
    (err) => err.status === 403 || err.code === 'LINE_NOT_FOUND',
  );
});

test('unattributed run (no line_id) skips the bound-input audit', () => {
  const unattributed = { line_id: null, harness: 'mock', data_path: 'data/whatever.csv',
    owner_user_id: alice.id };
  // No bound inputs: authorizeBoundInputs is a no-op and returns undefined.
  assert.equal(authorizeBoundInputs(unattributed), undefined);
});

test('bound inputs outside the owner\'s folders are refused (404 LINE_INPUT_UNAVAILABLE)', () => {
  const { line_id } = createLine(alice, { name: '受限线' });
  // A staged file that lives outside any folder owned by the run's owner.
  writeFileSync(join(DATA_DIR, 'secret.csv'), 't,x\n9,9\n', 'utf-8');
  const foreign = { line_id, harness: 'omp', data_path: `${TMP_DATA_REL}/secret.csv`,
    owner_user_id: alice.id };
  assert.throws(
    () => authorizeBoundInputs(foreign),
    (err) => err.status === 404 && err.code === 'LINE_INPUT_UNAVAILABLE',
  );
});

test('a bound input inside an owned folder passes the authorization', () => {
  const { line_id } = createLine(alice, { name: '自有线' });
  // Register an owned top-level folder, then write a fixture inside it.
  mkdirSync(join(DATA_DIR, 'alice-owned'), { recursive: true });
  stmts.insertFolder.run({
    name: 'alice-owned',
    path: join(DATA_DIR, 'alice-owned'),
    description: '',
    fileCount: 0,
    ownerUserId: alice.id,
  });
  const fileRel = join('alice-owned', 'sample.csv');
  writeFileSync(join(DATA_DIR, fileRel), 't,x\n1,2\n', 'utf-8');

  const bound = { line_id, harness: 'omp', data_path: `${TMP_DATA_REL}/${fileRel}`,
    owner_user_id: alice.id };
  const resolved = authorizeBoundInputs(bound);
  assert.equal(resolved.length, 1);
  assert.ok(existsSync(resolved[0]));

  // A second user cannot audit the first owner's bound input.
  const foreign = { line_id, harness: 'omp', data_path: `${TMP_DATA_REL}/${fileRel}`,
    owner_user_id: bob.id };
  assert.throws(
    () => authorizeBoundInputs(foreign),
    (err) => err.status === 404 && err.code === 'LINE_INPUT_UNAVAILABLE',
  );
});

test('a persisted run without lineId keeps line_id NULL (legacy/unattributed default)', () => {
  const runId = 'line-id-legacy-sample';
  db.prepare(`INSERT INTO diagnostic_runs (run_id, name, scene_name, data_path, status, owner_user_id, user_id)
    VALUES (?, ?, 'legacy', 'data.csv', 'completed', ?, ?)`)
    .run(runId, runId, alice.id, String(alice.id));
  const row = stmts.getRunById.get(runId);
  assert.equal(row.line_id, null);
});
