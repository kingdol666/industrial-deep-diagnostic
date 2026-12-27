// idd_linedata — authorized self-fetch: named sources for the run's line,
// per-attempt budget, landing inside the run's 00_input/data, typed failures
// with hints. URL input is structurally impossible (no parameter accepts one).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dbDir = mkdtempSync(join(tmpdir(), 'idd-line-data-'));
process.env.DATABASE_PATH = join(dbDir, 'test.sqlite');
process.env.DATA_DIR = '.tmp-line-data-stage';

const { createLineDataModule } = await import('../src/tools/modules/line-data.mjs');
const { createToolRegistry } = await import('../src/tools/registry.mjs');
const { createToolMcpServer } = await import('../src/tools/server.mjs');
const { errorEntry } = await import('../src/services/line-api/errors.mjs');
const { config, PROJECT_ROOT } = await import('../../../config/loader.mjs');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');

const LINE = '11111111-1111-4111-8111-111111111111';
const run = (overrides = {}) => ({ run_id: 'ld_run', harness: 'omp', scene_name: 'line_a', line_id: LINE, ...overrides });
const actor = { id: 197, username: 'ld_user', role: 'user' };

/** The catalog's status/retryable/hint travel with the code. */
const typed = (code, extra = () => true) => (err) => err?.code === code
  && err.status === errorEntry(code).status
  && err.retryable === errorEntry(code).retryable
  && typeof err.hint === 'string'
  && extra(err);

const previousIngestRoot = config.integrations?.ingest_root;
// Point the managed data root at a scratch folder inside the project.
config.integrations = { ...(config.integrations || {}), ingest_root: '.tmp-line-data-stage' };

after(async () => {
  config.integrations = { ...(config.integrations || {}), ...(previousIngestRoot === undefined ? {} : { ingest_root: previousIngestRoot }) };
  const { db } = await import('../src/db/database.mjs');
  try { db.close(); } catch { /* already closed */ }
  rmSync(join(PROJECT_ROOT, '.tmp-line-data-stage'), { recursive: true, force: true });
  rmSync(dbDir, { recursive: true, force: true });
});

function moduleWith({ lineId = LINE, pulls = [], runDir = null, who = actor, sources } = {}) {
  const calls = [];
  const mod = createLineDataModule({
    run: run({ line_id: lineId }),
    actor: who,
    resolveRunDir: () => runDir,
    sources: () => (sources ?? [
      {
        source_id: 'line_a_dcs', format: 'csv', name: 'A 线 DCS', description: '纵拉段趋势', profile: 'window',
        default_line_id: lineId, default_intent: 'quick-screen',
        time_range: { start_param: 'from', end_param: 'to', default_hours: 1 },
        param_specs: [
          { name: 'from', in: 'body', type: 'datetime', required: false },
          { name: 'to', in: 'body', type: 'datetime', required: false },
          { name: 'tag', in: 'query', type: 'string', required: true, description: '位号' },
        ],
      },
      { source_id: 'other_line', format: 'csv', default_line_id: '22222222-2222-4222-8222-222222222222' },
      { source_id: 'disabled_src', format: 'csv', default_line_id: lineId, enabled: false },
    ]),
    pull: async (input) => {
      calls.push(input);
      const item = pulls.shift() ?? { ok: true, data_path: 'data/ingest/x.csv', validation: { rows: 10 } };
      return item;
    },
  });
  return { mod, calls };
}

const tool = (mod, name) => mod.tools.find((entry) => entry.name === name);

test('line-data module registers the three tools; only this line\'s enabled sources are visible', () => {
  const { mod } = moduleWith();
  const registry = createToolRegistry([mod]);
  assert.deepEqual(
    [...registry.fullNames].sort(),
    ['idd_linedata.fetch_window', 'idd_linedata.list_sources', 'idd_linedata.stage_to_run'],
  );
  const result = tool(mod, 'list_sources').handler({});
  assert.equal(result.ok, true);
  assert.equal(result.max_fetches, 8);
  assert.deepEqual(result.sources.map((source) => source.source_id), ['line_a_dcs']);
  const [card] = result.sources;
  assert.equal(card.url, undefined, 'no URL leak');
  assert.equal(card.name, 'A 线 DCS');
  assert.equal(card.profile, 'window');
  assert.deepEqual(card.params.map((param) => [param.name, param.required]), [['from', false], ['to', false], ['tag', true]], 'typed parameters');
  assert.equal(card.time_range.default_hours, 1);
  assert.equal(result.sources.some((source) => source.source_id === 'disabled_src'), false, 'a disabled source is not offered');
});

