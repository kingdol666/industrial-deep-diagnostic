// Restart recovery for native HIL:
//   · a diagnosis run paused in awaiting_input keeps its recoverable pending HIL
//     after a backend crash/restart; answering it resumes the stored session
//     with the structured answer as a follow-up (recovered:true);
//   · a chat HIL prompt whose live process is gone is closed as cancelled on
//     startup (server_restart) and any leftover active chat row is stopped.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import net from 'node:net';

import { makeCliShim, stopChildTree } from './helpers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const backendDir = join(here, '..');
const OMP_FIXTURE = join(here, 'fixtures', 'fake-omp.mjs');
const work = mkdtempSync(join(tmpdir(), 'idd-hil-recovery-'));
const TRACE = join(work, 'omp-trace.jsonl');
const shim = makeCliShim(OMP_FIXTURE, 'omp', { name: 'fake-omp-recovery', dir: work });

function freePort() {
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
const DB_PATH = join(work, 'hil-recovery.db');
let server = null;
let serverLog = '';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitHealthy(timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (res.ok) return;
    } catch { /* not up yet */ }
    await delay(400);
  }
  throw new Error(`server not healthy after ${timeoutMs}ms\n${serverLog.slice(-3000)}`);
}

async function startServer() {
  serverLog = '';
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
}

async function killServer({ crash = false } = {}) {
  const proc = server;
  server = null;
  if (!proc) return;
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  // Windows taskkill /T can terminate OMP first, giving the still-running
  // server time to persist a real CLI failure. Crash the server itself;
  // fake-omp.mjs exits on stdin EOF when its parent vanishes.
  if (crash) proc.kill('SIGKILL');
  else stopChildTree(proc);
  await Promise.race([exited, delay(5000)]);
  if (proc.exitCode === null) {
    try { proc.kill('SIGKILL'); } catch { /* ignore */ }
  }
  await delay(500);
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
    await delay(250);
  }
  throw new Error(`timeout waiting for ${label}; last=${JSON.stringify(last)?.slice(0, 400)}\n${serverLog.slice(-2000)}`);
}

function traceLines() {
  if (!existsSync(TRACE)) return [];
  return readFileSync(TRACE, 'utf-8').split(/\r?\n/).filter(Boolean).map((l) => {
    try { return JSON.parse(l); } catch { return null; }
  }).filter(Boolean);
}

before(startServer);

after(async () => {
  await killServer();
  try { rmSync(work, { recursive: true, force: true }); } catch { /* best-effort */ }
});

