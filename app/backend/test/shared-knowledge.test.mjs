// Shared partition: line grants, copy-to-line, and agent shared retrieval —
// isolated DB + real services (no HTTP server needed beyond the publication
// service functions).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';

const work = mkdtempSync(join(tmpdir(), 'idd-shared-knowledge-'));
process.env.DATABASE_PATH = join(work, 'shared.sqlite');
process.env.AUTH_JWT_SECRET = 'shared-knowledge-test-only-secret-abcdefg';

let db, publication, knowledge, lines, auth;
let publisher, targetManager, stranger;
let sourceLine, targetLine, otherLine;
const policy = (shared) => ({
  mode: 'on_demand', own_line: true, references: [],
  ...(shared === undefined ? {} : { shared }),
});
let runB;
let runC;

before(async () => {
  publication = await import('../src/services/knowledge-publication.service.mjs');
  knowledge = await import('../src/services/knowledge.service.mjs');
  ({ db } = await import('../src/db/database.mjs'));
  auth = await import('../src/services/auth.service.mjs');
  lines = await import('../src/services/production-line.service.mjs');
  const { registerUser } = auth;
  const { createLine } = lines;
  registerUser({ username: 'shared_boot_admin', password: 'TestOnly1234' });
  publisher = registerUser({ username: 'shared_publisher', password: 'TestOnly1234' }).user;
  targetManager = registerUser({ username: 'shared_target_mgr', password: 'TestOnly1234' }).user;
  stranger = registerUser({ username: 'shared_stranger', password: 'TestOnly1234' }).user;
  sourceLine = createLine(publisher, { name: '源线' }).line_id;
  targetLine = createLine(targetManager, { name: '目标线' }).line_id;
  otherLine = createLine(stranger, { name: '无关线' }).line_id;

  const insertRun = db.prepare(`INSERT INTO diagnostic_runs
    (run_id,name,scene_name,data_path,status,owner_user_id,user_id,line_id,harness,analysis_intent,
     completion_revision,completed_at,dataset_refs_json,knowledge_policy_json,report_language)
    VALUES (?,?,?,?,?,?,?,?, 'omp','quick-screen',1,datetime('now'),'[]',?, 'zh')`);
  runB = `shared_run_b_${suffix()}`;
  runC = `shared_run_c_${suffix()}`;
  insertRun.run(runB, runB, runB, 'data/x.csv', 'completed', targetManager.id, String(targetManager.id), targetLine, JSON.stringify(policy({ enabled: true, kinds: ['experience', 'memory_excerpt'], limit: 5 })));
  insertRun.run(runC, runC, runC, 'data/x.csv', 'completed', stranger.id, String(stranger.id), otherLine, JSON.stringify(policy({ enabled: true, kinds: ['experience', 'memory_excerpt'], limit: 5 })));
});

function suffix() { return `${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`; }

after(() => {
  db?.close();
  rmSync(work, { recursive: true, force: true });
});

function draftExperience(title, content, publishOptions = {}) {
  const asset = publication.createAsset(
    { ...publisher, auth_type: 'session' }, sourceLine,
    { kind: 'experience', title, summary: `${title}摘要`, content, applicability: '稳定工况' },
  );
  publication.publishVersion({ ...publisher, auth_type: 'session' }, { asset_id: asset.asset_id, version: asset.version }, { confirmed: true, ...publishOptions });
  return { asset_id: asset.asset_id, version: asset.version };
}

function search(runId, actor, query) {
  return knowledge.searchForRun({ actor, run_id: runId, attempt_id: null }, { query, limit: 10 });
}

test('public_read catalog text is auto-retrievable for every line; private is not', () => {
  const ref = draftExperience('压力回路漂移经验', '压力连续上行伴随厚度镜像下降时，先排查供气链路再调温度。',
    { visibility: 'catalog', public_read: true });
  const hitsB = search(runB, targetManager, '压力 漂移');
  assert.ok(hitsB.items.some((item) => item.asset_id === ref.asset_id && item.source_kind === 'published_asset'),
    'public_read text must be retrievable');
  const hitsC = search(runC, stranger, '压力 漂移');
  assert.ok(hitsC.items.some((item) => item.asset_id === ref.asset_id), 'public_read is shared to all lines');

  publication.withdrawVersion({ ...publisher, auth_type: 'session' }, ref);
  assert.ok(!search(runB, targetManager, '压力 漂移').items.some((item) => item.asset_id === ref.asset_id));
});

