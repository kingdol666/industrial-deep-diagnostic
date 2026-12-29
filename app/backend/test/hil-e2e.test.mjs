// Native HIL e2e — boots the real backend with a fake OMP RPC harness that
// emits extension_ui_request ask/form frames. Verifies:
//   · run pauses in awaiting_input without ending the engine stream
//   · snapshot/GET expose pendingHil + hil_request event (form parsed)
//   · POST /api/diagnosis/hil resolves it and the response frame reaches OMP
//   · standalone chat HIL works via /api/chat/hil + history persistence
//   · unattended runs never park: the native prompt is auto-cancelled
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import net from 'node:net';

import { makeCliShim, stopChildTree } from './helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = join(here, '..');
const OMP_FIXTURE = join(here, 'fixtures', 'fake-omp.mjs');
const work = mkdtempSync(join(tmpdir(), 'idd-hil-e2e-'));
const TRACE = join(work, 'omp-trace.jsonl');
const shim = makeCliShim(OMP_FIXTURE, 'omp', { name: 'fake-omp-hil', dir: work });

async function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}
const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const DB_PATH = join(work, 'hil.db');

let server;
let serverLog = '';

async function waitHealthy(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`server not healthy after ${timeoutMs}ms\n${serverLog.slice(-3000)}`);
}

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function waitFor(fn, timeoutMs = 20000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 400)}\n${serverLog.slice(-2000)}`);
}

function traceLines() {
  if (!existsSync(TRACE)) return [];
  return readFileSync(TRACE, 'utf-8').split(/\r?\n/).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

before(async () => {
  server = spawn(process.execPath, [join(backendDir, 'src', 'index.mjs')], {
    cwd: backendDir,
    env: {
      ...process.env,
      PORT: String(PORT),
      SERVER_PORT: String(PORT),
      AUTH_ENABLED: '0',
      DATABASE_PATH: DB_PATH,
      HARNESS_OMP_COMMAND: shim,
      FAKE_OMP_TRACE: TRACE,
      IDD_TRUSTED_KNOWLEDGE_RUNTIME: '0',
      RAG_AUTOSTART: '0',
    },
    windowsHide: true,
  });
  server.stdout.on('data', (d) => { serverLog += d.toString(); });
  server.stderr.on('data', (d) => { serverLog += d.toString(); });
  await waitHealthy();
});

after(async () => {
  if (server && !server.killed) {
    server.kill();
    await new Promise((r) => setTimeout(r, 300));
    try { stopChildTree(server); } catch { /* ignore */ }
  }
});

describe('diagnosis run native HIL', () => {
  test('OMP ask form pauses, is answered via /diagnosis/hil, and resumes in the same process', async () => {
    const { status, json } = await api('POST', '/api/diagnosis/start', {
      harness: 'omp',
      dataPath: 'data/smoke.csv',
      sceneName: 'hil_e2e_form',
      userQuestion: '请先用 ask 工具询问产线再继续',
    });
    assert.equal(status, 200, JSON.stringify(json));
    const runId = json.data.runId;
    const exec = await api('POST', `/api/diagnosis/execute/${runId}`);
    assert.equal(exec.status, 200, JSON.stringify(exec.json));

    const snap = await waitFor(async () => {
      const r = await api('GET', `/api/diagnosis/snapshot/${runId}`);
      const d = r.json?.data;
      return d?.pendingHil ? d : null;
    }, 20000, 'pendingHil on diagnosis run');
    assert.equal(snap.liveStatus, 'awaiting_input');
    assert.equal(snap.pendingHil.kind, 'form');
    assert.equal(snap.pendingHil.harness, 'omp');
    assert.equal(snap.pendingHil.nativeMethod, 'form');
    const lineField = snap.pendingHil.fields.find((f) => f.name === 'line');
    assert.equal(lineField.type, 'radio');
    assert.deepEqual(lineField.options.map((o) => o.label), ['Line A', 'Line B']);
    assert.equal(lineField.options[0].checked, true);
    const notesField = snap.pendingHil.fields.find((f) => f.name === 'notes');
    assert.equal(notesField.type, 'textarea');
    assert.equal(notesField.label, 'Notes (optional)');
    assert.equal(notesField.placeholder, 'Anything to consider?');
    assert.equal(snap.currentQuestion, null, 'non-question HIL is not a legacy question');
    assert.ok(snap.events.some((e) => e.type === 'hil_request' && e.data?.hilId === snap.pendingHil.hilId));
    assert.ok(snap.events.some((e) => e.type === 'tool_use' && e.data?.name === 'ask'));

    const got = await api('GET', `/api/diagnosis/hil/${runId}`);
    assert.equal(got.status, 200);
    assert.equal(got.json.data.pendingHil.hilId, snap.pendingHil.hilId);

    const answer = await api('POST', `/api/diagnosis/hil/${runId}`, {
      hilId: snap.pendingHil.hilId,
      response: { data: { line: 'Line B', notes: 'check drive drift' } },
    });
    assert.equal(answer.status, 200, JSON.stringify(answer.json));
    assert.equal(answer.json.data.answered, true);
    assert.equal(answer.json.data.status, 'answered');

    const after = await waitFor(async () => {
      const r = await api('GET', `/api/diagnosis/snapshot/${runId}`);
      const d = r.json?.data;
      if (!d) return null;
      const settled = d.events.some((e) => e.type === 'hil_result' && e.data?.hilId === snap.pendingHil.hilId);
      return settled && d.liveStatus !== 'awaiting_input' ? d : null;
    }, 20000, 'run resumes after HIL answer');
    assert.equal(after.pendingHil, null);
    const resultEv = after.events.find((e) => e.type === 'hil_result' && e.data?.hilId === snap.pendingHil.hilId);
    assert.equal(resultEv.data.status, 'answered');
    assert.ok(after.events.some((e) => e.type === 'user_message' && /Line B/.test(e.data?.content || '')));

    // The service emits hil_result before the asynchronous RPC write has
    // reached the child. Wait for independent transport evidence too.
    const received = await waitFor(() => traceLines().find((t) => t.kind === 'response'),
      10000, 'fake OMP received the native response');
    assert.deepEqual(received.response.data, { line: 'Line B', notes: 'check drive drift' });
    await api('POST', `/api/diagnosis/stop/${runId}`).catch(() => {});
  });

  test('unattended run auto-cancels native HIL and never parks in awaiting_input', async () => {
    const { status, json } = await api('POST', '/api/diagnosis/start', {
      harness: 'omp',
      dataPath: 'data/smoke.csv',
      sceneName: 'watch_hil_unattended',
      userQuestion: '本轮为定时任务\n【无人值守纪律（必须遵守）】禁止向用户提问',
    });
    assert.equal(status, 200, JSON.stringify(json));
    const runId = json.data.runId;
    await api('POST', `/api/diagnosis/execute/${runId}`);
    const snap = await waitFor(async () => {
      const r = await api('GET', `/api/diagnosis/snapshot/${runId}`);
      const d = r.json?.data;
      if (!d) return null;
      const unattended = d.events.find((e) => e.type === 'hil_request' && e.data?.unattended === true);
      const cancelled = d.events.find((e) => e.type === 'hil_result' && e.data?.response?.reason === 'unattended');
      return unattended && cancelled ? d : null;
    }, 20000, 'unattended HIL auto-cancel');
    assert.equal(snap.pendingHil, null);
    const cancelled = snap.events.find((e) => e.type === 'hil_result' && e.data?.response?.reason === 'unattended');
    assert.equal(cancelled.data.status, 'cancelled');
    assert.ok(snap.events.some((e) => e.type === 'system' && (e.subtype === 'hil_unattended' || e.data?.subtype === 'hil_unattended')));
    const last = await waitFor(() => traceLines().find((t) => t.kind === 'response' && t.response?.cancelled),
      10000, 'fake OMP received the cancellation');
    assert.equal(last.response.cancelled, true);
    await waitFor(async () => {
      const r = await api('GET', `/api/diagnosis/status/${runId}`);
      return ['failed', 'completed', 'stopped'].includes(r.json?.data?.status) ? r.json.data : null;
    }, 20000, 'unattended run settles');
  });
});

describe('standalone chat native HIL', () => {
  test('OMP chat ask form round-trip via /api/chat/hil and history replay', async () => {
    const started = await api('POST', '/api/chat/start', {
      harness: 'omp',
      prompt: 'please ask me a form question first',
    });
    assert.equal(started.status, 200, JSON.stringify(started.json));
    const chatId = started.json.data.chatId;

    const pending = await waitFor(async () => {
      const r = await api('GET', `/api/chat/hil/${chatId}`);
      return r.json?.data?.pendingHil?.kind === 'form' ? r.json.data.pendingHil : null;
    }, 20000, 'chat pendingHil');

    const answered = await api('POST', `/api/chat/hil/${chatId}`, {
      hilId: pending.hilId,
      response: { data: { line: 'Line A', notes: 'chat answer' } },
    });
    assert.equal(answered.status, 200, JSON.stringify(answered.json));
    assert.equal(answered.json.data.status, 'answered');

    const history = await waitFor(async () => {
      const r = await api('GET', `/api/chat/history/${chatId}`);
      const d = r.json?.data;
      if (!d) return null;
      const hasDone = (d.messages || []).some((m) => /Chat\/diagnosis done/.test(m.content || ''));
      return hasDone ? d : null;
    }, 20000, 'chat completion after HIL answer');
    const events = (history.messages || []).map((m) => m.event_type);
    assert.ok(events.includes('hil_request'), 'hil_request persisted for replay');
    assert.ok(events.includes('hil_result'), 'hil_result persisted for replay');
    assert.ok((history.messages || []).some((m) => m.event_type === 'hil_result' && /"status":"answered"/.test(m.content || '')));
    assert.ok((history.messages || []).some((m) => /Line A/.test(m.content || '')));

    const responses = traceLines().filter((t) => t.kind === 'response');
    assert.ok(responses.some((r) => r.response?.data?.notes === 'chat answer'));
    const hilAfter = await api('GET', `/api/chat/hil/${chatId}`);
    assert.equal(hilAfter.json.data.pendingHil, null);
  });
});
