// rag-supervisor.mjs — auto-start / adopt / health / shutdown for the RAG
// retrieval engine (rag-retrieval-engine/, FastAPI + ChromaDB on :8764).
//
// Why: the analysis-auto pipeline gates RAG on `curl http://localhost:8764/health`
// (Step 0 pre-check, SKILL.md). The engine was a manual startup step, so every
// run silently degraded to the parameter_to_physics fallback. This supervisor
// starts the engine with the backend (config.rag.autostart), adopts an already
// healthy instance instead of double-spawning, surfaces live status in
// /api/health, and reaps the managed child on shutdown — an orphaned RAG holds
// the ChromaDB sqlite lock the same way orphaned omp processes hold session
// file locks.
import { spawn } from 'child_process';
import { existsSync } from 'fs';
import { join } from 'path';
import { config, PROJECT_ROOT } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';

const RAG_DIR = join(PROJECT_ROOT, 'rag-retrieval-engine');

function ragSettings() {
  const cfg = config.rag || {};
  const isWin = process.platform === 'win32';
  const defaultPython = isWin
    ? join(RAG_DIR, '.venv', 'Scripts', 'python.exe')
    : join(RAG_DIR, '.venv', 'bin', 'python');
  return {
    autostart: cfg.autostart !== false,
    host: cfg.host || '127.0.0.1',
    port: Number(cfg.port) || 8764,
    startupTimeoutMs: Number(cfg.startup_timeout_ms) > 0 ? Number(cfg.startup_timeout_ms) : 45000,
    python: cfg.python || (existsSync(defaultPython) ? defaultPython : 'python'),
    healthTtlMs: 15000,
  };
}

// Bumped by every spawnManaged() call; a stale exit handler must not clobber
// the state of a newer attempt (adoption probe included).
let spawnGeneration = 0;

const state = {
  status: 'disabled', // disabled | starting | ok | down
  mode: 'disabled',   // disabled | managed | external
  pid: null,
  startedAt: null,
  lastError: null,
  warmed: null,       // null=unknown, true/false after the warmup retrieve
  warmupEmptyLogged: false,
  child: null,
  stderrTail: '',
};

let lastProbe = { at: 0, ok: false };
let warmupAttempts = 0;

function healthUrl() {
  const s = ragSettings();
  return `http://${s.host}:${s.port}/health`;
}

