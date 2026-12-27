// Version registry — migration v20, service rules and routes. Isolated temp
// database (set BEFORE the dynamic imports, like every suite that touches the
// schema): the migration must run on a fresh DB and seed release 4.3.0.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';

const dbDir = mkdtempSync(join(tmpdir(), 'idd-version-registry-'));
process.env.DATABASE_PATH = join(dbDir, 'test.sqlite');
process.env.RAG_AUTOSTART = '0';

const { db } = await import('../src/db/database.mjs');
const service = await import('../src/services/version.service.mjs');
const versionRoutes = (await import('../src/routes/version.routes.mjs')).default;

const admin = { id: 951001, username: 'version-admin', role: 'admin' };
const user = { id: 951002, username: 'version-user', role: 'user' };
db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?, ?, 'x', 'admin')").run(admin.id, admin.username);
db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?, ?, 'x', 'user')").run(user.id, user.username);

after(async () => {
  try { db.close(); } catch { /* already closed */ }
  rmSync(dbDir, { recursive: true, force: true });
});

test('migration v20 creates the ledger and seeds release 4.3.0 with a change description', () => {
  const applied = db.prepare('SELECT name FROM schema_version WHERE version = 20').get();
  assert.equal(applied?.name, 'version-registry');
  const seed = db.prepare("SELECT version, title, description FROM system_versions WHERE version = '4.3.0'").get();
  assert.equal(seed.version, '4.3.0');
  assert.ok(seed.title.length > 0);
  assert.ok(seed.description.length > 20, 'the seeded release carries a real change description');
});

test('service: the ledger lists newest first, current is the newest; created_by_name resolves', async () => {
  const created = service.createVersion(admin, { version: '4.4.0', title: '下一版', description: '占位描述，用于验证排序与署名。' });
  assert.equal(created.version, '4.4.0');
  assert.equal(created.created_by_name, 'version-admin');
  const { versions, current } = service.listVersions();
  assert.equal(versions.length, 2);
  assert.equal(versions[0].version, '4.4.0');
  assert.equal(versions[1].version, '4.3.0');
  assert.equal(current.version, '4.4.0');
});

test('service: only an admin records versions; version, title and description are validated; duplicates are typed 409', () => {
  assert.throws(
    () => service.createVersion(user, { version: '4.5.0', title: 'x', description: 'y' }),
    (err) => err.code === 'VERSION_FORBIDDEN' && err.status === 403,
  );
  for (const bad of [['4.5', 'no patch'], ['v4.5.0', 'leading v'], ['4.5.0.1', 'extra part'], ['abc', 'nonsense']]) {
    assert.throws(
      () => service.createVersion(admin, { version: bad[0], title: 't', description: 'd' }),
      (err) => err.code === 'VERSION_INVALID' && err.status === 400,
      `version "${bad[0]}" (${bad[1]}) must be refused`,
    );
  }
  assert.throws(
    () => service.createVersion(admin, { version: '4.5.0', title: '', description: 'd' }),
    (err) => err.code === 'VERSION_INVALID',
  );
  assert.throws(
    () => service.createVersion(admin, { version: '4.5.0', title: 't', description: '' }),
    (err) => err.code === 'VERSION_INVALID',
  );
  assert.throws(
    () => service.createVersion(admin, { version: '4.4.0', title: 't', description: 'd' }),
    (err) => err.code === 'VERSION_EXISTS' && err.status === 409,
  );
});

test('routes: GET open to any authenticated user, POST admin-only; the response carries the ledger', async (t) => {
  const app = express();
  app.use(express.json());
  let actor = { user, auth_type: 'session' };
  app.use((req, _res, next) => { Object.assign(req, actor); next(); });
  app.use('/api/versions', versionRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = async (who, method, path, body) => {
    actor = who;
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  const listed = await call({ user, auth_type: 'session' }, 'GET', '/api/versions');
  assert.equal(listed.status, 200);
  assert.equal(listed.body.success, true);
  assert.equal(listed.body.data.versions.length, 2);
  assert.equal(listed.body.data.current.version, '4.4.0');

  const denied = await call({ user, auth_type: 'session' }, 'POST', '/api/versions', { version: '4.5.0', title: 't', description: 'd' });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.code, 'VERSION_FORBIDDEN');

  const created = await call({ user: admin, auth_type: 'session' }, 'POST', '/api/versions', { version: '4.5.0', title: '路由版', description: '经路由登记的版本。' });
  assert.equal(created.status, 201);
  assert.equal(created.body.success, true);
  assert.equal(created.body.data.version, '4.5.0');

  const dup = await call({ user: admin, auth_type: 'session' }, 'POST', '/api/versions', { version: '4.5.0', title: 't', description: 'd' });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'VERSION_EXISTS');

  const after = await call({ user, auth_type: 'session' }, 'GET', '/api/versions');
  assert.equal(after.body.data.current.version, '4.5.0');
});
