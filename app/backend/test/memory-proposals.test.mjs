// Agent memory proposals — write tool → human review → retrieval, line isolation.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { db } from '../src/db/database.mjs';
import { config, PROJECT_ROOT } from '../../../config/loader.mjs';
import { searchForRun } from '../src/services/knowledge.service.mjs';
import {
  createMemoryProposal, listMemoryProposals, updateMemoryProposal,
  approveMemoryProposal, rejectMemoryProposal,
} from '../src/services/memory-proposal.service.mjs';
import { createKnowledgeModule } from '../src/tools/modules/knowledge.mjs';
import { createToolMcpServer } from '../src/tools/server.mjs';
import { createToolRegistry } from '../src/tools/registry.mjs';

const suffix = `${process.pid}_${Date.now().toString(36)}`;
const workspaceRel = config.data.workspace_dir || 'workspace/diagnostic-runs';
const runDirs = [];
let alice;
let bob;
let lineId;
let otherLineId;
let runA;
let runB;
let otherRun;

const actor = (id, username, role = 'user') => ({ id, username, role });
const policy = JSON.stringify({ mode: 'on_demand', own_line: true, references: [] });

function makeRunDir(runId) {
  const name = `${Date.now()}_iddline_${runId}`;
  const abs = join(PROJECT_ROOT, workspaceRel, name);
  mkdirSync(join(abs, '04_diagnostics'), { recursive: true });
  writeFileSync(join(abs, 'report.md'), '# acceptance report\n');
  writeFileSync(join(abs, '04_diagnostics', 'diagnosis.json'), JSON.stringify({ conclusion: 'pressure drift' }));
  runDirs.push(abs);
  return { name, rel: `${workspaceRel}/${name}`, abs };
}

function insertRun({ runId, line, owner, status = 'completed', completedAt = new Date().toISOString() }) {
  const dir = makeRunDir(runId);
  db.prepare(`INSERT INTO diagnostic_runs
    (run_id,name,scene_name,data_path,status,owner_user_id,user_id,line_id,harness,analysis_intent,
     completion_revision,completed_at,workspace_path,dataset_refs_json,knowledge_policy_json,report_language)
    VALUES (?,?,?,?,?,?,?,?, 'omp','deep-diagnosis',1,?,?, '[]', ?, 'zh')`)
    .run(runId, runId, runId, 'data/acceptance.csv', status, owner, String(owner), line, completedAt, dir.rel, policy);
  return { runId, dir };
}

before(() => {
  const mkUser = (name) => Number(db.prepare("INSERT INTO users (username,password_hash,role) VALUES (?,?,'user')").run(name, 'x').lastInsertRowid);
  alice = mkUser(`mp_alice_${suffix}`);
  bob = mkUser(`mp_bob_${suffix}`);
  const mkLine = (id, owner) => db.prepare('INSERT INTO production_lines (line_id,name,created_by_user_id) VALUES (?,?,?)').run(id, id, owner);
  lineId = randomUUID();
  otherLineId = randomUUID();
  mkLine(lineId, alice);
  mkLine(otherLineId, alice);
  db.prepare('INSERT INTO production_line_members (line_id,user_id,role) VALUES (?,?,?)').run(lineId, alice, 'manage');
  db.prepare('INSERT INTO production_line_members (line_id,user_id,role) VALUES (?,?,?)').run(otherLineId, alice, 'manage');
  runA = insertRun({ runId: `mp_run_a_${suffix}`, line: lineId, owner: alice });
  runB = insertRun({ runId: `mp_run_b_${suffix}`, line: lineId, owner: alice, status: 'running' });
  otherRun = insertRun({ runId: `mp_run_o_${suffix}`, line: otherLineId, owner: alice });
});

after(() => {
  for (const dir of runDirs) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } }
  try {
    db.prepare('DELETE FROM diagnosis_review_revisions WHERE run_id IN (?,?,?)').run(runA.runId, runB.runId, otherRun.runId);
    db.prepare('DELETE FROM memory_proposal_audit WHERE proposal_id IN (SELECT proposal_id FROM memory_proposals WHERE line_id IN (?,?))').run(lineId, otherLineId);
    db.prepare('DELETE FROM memory_proposals WHERE line_id IN (?,?)').run(lineId, otherLineId);
    db.prepare('DELETE FROM diagnostic_runs WHERE run_id IN (?,?,?)').run(runA.runId, runB.runId, otherRun.runId);
    db.prepare('DELETE FROM production_line_members WHERE line_id IN (?,?)').run(lineId, otherLineId);
    db.prepare('DELETE FROM production_lines WHERE line_id IN (?,?)').run(lineId, otherLineId);
    db.prepare('DELETE FROM users WHERE id IN (?,?)').run(alice, bob);
  } catch { /* best effort */ }
});

