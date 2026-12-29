import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withRunScope, runChildEnv } from '../src/engine/run-scope.mjs';

const dir = mkdtempSync(join(tmpdir(), 'idd-ontology-run-'));
process.env.DATABASE_PATH = join(dir, 'test.sqlite');
process.env.ONTOLOGY_STORE_DIR = join(dir, 'store');
const { db } = await import('../src/db/database.mjs');
const { createLine } = await import('../src/services/production-line.service.mjs');
const { registerSceneLine } = await import('../src/services/knowledge-promote.service.mjs');
const { createDiagnosisRun, triggerDiagnosis, sendChatMessage } = await import('../src/services/diagnosis.service.mjs');
const { getMeta } = await import('../src/engine/diagnosis-engine.mjs');
const { addVersion, INDEX_PATH } = await import('../../../.claude/shared/scripts/ontology_store.mjs');
const { recommend, sceneVisibility } = await import('../src/services/ontology.service.mjs');
const { authorizeBoundInputs } = await import('../src/services/line-input.service.mjs');
after(() => { db.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); });

const users = [31, 32].map((id) => ({ id, role: 'user', username: 'user' + id, auth_type: 'session' }));
const [a, b] = users.map(actor => {
  db.prepare('INSERT INTO users (id,username,password_hash,role) VALUES (?,?,?,?)').run(actor.id, actor.username, 'test', actor.role);
  return createLine(actor, { name: 'same header' }).line_id;
});
const folder = join(dir, 'data');
mkdirSync(folder);
const dataPath = join(folder, 'readings.csv');
writeFileSync(dataPath, 'time,speed,temperature\n0,20,80\n1,19,82\n');
db.prepare('INSERT INTO data_folders(name,path,owner_user_id) VALUES (?,?,?)').run('data', folder, users[0].id);
const run = { line_id: a, owner_user_id: users[0].id, harness: 'claude', data_path: dataPath };
const start = (opts = {}) => createDiagnosisRun({ dataPath, harness: run.harness, lineId: a,
  ownerUserId: users[0].id, analysisIntent: 'deep-diagnosis',
  knowledgePolicy: { mode: 'disabled', own_line: false, references: [] }, ...opts });
const directive = (opts) => getMeta(start(opts).runId).ontology;
const put = (sceneKey, revision = 1, provenance = {}) => addVersion({ sceneKey, dataFile: dataPath, provenance,
  ontology: { scene: { name: sceneKey }, revision, padding: 'x'.repeat(1300) } }).path;
const grant = (scene, index) => registerSceneLine(users[index], scene, index ? b : a);
const unavailable = { code: 'LINE_INPUT_UNAVAILABLE', status: 404 };

test('same header: private and unowned scenes are not automatic matches; filter before ranking', () => {
  put('foreign');
  const foreign = put('foreign', 2);
  grant('foreign', 1);
  const legacy = put('legacy');
  assert.equal(directive().mode, 'full');
  assert.equal(directive({ ontologyScene: 'foreign' }).mode, 'full');
  for (const ontologySource of [foreign, INDEX_PATH, process.env.ONTOLOGY_STORE_DIR]) {
    assert.throws(() => start({ ontologyMode: 'reuse', ontologySource }), unavailable);
  }
  assert.throws(() => start({ ontologySource: foreign, ontologyScene: 'legacy' }), unavailable);
  assert.throws(() => authorizeBoundInputs({ ...run, data_path: foreign }), unavailable);
  assert.equal(directive({ ontologyScene: 'legacy' }).source, legacy);
  assert.equal(directive({ ontologyMode: 'reuse', ontologySource: legacy }).source, legacy);
  const own = put('own');
  grant('own', 0);
  assert.equal(directive().source, own);
  assert.equal(directive({ ontologyMode: 'extend', ontologySource: own }).scene_key, 'own');
  assert.equal(directive({ lineId: null, knowledgePolicy: undefined }).mode, 'full');
  assert.throws(() => start({ lineId: null, knowledgePolicy: undefined, ontologyMode: 'reuse', ontologySource: own }), unavailable);
  const rec = recommend({ dataPath, actor: users[0] });
  assert.notEqual(rec.match.scene_key, 'foreign');
  assert.equal(rec.candidates.some(item => item.scene_key === 'foreign'), false);
});

