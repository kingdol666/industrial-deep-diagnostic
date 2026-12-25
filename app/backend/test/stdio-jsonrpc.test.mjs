// stdio-jsonrpc — the NDJSON JSON-RPC client shared by the resident-session
// engines (codex app-server and the ACP family).
//
// Regression (2026-12-20): a child killed while a write is in flight makes its
// stdin emit `error` (EPIPE) on a later tick. Without a listener that is an
// uncaught exception — fatal for the backend — and the engine-timeout battery
// reported it as "asynchronous activity after the test ended" on the codex
// kill path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Writable } from 'node:stream';
import { createStdioJsonRpc } from '../src/engine/stdio-jsonrpc.mjs';

function fakeProc() {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stdin = new Writable({
    write(_chunk, _encoding, done) { done(); },
  });
  return proc;
}

test('a stdin error after the child died is absorbed (no uncaught error)', () => {
  const proc = fakeProc();
  createStdioJsonRpc(proc, { label: 'fake' });
  // EventEmitter rethrows an `error` event that has no listener.
  assert.doesNotThrow(() => proc.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' })));
});

test('pending requests still fail through exit, not through the stdin listener', async () => {
  const proc = fakeProc();
  const rpc = createStdioJsonRpc(proc, { label: 'fake' });
  const pending = rpc.request('thread/start', {}, { timeoutMs: 0 });
  proc.stdin.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
  assert.equal(rpc.dead, false, 'the stdin listener alone does not mark the client dead');
  proc.emit('exit', 1, null);
  await assert.rejects(pending, { code: 'PROC_EXIT' });
  assert.equal(rpc.dead, true);
});