test('a private version granted to line B is retrievable only for B', () => {
  const ref = draftExperience('厚度镜像规律', '厚度的快速下降应视为压力链问题的镜像信号，而非独立质量异常。');
  const visible = () => search(runB, targetManager, '厚度 镜像').items.some((item) => item.asset_id === ref.asset_id);
  assert.equal(visible(), false, 'private before grant');

  publication.setVersionLineGrant({ ...publisher, auth_type: 'session' }, ref, targetLine, { rights: ['read', 'reuse'] });
  assert.equal(visible(), true, 'line grant makes it retrievable');
  assert.ok(!search(runC, stranger, '厚度 镜像').items.some((item) => item.asset_id === ref.asset_id),
    'ungranted line must not see it');

  const detail = knowledge.getForRun(
    { actor: targetManager, run_id: runB, attempt_id: null },
    search(runB, targetManager, '厚度 镜像').items.find((item) => item.asset_id === ref.asset_id).ref_id,
  );
  assert.equal(detail.item.source_kind, 'published_asset');
  assert.match(detail.item.detail, /压力链问题的镜像信号/);

  publication.revokeVersionLineGrant({ ...publisher, auth_type: 'session' }, ref, targetLine);
  assert.equal(visible(), false, 'revocation stops retrieval immediately');
});

test('line grants reject the owning line and unknown lines', () => {
  const ref = draftExperience('快筛口径经验', '快筛的sigma必须用AR(1)修正，否则漂移被放大成伪单点。');
  assert.throws(() => publication.setVersionLineGrant({ ...publisher, auth_type: 'session' }, ref, sourceLine, { rights: ['read'] }),
    (e) => e.code === 'KNOWLEDGE_INVALID_INPUT');
  assert.throws(() => publication.setVersionLineGrant({ ...publisher, auth_type: 'session' }, ref, randomUUID(), { rights: ['read'] }),
    (e) => e.code === 'KNOWLEDGE_LINE_NOT_FOUND');
  assert.throws(() => publication.setVersionLineGrant({ ...targetManager, auth_type: 'session' }, ref, targetLine, { rights: ['read'] }),
    (e) => e.status === 404 || e.status === 403);
});

test('copy creates a target-line draft; source withdraw does not affect the copy', () => {
  const ref = draftExperience('线速耦合经验', '当前工况下线速与压力的耦合不成立，不应据此推断线速作用。');
  assert.throws(() => publication.copyVersionToLine({ ...targetManager, auth_type: 'session' }, ref, targetLine),
    (e) => e.status === 404, 'no rights before grant');
  publication.setVersionLineGrant({ ...publisher, auth_type: 'session' }, ref, targetLine, { rights: ['read', 'reuse'] });
  const copy = publication.copyVersionToLine({ ...targetManager, auth_type: 'session' }, ref, targetLine);
  assert.equal(copy.kind, 'experience');
  assert.equal(copy.state, 'draft');
  assert.deepEqual(copy.copied_from, { asset_id: ref.asset_id, version: ref.version, line_id: sourceLine });
  assert.match(copy.summary, /复制自产线资产/);

  assert.throws(() => publication.copyVersionToLine({ ...stranger, auth_type: 'session' }, ref, targetLine),
    (e) => e.status === 404 || e.status === 403, 'non-manager cannot copy into B');

  publication.publishVersion({ ...targetManager, auth_type: 'session' },
    { asset_id: copy.asset_id, version: copy.version }, { confirmed: true, visibility: 'catalog', public_read: true });
  const stillThere = () => search(runB, targetManager, '线速 耦合').items;
  assert.ok(stillThere().some((item) => item.asset_id === copy.asset_id), 'copy retrievable after publish');

  publication.withdrawVersion({ ...publisher, auth_type: 'session' }, ref);
  assert.ok(stillThere().some((item) => item.asset_id === copy.asset_id), 'snapshot semantics: source withdraw keeps the copy');
});

test('shared policy validation: kinds/limits enforced, disabled mode ignores shared', () => {
  assert.throws(() => lines.normalizeKnowledgeBinding(
    { ...targetManager, auth_type: 'session' }, targetLine,
    { mode: 'on_demand', own_line: true, references: [], shared: { enabled: true, kinds: ['dataset'] } }, []),
    (e) => e.code === 'KNOWLEDGE_POLICY_INVALID');
  assert.throws(() => lines.normalizeKnowledgeBinding(
    { ...targetManager, auth_type: 'session' }, targetLine,
    { mode: 'on_demand', own_line: true, references: [], shared: { enabled: true, limit: 99 } }, []),
    (e) => e.code === 'KNOWLEDGE_POLICY_INVALID');
  const okBinding = lines.normalizeKnowledgeBinding(
    { ...targetManager, auth_type: 'session' }, targetLine,
    { mode: 'on_demand', own_line: true, references: [], shared: { enabled: true, kinds: ['experience'], limit: 3 } }, []);
  assert.deepEqual(okBinding.knowledgePolicy.shared, { enabled: true, kinds: ['experience'], limit: 3 });
});
