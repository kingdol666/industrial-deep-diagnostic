// HIL for generic harnesses: ACP permission + Codex approval wait for the
// human via hil.request when auto_approve is disabled; OpenCode event mapping
// routes question.asked separately from permission.asked.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ACP_FIXTURE = join(here, 'fixtures', 'fake-acp.mjs');
const CODEX_FIXTURE = join(here, 'fixtures', 'fake-codex.mjs');
const work = mkdtempSync(join(tmpdir(), 'idd-hil-engines-'));
const traceFile = join(work, 'trace.log');
process.env.FAKE_TRACE = traceFile;

const { makeCliShim, drain, findResult, commandEnvKey } = await import('./helpers.mjs');
const { config } = await import('../../../config/loader.mjs');
const { invalidateBinaryCache } = await import('../src/engine/cli-common.mjs');
const { dshClient } = await import('../src/engine/acp-client.mjs');
const { startChatTurn: codexStartChatTurn } = await import('../src/engine/codex-client.mjs');
const { mapOpenCodeEvent } = await import('../src/engine/opencode-client.mjs');

function resetTrace() {
  writeFileSync(traceFile, '', 'utf-8');
}

function ensureEngineCfg(id) {
  config.harness ||= {};
  config.harness.engines ||= {};
  config.harness.engines[id] ||= {};
  return config.harness.engines[id];
}

describe('ACP permission HIL (auto_approve=false)', () => {
  let prevAuto;
  before(() => {
    process.env[commandEnvKey('dsh')] = makeCliShim(ACP_FIXTURE, 'acp', { name: 'fake-dsh-hil' });
    invalidateBinaryCache('dsh');
    const cfg = ensureEngineCfg('dsh');
    prevAuto = cfg.auto_approve;
    cfg.auto_approve = false;
  });
  after(() => {
    ensureEngineCfg('dsh').auto_approve = prevAuto;
    delete process.env[commandEnvKey('dsh')];
    invalidateBinaryCache('dsh');
  });

  test('human denial is replied as rejected; human approval selects the allow option', async () => {
    resetTrace();
    const requests = [];
    const denyHil = {
      request: async (req) => {
        requests.push(req);
        return { status: 'answered', response: { approved: false } };
      },
    };
    const r1 = dshClient.startDiagnosis({
      analysisTarget: { mode: 'resume' }, userQuestion: 'q', sceneName: 't',
      runId: `dsh_hil_deny_${Date.now()}`, reportLanguage: 'en', hil: denyHil,
    });
    const events1 = await drain(r1.query, { timeoutMs: 45000 });
    assert.equal(findResult(events1).subtype, 'success');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].kind, 'approval');
    assert.equal(requests[0].harness, 'dsh');
    assert.equal(requests[0].nativeMethod, 'session/request_permission');
    assert.match(readFileSync(traceFile, 'utf-8'), /PERM .*"outcome":"rejected"/);

    resetTrace();
    const allowHil = {
      request: async () => ({ status: 'answered', response: { approved: true } }),
    };
    const r2 = dshClient.startDiagnosis({
      analysisTarget: { mode: 'resume' }, userQuestion: 'q', sceneName: 't',
      runId: `dsh_hil_allow_${Date.now()}`, reportLanguage: 'en', hil: allowHil,
    });
    const events2 = await drain(r2.query, { timeoutMs: 45000 });
    assert.equal(findResult(events2).subtype, 'success');
    assert.match(readFileSync(traceFile, 'utf-8'), /PERM .*"outcome":"selected".*"optionId":"allow_once"/);
  });

  test('cancelled HIL maps to ACP outcome cancelled', async () => {
    resetTrace();
    const hil = { request: async () => ({ status: 'cancelled', response: { cancelled: true } }) };
    const r = dshClient.startChatTurn({ runId: `dsh_hil_cancel_${Date.now()}`, prompt: 'hi', hil });
    const events = await drain(r.query, { timeoutMs: 45000 });
    assert.equal(findResult(events).subtype, 'success');
    assert.match(readFileSync(traceFile, 'utf-8'), /PERM .*"outcome":"cancelled"/);
  });
});

describe('Codex approval HIL (auto_approve=false)', () => {
  let prevAuto;
  before(() => {
    process.env[commandEnvKey('codex')] = makeCliShim(CODEX_FIXTURE, 'codex', { name: 'fake-codex-hil' });
    invalidateBinaryCache('codex');
    const cfg = ensureEngineCfg('codex');
    prevAuto = cfg.auto_approve;
    cfg.auto_approve = false;
  });
  after(() => {
    ensureEngineCfg('codex').auto_approve = prevAuto;
    delete process.env[commandEnvKey('codex')];
    invalidateBinaryCache('codex');
  });

  test('human approval/denial maps to codex accept/decline', async () => {
    resetTrace();
    const requests = [];
    const approveHil = {
      request: async (req) => {
        requests.push(req);
        return { status: 'answered', response: { approved: true } };
      },
    };
    const r1 = codexStartChatTurn({ runId: `codex_hil_allow_${Date.now()}`, prompt: 'hi', hil: approveHil });
    const events1 = await drain(r1.query, { timeoutMs: 45000 });
    assert.equal(findResult(events1).subtype, 'success');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].kind, 'approval');
    assert.equal(requests[0].harness, 'codex');
    assert.match(readFileSync(traceFile, 'utf-8'), /APPROVAL .*"decision":"accept"/);

    resetTrace();
    const denyHil = { request: async () => ({ status: 'answered', response: { approved: false } }) };
    const r2 = codexStartChatTurn({ runId: `codex_hil_deny_${Date.now()}`, prompt: 'hi', hil: denyHil });
    const events2 = await drain(r2.query, { timeoutMs: 45000 });
    assert.equal(findResult(events2).subtype, 'success');
    assert.match(readFileSync(traceFile, 'utf-8'), /APPROVAL .*"decision":"decline"/);
  });
});

describe('OpenCode question/permission event routing', () => {
  test('question.asked → questionAsked; permission.asked → permissionAsked', () => {
    const calls = [];
    const ctx = {
      permissionAsked: (p) => calls.push(['permission', p]),
      questionAsked: (p) => calls.push(['question', p]),
      text: () => {}, flushText: () => {}, flushAll: () => {}, toolUse: () => {}, toolResult: () => {},
      result: () => {}, unknown: () => {},
    };
    mapOpenCodeEvent({ type: 'permission.asked', properties: { id: 'perm1', sessionID: 's1' } }, ctx);
    mapOpenCodeEvent({
      type: 'question.asked',
      properties: {
        id: 'q1', sessionID: 's1',
        questions: [{ question: 'Which?', header: 'Line', options: [{ label: 'A', description: '' }, { label: 'B', description: '' }], multiple: false }],
      },
    }, ctx);
    assert.equal(calls.length, 2);
    assert.equal(calls[0][0], 'permission');
    assert.equal(calls[0][1].id, 'perm1');
    assert.equal(calls[1][0], 'question');
    assert.equal(calls[1][1].id, 'q1');
  });
});