const baseProposal = {
  kind: 'experience',
  subject: 'pressure drift rule',
  detail: 'pressure drift above 2 sigma for 6 consecutive points preceded thickness loss; verify the pressure loop before retuning temperature.',
  evidenceRefs: ['04_diagnostics/diagnosis.json', 'report.md'],
};

describe('memory proposals — write path and human gate', () => {
  test('agent proposal is pending and audited; evidence must exist in this run', () => {
    const row = createMemoryProposal({ actor: actor(alice, 'alice'), run: { run_id: runA.runId }, ...baseProposal });
    assert.equal(row.status, 'pending');
    assert.equal(row.line_id, lineId);
    assert.deepEqual(row.evidence_refs, baseProposal.evidenceRefs);
    assert.match(row.proposal_id, /^MP-/);
    const audit = db.prepare('SELECT action FROM memory_proposal_audit WHERE proposal_id = ?').all(row.proposal_id);
    assert.deepEqual(audit.map((a) => a.action), ['propose']);

    assert.throws(() => createMemoryProposal({
      actor: actor(alice, 'alice'), run: { run_id: runA.runId },
      ...baseProposal, subject: 'missing evidence', evidenceRefs: ['04_diagnostics/nope.json'],
    }), (e) => e.code === 'MEMORY_EVIDENCE_INVALID');
    assert.throws(() => createMemoryProposal({
      actor: actor(alice, 'alice'), run: { run_id: runA.runId },
      ...baseProposal, subject: 'escape', evidenceRefs: ['../etc/passwd'],
    }), (e) => e.code === 'MEMORY_EVIDENCE_INVALID');
    assert.throws(() => createMemoryProposal({
      actor: actor(alice, 'alice'), run: { run_id: runA.runId },
      ...baseProposal, subject: 'no evidence', evidenceRefs: [],
    }), (e) => e.code === 'MEMORY_EVIDENCE_INVALID');
  });

  test('duplicates are refused and a run is capped at 5 proposals', () => {
    assert.throws(() => createMemoryProposal({
      actor: actor(alice, 'alice'), run: { run_id: runA.runId }, ...baseProposal,
    }), (e) => e.code === 'MEMORY_PROPOSAL_DUPLICATE');
    for (let i = 2; i <= 5; i += 1) {
      createMemoryProposal({
        actor: actor(alice, 'alice'), run: { run_id: runA.runId },
        kind: 'observation',
        subject: `extra finding ${i}`,
        detail: `reusable observation number ${i} about the pressure loop and thickness.`,
        evidenceRefs: ['04_diagnostics/diagnosis.json'],
      });
    }
    assert.throws(() => createMemoryProposal({
      actor: actor(alice, 'alice'), run: { run_id: runA.runId },
      subject: 'sixth', detail: 'one more reusable observation that must be refused.', evidenceRefs: ['report.md'],
    }), (e) => e.code === 'MEMORY_PROPOSAL_LIMIT');
  });

  test('listing is line/run scoped and foreign users are refused', () => {
    const byRun = listMemoryProposals(actor(alice, 'alice'), { runId: runA.runId });
    assert.equal(byRun.total, 5);
    assert.ok(byRun.items.every((p) => p.line_id === lineId));
    assert.equal(listMemoryProposals(actor(alice, 'alice'), { lineId, status: 'pending' }).total, 5);
    assert.throws(() => listMemoryProposals(actor(bob, 'bob'), { lineId }),
      (e) => e.status === 403 || e.status === 404);
    assert.throws(() => createMemoryProposal({
      actor: actor(bob, 'bob'), run: { run_id: runA.runId }, ...baseProposal, subject: 'bob tries',
    }), (e) => e.status === 403 || e.status === 404);
  });

  test('human can edit while pending; reject never becomes retrievable', () => {
    const [first, second] = listMemoryProposals(actor(alice, 'alice'), { runId: runA.runId }).items;
    const edited = updateMemoryProposal(first.proposal_id, { subject: 'edited subject' }, actor(alice, 'alice'));
    assert.equal(edited.subject, 'edited subject');
    const rejected = rejectMemoryProposal(second.proposal_id, { comment: 'not reusable' }, actor(alice, 'alice'));
    assert.equal(rejected.status, 'rejected');
    const audit = db.prepare('SELECT action FROM memory_proposal_audit WHERE proposal_id = ? ORDER BY id').all(second.proposal_id);
    assert.deepEqual(audit.map((a) => a.action), ['propose', 'reject']);
  });

  test('approve writes a confirmed review and memory_search returns it for another run on the same line', () => {
    const pending = listMemoryProposals(actor(alice, 'alice'), { runId: runA.runId, status: 'pending' }).items;
    const target = pending.find((p) => p.subject === 'edited subject');
    const result = approveMemoryProposal(target.proposal_id, { comment: 'verified in review' }, actor(alice, 'alice'));
    assert.equal(result.proposal.status, 'approved');
    assert.equal(result.review.status, 'confirmed');
    assert.equal(result.review.reuse_enabled, true);
    assert.match(result.review.takeaway, /pressure drift above 2 sigma/);

    // memory_search from ANOTHER run on the same line (the current run is excluded from its own memory).
    const search = searchForRun(
      { actor: actor(alice, 'alice'), run_id: runB.runId, attempt_id: null },
      { query: 'pressure drift thickness', limit: 5 },
    );
    const reviewItem = search.items.find((item) => item.source_kind === 'local_review');
    assert.ok(reviewItem, 'approved proposal must be retrievable as a human-confirmed local_review');
    assert.equal(reviewItem.evidence_level, 'L5');
    assert.match(reviewItem.title, /人工确认/);

    // Rejected proposals never appear.
    assert.ok(!search.items.some((item) => /not reusable/i.test(item.excerpt || '')));
  });

  test('other lines never leak into listing or retrieval', () => {
    const other = createMemoryProposal({
      actor: actor(alice, 'alice'), run: { run_id: otherRun.runId },
      subject: 'other line secret', detail: 'this belongs to another production line only.', evidenceRefs: ['report.md'],
    });
    approveMemoryProposal(other.proposal_id, {}, actor(alice, 'alice'));
    const lineA = listMemoryProposals(actor(alice, 'alice'), { lineId }).items;
    assert.ok(!lineA.some((p) => p.subject === 'other line secret'));
    const search = searchForRun(
      { actor: actor(alice, 'alice'), run_id: runB.runId, attempt_id: null },
      { query: 'other line secret', limit: 10 },
    );
    assert.ok(!search.items.some((item) => /other line secret/i.test(item.title + item.excerpt)));
  });
});