test('without an authorized actor nothing is listed — the agent never sees a source it could not pull', () => {
  const { mod } = moduleWith({ who: null });
  assert.deepEqual(tool(mod, 'list_sources').handler({}).sources, []);
  const unbound = moduleWith({ lineId: null, who: actor }).mod;
  assert.deepEqual(tool(unbound, 'list_sources').handler({}).sources, []);
  assert.match(unbound.prompt({}), /no authorized production line/);
});

test('the system-prompt index lists this line\'s sources with their parameters', () => {
  const { mod } = moduleWith();
  const text = mod.prompt({});
  // The index states the calling standard: only agent params are listed, with
  // their location, required ones starred; fixed params are named as fixed.
  assert.match(text, /- `line_a_dcs` — A 线 DCS: 纵拉段趋势 \[window · default 1h · agent params: tag\*\(query\)\]/);
  assert.equal(text.includes('other_line'), false);
  assert.match(text, /never pass/i);
  assert.match(text, /00_input\/data/);
  assert.match(moduleWith({ sources: [] }).mod.prompt({}), /No line data source is configured/);
  // A failing registry never blocks the spawn: the index degrades to "call list_sources".
  const broken = createLineDataModule({
    run: run(), actor, sources: () => { throw new Error('db locked'); }, pull: async () => ({}),
  });
  assert.match(broken.prompt({}), /No line data source is configured/);
});

test('fetch_window rejects a foreign source and enforces the per-attempt budget with typed errors', async () => {
  const { mod, calls } = moduleWith();
  const fetch = tool(mod, 'fetch_window');
  await assert.rejects(() => fetch.handler({ source_id: 'other_line' }), typed('LINEAPI_TOOL_UNKNOWN'));
  await assert.rejects(() => fetch.handler({ source_id: 'disabled_src' }), typed('LINEAPI_TOOL_UNKNOWN'));
  for (let i = 0; i < 8; i += 1) await fetch.handler({ source_id: 'line_a_dcs' });
  await assert.rejects(() => fetch.handler({ source_id: 'line_a_dcs' }), typed('LINEAPI_BUDGET_EXCEEDED'));
  assert.equal(calls.length, 8);
  // No run directory yet: the pull lands in the cache and carries no target.
  assert.deepEqual(calls[0], { user: actor, sourceId: 'line_a_dcs', params: undefined, range: undefined, purpose: 'agent', runId: 'ld_run' });
});

test('fetch_window lands inside the run that asked for it and passes the window through', async () => {
  const runDir = join(mkdtempSync(join(tmpdir(), 'idd-line-data-run-')), 'run');
  const { mod, calls } = moduleWith({
    runDir,
    pulls: [{ ok: true, in_run: true, landing: 'run', data_path: 'workspace/diagnostic-runs/r/00_input/data/line_a_dcs-a_b.csv', run_path: '00_input/data/line_a_dcs-a_b.csv' }],
  });
  const fetch = tool(mod, 'fetch_window');
  const out = await fetch.handler({ source_id: 'line_a_dcs', params: { tag: 'TI-101' }, range: { hours: 2 } });
  assert.deepEqual(calls[0], {
    user: actor, sourceId: 'line_a_dcs', params: { tag: 'TI-101' }, range: { hours: 2 }, purpose: 'agent', runId: 'ld_run',
    target: { kind: 'run', runDir },
  });
  assert.equal(out.in_run, true);
  assert.equal(out.data_path, 'workspace/diagnostic-runs/r/00_input/data/line_a_dcs-a_b.csv');
  assert.equal(out.fetch_number, 1);
  assert.equal(out.max_fetches, 8);
});