describe('native HIL restart recovery', () => {
  test('diagnosis awaiting_input answer resumes session; orphaned chat HIL closes as cancelled', async () => {
    // 1. Create both a diagnosis HIL pause and a standalone chat HIL pause.
    const startedRun = await api('POST', '/api/diagnosis/start', {
      harness: 'omp',
      dataPath: 'data/smoke.csv',
      sceneName: 'hil_recovery',
      userQuestion: '请先用 ask 工具询问产线再继续',
    });
    assert.equal(startedRun.status, 200, JSON.stringify(startedRun.json));
    const runId = startedRun.json.data.runId;
    const exec = await api('POST', `/api/diagnosis/execute/${runId}`);
    assert.equal(exec.status, 200, JSON.stringify(exec.json));

    const snapBefore = await waitFor(async () => {
      const r = await api('GET', `/api/diagnosis/snapshot/${runId}`);
      const d = r.json?.data;
      return d?.pendingHil?.kind === 'form' ? d : null;
    }, 20000, 'diagnosis pendingHil before restart');

    const startedChat = await api('POST', '/api/chat/start', {
      harness: 'omp',
      prompt: 'please ask me a form question first',
    });
    assert.equal(startedChat.status, 200, JSON.stringify(startedChat.json));
    const chatId = startedChat.json.data.chatId;
    const chatPending = await waitFor(async () => {
      const r = await api('GET', `/api/chat/hil/${chatId}`);
      return r.json?.data?.pendingHil?.kind === 'form' ? r.json.data.pendingHil : null;
    }, 20000, 'chat pendingHil before restart');

    // 2. Crash the backend (simulates a production server restart mid-prompt).
    await killServer({ crash: true });
    await startServer();

    // 3. Diagnosis: pending prompt survives as recoverable; answering resumes the session.
    const snapAfter = await api('GET', `/api/diagnosis/snapshot/${runId}`);
    assert.equal(snapAfter.status, 200, JSON.stringify(snapAfter.json));
    assert.equal(snapAfter.json.data.liveStatus, 'awaiting_input');
    assert.equal(snapAfter.json.data.pendingHil?.hilId, snapBefore.pendingHil.hilId);
    assert.equal(snapAfter.json.data.pendingHil?.kind, 'form');

    const answer = await api('POST', `/api/diagnosis/hil/${runId}`, {
      hilId: snapBefore.pendingHil.hilId,
      response: { data: { line: 'Line B', notes: 'recovered answer' } },
    });
    assert.equal(answer.status, 200, JSON.stringify(answer.json));
    assert.equal(answer.json.data.answered, true);
    assert.equal(answer.json.data.status, 'answered');

    const recovered = await waitFor(async () => {
      const r = await api('GET', `/api/diagnosis/snapshot/${runId}`);
      const d = r.json?.data;
      if (!d) return null;
      const resultEv = (d.events || []).find((e) => e.type === 'hil_result'
        && e.data?.hilId === snapBefore.pendingHil.hilId
        && e.data?.recovered === true);
      const userEv = (d.events || []).find((e) => e.type === 'user_message' && /Line B/.test(e.data?.content || ''));
      return resultEv && userEv ? { resultEv, userEv } : null;
    }, 20000, 'restart-recovered HIL result');
    assert.equal(recovered.resultEv.data.status, 'answered');
    assert.match(recovered.userEv.data.content, /recovered answer/);

    const resumedPrompt = await waitFor(() => {
      const prompts = traceLines().filter((t) => t.kind === 'prompt');
      return prompts.find((p) => /Line B/.test(p.preview || '')) || null;
    }, 20000, 'resumed OMP prompt carrying the structured answer');
    assert.ok(/recovered answer/.test(resumedPrompt.preview || ''), 'resumed prompt includes the full form answer');
    const spawns = traceLines().filter((t) => t.kind === 'spawn');
    assert.ok(spawns.some((s) => (s.args || []).some((a) => a.startsWith('--resume=') || a === '-c')),
      'recovery resumes the stored OMP session instead of starting a fresh run');

    await api('POST', `/api/diagnosis/stop/${runId}`).catch(() => {});
    await waitFor(async () => {
      const r = await api('GET', `/api/diagnosis/status/${runId}`);
      return ['failed', 'completed', 'stopped'].includes(r.json?.data?.status) ? r.json.data : null;
    }, 10000, 'recovered run settles after stop');

    // 4. Chat: persisted prompt was cancelled at startup and the chat row is stopped.
    const chatHilAfter = await api('GET', `/api/chat/hil/${chatId}`);
    assert.equal(chatHilAfter.status, 200, JSON.stringify(chatHilAfter.json));
    assert.equal(chatHilAfter.json.data.pendingHil, null);

    const history = await api('GET', `/api/chat/history/${chatId}`);
    assert.equal(history.status, 200, JSON.stringify(history.json));
    const messages = history.json.data?.messages || [];
    const closed = messages.find((m) => m.event_type === 'hil_result' && /server_restart/.test(m.content || ''));
    assert.ok(closed, 'orphaned chat HIL closed as server_restart');
    assert.ok(closed.content.includes(chatPending.hilId), 'closed the persisted chat HIL id');

    const info = await api('GET', `/api/chat/info/${chatId}`);
    assert.equal(info.status, 200, JSON.stringify(info.json));
    assert.equal(info.json.data?.active, false);
    assert.equal(info.json.data?.status, 'stopped');
  });
});