describe('memory_propose tool surface', () => {
  test('the registry exposes memory_propose only when a propose handler is bound', async (t) => {
    let seen = null;
    const module = createKnowledgeModule({
      search: async () => ({ items: [] }),
      get: async () => ({ item: null }),
      propose: async (input) => { seen = input; return { proposal_id: 'MP-test', status: 'pending' }; },
    });
    const registry = createToolRegistry([module]);
    assert.ok(registry.fullNames.has('idd_memory.memory_propose'));
    const configuration = createToolMcpServer(registry.servers({})[0]);
    const client = new Client({ name: 'mp-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await configuration.instance.connect(serverTransport);
    await client.connect(clientTransport);
    t.after(async () => { await client.close(); await configuration.instance.close(); });
    const reply = await client.callTool({
      name: 'memory_propose',
      arguments: {
        subject: 'proposal via tool', detail: 'a concrete reusable finding with evidence.',
        evidence_refs: ['04_diagnostics/diagnosis.json'],
      },
    });
    assert.equal(reply.isError, undefined);
    assert.equal(JSON.parse(reply.content[0].text).status, 'pending');
    assert.deepEqual(seen, {
      subject: 'proposal via tool', detail: 'a concrete reusable finding with evidence.',
      evidence_refs: ['04_diagnostics/diagnosis.json'],
    });

    const readOnly = createToolRegistry([createKnowledgeModule({ search: async () => ({}), get: async () => ({}) })]);
    assert.ok(!readOnly.fullNames.has('idd_memory.memory_propose'), 'no handler → no write tool');
  });
});