async function probe(timeoutMs = 1500) {
  try {
    const res = await fetch(healthUrl(), { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok;
  } catch {
    return false;
  }
}

/** Live health with a small TTL cache so /api/health stays cheap. */
export async function ragHealthCheck() {
  const s = ragSettings();
  const now = Date.now();
  if (state.status === 'disabled') {
    return { status: 'disabled', mode: 'disabled', port: s.port, detail: 'rag.autostart=false and not externally healthy' };
  }
  if (now - lastProbe.at < s.healthTtlMs && state.status !== 'starting') {
    return snapshot();
  }
  const ok = await probe(1200);
  lastProbe = { at: Date.now(), ok };
  if (state.status === 'starting' && ok) {
    state.status = 'ok';
  } else if ((state.status === 'ok' || state.status === 'external-ok') && !ok && state.mode === 'managed' && state.child && state.child.exitCode !== null) {
    state.status = 'down';
    state.lastError = `managed RAG exited with code ${state.child.exitCode}`;
  }
  // The first warmup can time out while the embedding model cold-loads; retry
  // a bounded number of times so the flag converges on reality.
  if (state.status === 'ok' && state.warmed !== true && warmupAttempts < 3) {
    warmupAttempts += 1;
    void warmupVerify();
  }
  return snapshot();
}

function snapshot() {
  const s = ragSettings();
  const out = {
    status: state.status,
    mode: state.mode,
    port: s.port,
    pid: state.pid,
    warmed: state.warmed,
  };
  if (state.startedAt) out.uptime_ms = Date.now() - state.startedAt;
  if (state.lastError) out.detail = state.lastError;
  return out;
}

/** Best-effort deep check: one real /retrieve so "usable" means the retrieval
 * path (ChromaDB + embedding model) actually answers, not just /health. */
async function warmupVerify() {
  // An empty knowledge base has nothing to retrieve; /retrieve would cold-load
  // the embedding model and can hang until timeout. Skip it instead of logging
  // a misleading failure on every boot/first health poll.
  try {
    const healthRes = await fetch(`http://${ragSettings().host}:${ragSettings().port}/health`, {
      signal: AbortSignal.timeout(5000),
    });
    if (healthRes.ok) {
      const health = await healthRes.json().catch(() => null);
      if (health && (health.kb_ready === false || Number(health.total_chunks || 0) === 0)) {
        state.warmed = false;
        if (!state.warmupEmptyLogged) {
          state.warmupEmptyLogged = true;
          logger.info('RAG knowledge base is empty — skipping warmup retrieve until knowledge is indexed', { context: 'RagSupervisor' });
        }
        return;
      }
    }
  } catch { /* health probe failed — fall through to the real retrieve */ }
  try {
    const res = await fetch(`http://${ragSettings().host}:${ragSettings().port}/retrieve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenario: 'BOPET film production line stability', top_k: 3 }),
      signal: AbortSignal.timeout(15000),
    });
    state.warmed = res.ok;
    if (res.ok) logger.info('RAG warmup retrieve OK (ChromaDB path verified)', { context: 'RagSupervisor' });
    else logger.warn(`RAG warmup retrieve HTTP ${res.status}`, { context: 'RagSupervisor' });
  } catch (err) {
    state.warmed = false;
    logger.warn(`RAG warmup retrieve failed: ${err.message}`, { context: 'RagSupervisor' });
  }
}

function resolvePython() {
  const s = ragSettings();
  if (s.python && s.python !== 'python' && existsSync(s.python)) return s.python;
  // venv missing → fall back to PATH python (start.mjs installs deps into the
  // venv; a bare interpreter only works if chromadb etc. are importable).
  return 'python';
}

/**
 * A managed child can lose the port race to a later starter (the CLI starts
 * `rag` after the backend). The loser exits before the winner finishes
 * booting, so one probe at exit is too early — keep probing for a bounded
 * window and adopt the healthy instance when it appears.
 */
function scheduleAdoptionProbe(generation, { attempts = 15, intervalMs = 2000 } = {}) {
  let tries = 0;
  const timer = setInterval(async () => {
    if (generation !== spawnGeneration || state.child) { clearInterval(timer); return; }
    if (await probe(1200)) {
      if (generation !== spawnGeneration || state.child) { clearInterval(timer); return; }
      const s = ragSettings();
      state.status = 'ok';
      state.mode = 'external';
      state.lastError = null;
      logger.info(`RAG engine healthy on :${s.port} (adopted external instance)`, { context: 'RagSupervisor' });
      void warmupVerify();
      clearInterval(timer);
      return;
    }
    tries += 1;
    if (tries >= attempts) clearInterval(timer);
  }, intervalMs);
  timer.unref?.();
}

async function spawnManaged() {
  const generation = ++spawnGeneration;
  const s = ragSettings();
  const python = resolvePython();
  state.status = 'starting';
  state.mode = 'managed';
  state.lastError = null;
  state.stderrTail = '';
  logger.info(`Auto-starting RAG engine: ${python} server.py (cwd=${RAG_DIR})`, { context: 'RagSupervisor' });
  const child = spawn(python, ['server.py'], {
    cwd: RAG_DIR,
    windowsHide: true,
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
  });
  state.child = child;
  state.pid = child.pid;
  state.startedAt = Date.now();
  child.stderr?.on('data', (d) => { state.stderrTail = (state.stderrTail + d.toString()).slice(-4000); });
  child.stdout?.on('data', () => { /* drain */ });
  child.on('exit', (code) => {
    if (state.child !== child) return;
    state.child = null;
    state.pid = null;
    // A concurrent starter can win the port race: `ind-diag start --all`
    // force-evicts 8764 and starts its own engine AFTER the backend spawned
    // this managed child. If something healthy now answers /health, adopt it
    // instead of reporting the backend down (the RAG engine is up either way).
    void (async () => {
      if (generation !== spawnGeneration) return; // a newer spawn owns the state
      if (await probe(1500)) {
        if (generation !== spawnGeneration) return;
        state.status = 'ok';
        state.mode = 'external';
        state.lastError = null;
        logger.info(`RAG engine healthy on :${s.port} (external; managed child exited code=${code})`, { context: 'RagSupervisor' });
        void warmupVerify();
        return;
      }
      logger.warn(`Managed RAG process exited (code=${code})`, { context: 'RagSupervisor' });
      if (generation === spawnGeneration && (state.status === 'starting' || state.status === 'ok')) {
        state.status = 'down';
        state.lastError = `rag engine exited (code=${code})${state.stderrTail ? `: ${state.stderrTail.slice(-200)}` : ''}`;
        scheduleAdoptionProbe(generation);
      }
    })();
  });

  const deadline = Date.now() + s.startupTimeoutMs;
  while (Date.now() < deadline) {
    if (state.child !== child) return; // exited — exit handler already recorded the failure
    if (await probe(1200)) {
      state.status = 'ok';
      lastProbe = { at: Date.now(), ok: true };
      logger.info(`RAG engine healthy on :${s.port} (managed, pid=${child.pid})`, { context: 'RagSupervisor' });
      void warmupVerify();
      return;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  state.status = 'down';
  state.lastError = `RAG /health not ready within ${s.startupTimeoutMs}ms${state.stderrTail ? `: ${state.stderrTail.slice(-300)}` : ''}`;
  logger.error(state.lastError, { context: 'RagSupervisor' });
  scheduleAdoptionProbe(generation);
}

/**
 * Boot hook (fire-and-forget): adopt a healthy external instance, otherwise
 * spawn the managed one. Never throws — failures land in state + logs and are
 * surfaced through /api/health and the honest in-pipeline degradation.
 */
export async function ensureRagStarted() {
  const s = ragSettings();
  if (!s.autostart) {
    // Even with autostart off, reflect an externally running engine.
    if (await probe(1200)) { state.status = 'ok'; state.mode = 'external'; }
    else { state.status = 'disabled'; state.mode = 'disabled'; }
    return;
  }
  if (await probe(1200)) {
    state.status = 'ok';
    state.mode = 'external'; // adopted — we did not spawn it, so shutdown must not kill it
    lastProbe = { at: Date.now(), ok: true };
    logger.info(`RAG engine already healthy on :${s.port} — adopted (not managed)`, { context: 'RagSupervisor' });
    return;
  }
  await spawnManaged();
}

/** Kill ONLY the managed child; an adopted external engine is not ours to stop. */
export function stopRag() {
  if (state.mode !== 'managed' || !state.child) return false;
  try {
    state.child.kill();
    logger.info('Managed RAG engine stopped', { context: 'RagSupervisor' });
    return true;
  } catch (err) {
    logger.warn(`Failed to stop managed RAG: ${err.message}`, { context: 'RagSupervisor' });
    return false;
  }
}

export function ragSnapshot() {
  return snapshot();
}

export { healthUrl };
