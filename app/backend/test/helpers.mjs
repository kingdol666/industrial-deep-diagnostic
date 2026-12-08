// Test helpers — CLI shims + query draining for the multi-harness test suite.
import { spawn } from 'child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';

const escape = (p) => p.replace(/\\/g, '\\\\');

/**
 * Stop a booted HTTP server and any children it spawned, portably.
 * Windows needs `taskkill /T` (npm-style .cmd shims leave grandchild node
 * processes); POSIX kills the process group. A raw `spawn('taskkill')` on
 * Linux emits an async ENOENT that node:test reports as an uncaughtException.
 */
export function stopChildTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
        .on('error', () => { /* taskkill absent — the process is already gone */ });
    } catch { /* best-effort */ }
    return;
  }
  try { child.kill('SIGKILL'); } catch { /* already dead */ }
  try { process.kill(-child.pid, 'SIGKILL'); } catch { /* no process group */ }
}

/**
 * Create an executable shim that runs `node <fixtureScript> <fixtureArg> %*`
 * and return its absolute path. Windows npm-style: a .cmd wrapper (exercises
 * the cmd.exe /d /s /c spawn path in cli-common).
 */
export function makeCliShim(fixtureScript, fixtureArg, { name, dir = join(tmpdir(), `idd-harness-test`) } = {}) {
  mkdirSync(dir, { recursive: true });
  const scriptPath = fixtureScript.replace(/\\/g, '/');
  if (process.platform === 'win32') {
    const file = join(dir, `${name}.cmd`);
    // %~dp0-free: absolute script path; node resolves forward slashes fine.
    writeFileSync(file, `@node "${scriptPath}" ${fixtureArg} %*\r\n`, 'utf-8');
    return file;
  }
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\nexec node "${scriptPath}" ${fixtureArg} "$@"\n`, 'utf-8');
  try { chmodSync(file, 0o755); } catch { /* ignore */ }
  return file;
}

/** Collect every standardized message a query emits until it closes.
 *  Hard-capped at timeoutMs: the old absolute check only fired when a new
 *  event arrived, so a stalled engine child hung the drain forever. */
export async function drain(query, { timeoutMs = 15000 } = {}) {
  const events = [];
  const iterator = query[Symbol.asyncIterator]();
  let timer = null;
  const deadline = new Promise((resolve) => { timer = setTimeout(() => resolve(false), timeoutMs); });
  try {
    while (true) {
      const next = await Promise.race([iterator.next(), deadline.then(() => null)]);
      if (next === null) throw new Error(`drain timeout — ${events.length} events collected`);
      if (next.done) return events;
      events.push(next.value);
    }
  } finally {
    clearTimeout(timer);
    try { query.close(); } catch { /* already closed */ }
  }
}

export function findEvent(events, type, predicate = () => true) {
  return events.find((e) => e.type === type && predicate(e));
}

/** Engines re-emit init when the engine-side session id lands — take the last. */
export function lastInit(events) {
  const inits = events.filter((e) => e.type === 'system' && e.subtype === 'init');
  return inits[inits.length - 1] || null;
}

export function findResult(events) {
  return events.find((e) => e.type === 'result');
}

export const commandEnvKey = (id) => `HARNESS_${id.toUpperCase()}_COMMAND`;
