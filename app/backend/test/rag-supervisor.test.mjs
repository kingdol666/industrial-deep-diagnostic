// RAG supervisor: an empty knowledge base is auto-indexed before the warmup
// retrieve, so a fresh deployment does not sit at kb_ready=false. Covers the
// engine-bootstrap case seen live on 2026-12-27: a first-ever /index can answer
// "completed" with 0 chunks when the Chroma collection does not exist yet.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../../../config/loader.mjs';

const previousRag = config.rag;
const previousFetch = globalThis.fetch;
const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json' },
});

after(() => {
  globalThis.fetch = previousFetch;
  config.rag = previousRag;
});

/** A fresh module instance per case (the one-attempt flag lives in module state). */
let caseId = 0;
async function supervisorWith(fetchImpl, { autoIndex = true, autostart = true } = {}) {
  config.rag = { autostart, host: '127.0.0.1', port: 65535, auto_index: autoIndex };
  globalThis.fetch = fetchImpl;
  return import(`../src/services/rag-supervisor.mjs?case=${++caseId}`);
}

test('empty KB is auto-indexed once, then the warmup retrieve succeeds', async () => {
  const calls = [];
  let healthCount = 0;
  const { warmupVerify, ragSnapshot } = await supervisorWith(async (url, opts = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '');
    calls.push(`${opts.method || 'GET'} ${path}`);
    if (path === '/health') {
      healthCount += 1;
      return json(healthCount === 1
        ? { status: 'healthy', kb_ready: false, total_chunks: 0 }
        : { status: 'healthy', kb_ready: true, total_chunks: 7 });
    }
    if (path === '/index') {
      assert.equal(opts.method, 'POST');
      assert.deepEqual(JSON.parse(opts.body), { rebuild: false });
      return json({ status: 'completed', indexed_sources: 2, total_chunks_in_kb: 7, errors: [] });
    }
    if (path === '/retrieve') {
      const body = JSON.parse(opts.body);
      assert.equal(body.mode, 'local_only', 'warmup must not depend on web search');
      return json({ retrieval_run_id: 'r', chunks: [] });
    }
    return json({ detail: 'not found' }, 404);
  });
  await warmupVerify();
  assert.deepEqual(calls, ['GET /health', 'POST /index', 'GET /health', 'POST /retrieve']);
  assert.equal(ragSnapshot().warmed, true);
});

test('a first /index that yields 0 chunks gets exactly one rebuild fallback (engine bootstrap)', async () => {
  const calls = [];
  let healthCount = 0;
  const { warmupVerify, ragSnapshot } = await supervisorWith(async (url, opts = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '');
    calls.push(`${opts.method || 'GET'} ${path}`);
    if (path === '/health') {
      healthCount += 1;
      return json(healthCount === 1
        ? { status: 'healthy', kb_ready: false, total_chunks: 0 }
        : { status: 'healthy', kb_ready: true, total_chunks: 7 });
    }
    if (path === '/index') {
      const { rebuild } = JSON.parse(opts.body);
      // Older engine: a non-rebuild index on a fresh KB silently created nothing.
      return json({ status: rebuild ? 'completed' : 'empty', indexed_sources: 2, total_chunks_in_kb: rebuild ? 7 : 0, errors: [] });
    }
    if (path === '/retrieve') return json({ retrieval_run_id: 'r', chunks: [] });
    return json({ detail: 'not found' }, 404);
  });
  await warmupVerify();
  assert.deepEqual(calls, [
    'GET /health', 'POST /index', 'POST /index', 'GET /health', 'POST /retrieve',
  ], 'one plain index, one rebuild, then health + retrieve — never more');
  assert.equal(ragSnapshot().warmed, true);
});

test('still empty after the fallback, auto_index off, or autostart off: no index beyond policy, no retrieve', async () => {
  // autostart off = this process does not manage RAG: it must never index or
  // rebuild a shared engine's knowledge base, even if the probe sees it empty.
  for (const options of [{}, { autoIndex: false }, { autostart: false }]) {
    const calls = [];
    const { warmupVerify, ragSnapshot } = await supervisorWith(async (url, opts = {}) => {
      const path = String(url).replace(/^https?:\/\/[^/]+/, '');
      calls.push(`${opts.method || 'GET'} ${path}`);
      if (path === '/health') return json({ status: 'healthy', kb_ready: false, total_chunks: 0 });
      if (path === '/index') return json({ status: 'empty', indexed_sources: 0, total_chunks_in_kb: 0, errors: [] });
      return json({ detail: 'not found' }, 404);
    }, options);
    await warmupVerify();
    assert.equal(calls.includes('POST /retrieve'), false, JSON.stringify(options));
    assert.equal(ragSnapshot().warmed, false);
    const indexCalls = calls.filter((c) => c === 'POST /index').length;
    const expected = options.autoIndex === false || options.autostart === false ? 0 : 2;
    assert.equal(indexCalls, expected, JSON.stringify(options));
  }
});

test('autostart off: a healthy shared engine is reported, but never warmed up (no retrieval logged by a side process)', async () => {
  // Regression batteries run with RAG_AUTOSTART=0 next to the real engine.
  // Their /api/health probes used to fire the warmup retrieve into the shared
  // engine's retrieval log (8 warmup rows per battery on 2026-12-27).
  const calls = [];
  const { ragHealthCheck, ragSnapshot, ensureRagStarted } = await supervisorWith(async (url, opts = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '');
    calls.push(`${opts.method || 'GET'} ${path}`);
    return json(path === '/health'
      ? { status: 'healthy', kb_ready: true, total_chunks: 71 }
      : { retrieval_run_id: 'r', chunks: [] });
  }, { autostart: false });
  const first = await ragHealthCheck();
  const second = await ragHealthCheck();
  assert.equal(first.status, 'disabled', 'ensureRagStarted has not adopted the external engine yet');
  await ensureRagStarted();
  const adopted = await ragHealthCheck();
  assert.equal(adopted.status, 'ok');
  assert.equal(adopted.mode, 'external');
  assert.equal(adopted.warmed, null, 'a side process does not verify the retrieval path');
  assert.equal(second.warmed ?? null, null);
  assert.equal(calls.includes('POST /retrieve'), false, calls.join(', '));
  assert.equal(calls.includes('POST /index'), false);
  assert.equal(ragSnapshot().warmed, null);
});