test('stage_to_run makes a cached window the run\'s fixed screening input', () => {
  const cache = join(PROJECT_ROOT, '.tmp-line-data-stage', 'ingest-x-u1');
  mkdirSync(cache, { recursive: true });
  // The run lives inside the project (as real runs do), so its paths are project-relative.
  const insideRoot = '.tmp-line-data-stage/run-a';
  const runDir = join(PROJECT_ROOT, insideRoot);
  mkdirSync(join(runDir, '00_input'), { recursive: true });
  const csv = 'timestamp,temp_C\n2026-12-01T00:00:00Z,180.1\n';
  writeFileSync(join(cache, 'w.csv'), csv);
  writeFileSync(join(cache, 'w.report_context.json'), '{"schema_version":"1.0"}');
  const { mod } = moduleWith({ runDir, sources: [] });

  const result = tool(mod, 'stage_to_run').handler({ data_path: '.tmp-line-data-stage/ingest-x-u1/w.csv' });
  assert.equal(result.ok, true);
  assert.equal(result.in_run, false);
  assert.equal(result.staged_csv, '00_input/watch_window.csv');
  assert.equal(result.staged_context, '00_input/report_context.json');
  assert.equal(readFileSync(join(runDir, '00_input', 'watch_window.csv'), 'utf8'), csv);
  assert.equal(existsSync(join(runDir, '00_input', 'report_context.json')), true);

  // A window that already sits in this run's 00_input/data is not copied onto
  // itself; the fixed screening input is still produced.
  mkdirSync(join(runDir, '00_input', 'data'), { recursive: true });
  writeFileSync(join(runDir, '00_input', 'data', 'in.csv'), csv);
  writeFileSync(join(runDir, '00_input', 'data', 'in.report_context.json'), '{"schema_version":"1.0","origin":"run"}');
  const inside = tool(mod, 'stage_to_run').handler({ data_path: `${insideRoot}/00_input/data/in.csv` });
  assert.equal(inside.in_run, true);
  assert.equal(inside.staged_csv, '00_input/watch_window.csv');
  assert.equal(readFileSync(join(runDir, '00_input', 'report_context.json'), 'utf8'), '{"schema_version":"1.0"}', 'an existing run context is not overwritten');
  assert.equal(existsSync(join(runDir, '00_input', 'data', 'in.csv')), true, 'the landed dataset stays where fetch_window put it');
});

test('stage_to_run accepts a path only inside the data cache or this run\'s 00_input', () => {
  const runDir = join(mkdtempSync(join(tmpdir(), 'idd-line-data-run-')), 'run');
  const { mod } = moduleWith({ runDir, sources: [] });
  const stage = tool(mod, 'stage_to_run');
  const outside = join(PROJECT_ROOT, '.tmp-line-data-stage-outside', 'secret.csv');
  mkdirSync(join(outside, '..'), { recursive: true });
  writeFileSync(outside, 'x\n');
  try {
    for (const bad of [
      outside, // absolute
      '../.tmp-line-data-stage-outside/secret.csv', // traversal
      '.tmp-line-data-stage-outside/secret.csv', // exists, but outside the data cache
      'config/local.yaml', // exists, outside, and not a dataset
    ]) {
      assert.throws(() => stage.handler({ data_path: bad }), typed('LINEAPI_PARAM_INVALID', (err) => /data_path/.test(err.hint)), bad);
    }
    assert.throws(
      () => stage.handler({ data_path: '.tmp-line-data-stage/missing.csv' }),
      typed('LINEAPI_PARAM_INVALID'),
      'a missing file is the same structured answer',
    );
    assert.equal(existsSync(join(runDir, '00_input', 'watch_window.csv')), false, 'nothing was staged');
  } finally {
    rmSync(join(PROJECT_ROOT, '.tmp-line-data-stage-outside'), { recursive: true, force: true });
  }
});

test('stage_to_run without a run dir is a typed, retryable failure', () => {
  const { mod } = moduleWith({ runDir: null });
  assert.throws(() => tool(mod, 'stage_to_run').handler({ data_path: 'x.csv' }), typed('LINEAPI_WRITE_FAILED'));
});

test('fetch_window without a line-data actor is a typed 403, not a misleading attempt-ended error', async () => {
  const mod = moduleWith({ who: null }).mod;
  await assert.rejects(() => tool(mod, 'fetch_window').handler({ source_id: 'line_a_dcs' }), typed('LINEAPI_UNAUTHORIZED'));
});