test('publisher aliases require verified originating workspace and unique scene, conflicting ownership fails closed', () => {
  const origin = '202612290800000_iddline_abcde123';
  db.prepare(`INSERT INTO diagnostic_runs(run_id,name,scene_name,data_path,status,owner_user_id,harness,line_id,workspace_path)
    VALUES ('abcde123','old','request_name',?,'completed',?,'claude',?,?)`).run(dataPath, run.owner_user_id, a, join('workspace', origin));
  const alias = put('published_name', 1, { built_from_run: origin });
  assert.equal(sceneVisibility(users[1])('published_name'), false);
  assert.equal(directive().mode, 'full', 'two own scenes with the same schema require a choice');
  assert.equal(directive({ ontologyScene: 'published_name' }).source, alias);
  const forged = put('forged', 1, { built_from_run: 'wrong_iddline_abcde123' });
  assert.throws(() => start({ ontologyMode: 'reuse', ontologySource: forged }), unavailable);
  grant('published_name', 1);
  assert.throws(() => start({ ontologyMode: 'reuse', ontologySource: alias }), unavailable);
});

test('queued run and resumed chat recheck a revoked legacy grant before spawning', async () => {
  const ontologySource = put('later_claimed');
  const { runId } = start({ ontologyMode: 'reuse', ontologySource });
  grant('later_claimed', 1);
  assert.throws(() => triggerDiagnosis(runId), unavailable);
  db.prepare("UPDATE diagnostic_runs SET status='completed', session_id='fixture' WHERE run_id=?").run(runId);
  await assert.rejects(sendChatMessage(runId, '复核'), unavailable);
});

test('line-bound CLI find/list/show/reuse accept only the pinned version; absent grant cannot be inherited', () => {
  const own = directive({ ontologyScene: 'own' });
  const foreign = put('foreign', 3);
  const invoke = (scope, ...args) => withRunScope(run, () => spawnSync(process.execPath,
    [join(import.meta.dirname, '../../../.claude/shared/scripts/ontology_store.mjs'), ...args],
    { encoding: 'utf8', windowsHide: true, env: { ...process.env, IDD_ONTOLOGY_SOURCE: foreign, ...runChildEnv() } }), scope);
  assert.equal(JSON.parse(invoke({}, 'find', dataPath).stdout).match, 'miss');
  assert.equal(JSON.parse(invoke(own, 'recommend', '--data', dataPath).stdout).match.scene_key, 'own');
  assert.equal(JSON.parse(invoke(own, 'find', dataPath).stdout).ontology_path, own.source);
  assert.deepEqual(JSON.parse(invoke(own, 'list').stdout).entries.map(e => e.scene_key), ['own']);
  assert.notEqual(invoke(own, 'show', 'foreign', '--version', '1').status, 0);
  assert.notEqual(invoke(own, 'reuse', '--source', foreign, '--run-dir', join(dir, 'blocked')).status, 0);
  assert.equal(invoke(own, 'reuse', '--source', own.source, '--run-dir', join(dir, 'allowed')).status, 0);
  const sentinel = addVersion({ sceneKey: 'own', profile: 'sentinel', contextFp: 'context',
    ontology: { scene: { name: 'own' }, padding: 'x'.repeat(1300) } }).path;
  assert.throws(() => start({ ontologyMode: 'reuse', ontologySource: sentinel }), unavailable);
  const scoped = directive({ analysisIntent: 'quick-screen', ontologyMode: 'reuse', ontologySource: sentinel });
  assert.equal(scoped.source, sentinel);
  const findWatch = scope => JSON.parse(invoke(scope, 'find', '--profile', 'sentinel', '--context-fp', 'context').stdout);
  assert.equal(findWatch({}).match, 'miss');
  assert.equal(findWatch(own).match, 'miss');
  assert.equal(findWatch({ scene_key: 'own' }).ontology_path, sentinel);
});