test('fetch_window stops once the attempt is no longer active', async () => {
  let active = true;
  const mod = createLineDataModule({
    run: run(), actor, active: () => active, resolveRunDir: () => null,
    sources: () => ([{ source_id: 'line_a_dcs', format: 'csv', default_line_id: LINE }]),
    pull: async () => ({ ok: true, data_path: 'data/ingest/x.csv' }),
  });
  const fetch = tool(mod, 'fetch_window');
  assert.equal((await fetch.handler({ source_id: 'line_a_dcs' })).fetch_number, 1);
  active = false;
  await assert.rejects(() => fetch.handler({ source_id: 'line_a_dcs' }), (e) => e.code === 'LINE_DATA_UNAVAILABLE' && e.status === 404);
});

test('through MCP the agent sees ok:true results and ok:false typed failures with retryable + hint', async (t) => {
  const { lineApiFail } = await import('../src/services/line-api/errors.mjs');
  const pulls = [
    async () => ({ ok: true, in_run: false, data_path: '.tmp-line-data-stage/ingest-x-u1/w.csv', rows: 10 }),
    // A typed engine failure: the pull itself refuses the request.
    async () => { throw lineApiFail('LINEAPI_PARAM_REQUIRED', '缺少必填参数: tag', { param: 'tag' }); },
  ];
  const { mod } = moduleWith({ pulls, pullOverride: null });
  const registry = createToolRegistry([createLineDataModule({
    run: run(), actor, resolveRunDir: () => null,
    sources: () => ([{ source_id: 'line_a_dcs', format: 'csv', default_line_id: LINE }]),
    pull: (input) => pulls.shift()(input),
  })]);
  const configuration = createToolMcpServer(registry.servers({})[0]);
  const client = new Client({ name: 'idd-line-data-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await configuration.instance.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await configuration.instance.close(); });
  const body = (reply) => JSON.parse(reply.content[0].text);

  const pulled = body(await client.callTool({ name: 'fetch_window', arguments: { source_id: 'line_a_dcs', range: { hours: 2 } } }));
  assert.equal(pulled.ok, true);
  assert.equal(pulled.fetch_number, 1);
  assert.equal(pulled.data_path, '.tmp-line-data-stage/ingest-x-u1/w.csv');

  // A typed engine failure keeps its code, message, retryable flag, hint and details.
  const failed = await client.callTool({ name: 'fetch_window', arguments: { source_id: 'line_a_dcs', params: {} } });
  assert.equal(failed.isError, true);
  assert.deepEqual(body(failed), {
    ok: false,
    code: 'LINEAPI_PARAM_REQUIRED',
    message: '缺少必填参数: tag',
    retryable: false,
    hint: '补充 tag，或提供 range',
    details: { param: 'tag' },
  });

  // The module's own typed failures read the same way.
  const unknown = body(await client.callTool({ name: 'fetch_window', arguments: { source_id: 'nope' } }));
  assert.deepEqual(unknown, {
    ok: false,
    code: 'LINEAPI_TOOL_UNKNOWN',
    message: '数据源不存在、已停用或不属于本产线: nope',
    retryable: false,
    hint: '先 list_sources，不要猜测 id',
  });

  // An unexpected error stays redacted to the module fallback.
  const crashing = createToolMcpServer(createToolRegistry([createLineDataModule({
    run: run(), actor, resolveRunDir: () => null,
    sources: () => ([{ source_id: 'any_src', format: 'csv', default_line_id: LINE }]),
    pull: async () => { throw new Error('ECONNREFUSED /srv/secrets/db.pem'); },
  })]).servers({})[0]);
  const crashClient = new Client({ name: 'idd-line-data-crash', version: '1' });
  const [c2, s2] = InMemoryTransport.createLinkedPair();
  await crashing.instance.connect(s2);
  await crashClient.connect(c2);
  t.after(async () => { await crashClient.close(); await crashing.instance.close(); });
  const redacted = await crashClient.callTool({ name: 'fetch_window', arguments: { source_id: 'any_src' } });
  assert.equal(redacted.isError, true);
  assert.equal(redacted.content[0].text.includes('ECONNREFUSED'), false, 'internal detail never reaches the model');
  assert.deepEqual(body(redacted), { code: 'LINE_DATA_UNAVAILABLE' });
});
