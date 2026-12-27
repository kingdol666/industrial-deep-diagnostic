// Agent-side data path, wired as the run binds it: bindToolRuntime mounts
// idd_linedata, the catalog indexes this line's sources, fetch_window lands the
// CSV inside the run's 00_input/data and returns its path, and a typed failure
// reaches the model as { ok:false, code, retryable, hint }. Loopback fake plant
// API admitted through the configured allowlist (the real code path).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

const TEST_DATA_DIR = `.tmp-line-api-agent-${process.pid}`;
const dbDir = mkdtempSync(join(tmpdir(), 'idd-line-api-agent-'));
process.env.DATABASE_PATH = join(dbDir, 'test.sqlite');
process.env.DATA_DIR = TEST_DATA_DIR;

const { config, PROJECT_ROOT } = await import('../../../config/loader.mjs');
config.data.dir = TEST_DATA_DIR;
mkdirSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true });

const { db } = await import('../src/db/database.mjs');
const { bindToolRuntime } = await import('../src/services/tool-runtime.service.mjs');

const LINE = '7d5a0008-0000-4000-8000-000000000008';
const OTHER_LINE = '7d5a0009-0000-4000-8000-000000000009';
const actor = { id: 940001, username: 'agent-tools-user', role: 'user' };
db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?, 'agent-tools-user', 'x', 'user')").run(actor.id);
for (const lineId of [LINE, OTHER_LINE]) {
  db.prepare('INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?, ?, ?)').run(lineId, `line-${lineId.slice(0, 8)}`, actor.id);
}
db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?, ?, 'run')").run(LINE, actor.id);

const NOW = Date.now();
let seenBody = null;
const api = await new Promise((resolve) => {
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seenBody = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
    if (req.headers.authorization !== 'Bearer agent-secret') {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end('{"message":"unauthorized"}');
      return;
    }
    const lines = ['time,temp_C,pressure_bar'];
    for (let i = 0; i < 12; i += 1) lines.push(`${new Date(NOW - 12 * 60_000 + i * 60_000).toISOString()},${(180 + i / 10).toFixed(1)},${(4.2 - i / 100).toFixed(2)}`);
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
    res.end(`${lines.join('\n')}\n`);
  });
  server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
});

process.env.LINE_API_AGENT_TOKEN = 'agent-secret';
const toolSpec = (lineId) => ({
  tool_id: 'agent_trend', name: '纵拉趋势', description: '纵拉段温度与压力趋势（分钟级）',
  line_id: lineId,
  request: {
    method: 'POST', url: `${api.url}/api/trend`,
    auth: { type: 'bearer', token_ref: 'env:LINE_API_AGENT_TOKEN' }, body: { encoding: 'json' },
  },
  params: [
    { name: 'beginTime', in: 'body', type: 'datetime', template: '{{start}}', format: 'YYYY-MM-DD HH:mm:ss' },
    { name: 'endTime', in: 'body', type: 'datetime', template: '{{end}}', format: 'YYYY-MM-DD HH:mm:ss' },
    { name: 'tag', in: 'query', type: 'string', required: true, description: '位号' },
  ],
  time_range: { start_param: 'beginTime', end_param: 'endTime', default_hours: 1 },
  response: { kind: 'auto', encoding: 'auto', time_column: 'time' },
  dataset: { default_intent: 'quick-screen', sample_interval_s: 60, min_rows: 2, timezone: 'Asia/Shanghai' },
});
const previousIntegrations = config.integrations;
config.integrations = {
  ...(previousIntegrations || {}),
  ingest_root: TEST_DATA_DIR,
  line_api: { allow_hosts: ['127.0.0.1'], window_retention_days: 7, raw_retention: 10 },
  data_sources: { agent_trend: toolSpec(LINE) },
};
const previousToken = process.env.LINE_API_AGENT_TOKEN;

const runRel = `${TEST_DATA_DIR}/run-agent`;
const runDir = join(PROJECT_ROOT, runRel);
mkdirSync(join(runDir, '00_input'), { recursive: true });
const RUN = {
  run_id: 'run_agent_tools_1', harness: 'claude', scene_name: 'agent scene',
  line_id: LINE, workspace_path: runRel,
};

after(async () => {
  await new Promise((resolve) => api.server.close(resolve));
  config.integrations = previousIntegrations;
  if (previousToken === undefined) delete process.env.LINE_API_AGENT_TOKEN;
  else process.env.LINE_API_AGENT_TOKEN = previousToken;
  try { db.close(); } catch { /* already closed */ }
  rmSync(join(PROJECT_ROOT, TEST_DATA_DIR), { recursive: true, force: true });
  rmSync(dbDir, { recursive: true, force: true });
});

async function connectLineData(t, runtime) {
  const descriptor = runtime.servers.find((entry) => entry.name === 'idd_linedata');
  const client = new Client({ name: 'idd-line-api-agent-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await descriptor.server.instance.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(() => client.close());
  return client;
}

const body = (reply) => JSON.parse(reply.content[0].text);

test('the run catalog indexes this line\'s sources with typed parameters and the data discipline', async (t) => {
  const runtime = await bindToolRuntime({ run: RUN, actor, lineActor: actor });
  t.after(() => runtime.close());
  assert.equal(runtime.mode, 'claude-inprocess');
  // method + body encoding, default window, then the agent params with their location.
  assert.match(runtime.catalog, /- `agent_trend` — 纵拉趋势: 纵拉段温度与压力趋势（分钟级） \[window · POST\+json · default 1h · agent params: tag\*\(query\)\]/);
  // The catalog teaches the calling standard: pass only agent params, never fixed / auto ones.
  assert.match(runtime.catalog, /calling standard/i);
  assert.match(runtime.catalog, /never pass them/i);
  assert.match(runtime.catalog, /00_input\/data/);

  // An unbound (or unauthorized) run gets the honest empty index, not a crash.
  const unbound = await bindToolRuntime({ run: { ...RUN, line_id: null, harness: 'claude' }, actor: null, lineActor: null });
  t.after(() => unbound.close());
  assert.match(unbound.catalog, /no authorized production line/);
});

test('list_sources → fetch_window over the mounted MCP server lands the CSV in the run\'s 00_input/data', async (t) => {
  const runtime = await bindToolRuntime({ run: RUN, actor, lineActor: actor });
  t.after(() => runtime.close());
  const client = await connectLineData(t, runtime);

  const listed = body(await client.callTool({ name: 'list_sources', arguments: {} }));
  assert.equal(listed.ok, true);
  assert.equal(listed.line_id, LINE);
  assert.equal(listed.max_fetches, 8);
  assert.equal(listed.sources.length, 1);
  assert.equal(listed.sources[0].source_id, 'agent_trend');
  assert.equal(listed.sources[0].name, '纵拉趋势');
  assert.deepEqual(listed.sources[0].params.map((param) => [param.name, param.required]),
    [['beginTime', false], ['endTime', false], ['tag', true]]);
  assert.equal(listed.sources[0].time_range.default_hours, 1);
  assert.equal(JSON.stringify(listed).includes('agent-secret'), false, 'the credential never reaches the model');

  // A missing required parameter comes back typed, with the hint naming it.
  const missing = await client.callTool({ name: 'fetch_window', arguments: { source_id: 'agent_trend' } });
  assert.equal(missing.isError, true);
  const missingBody = body(missing);
  assert.equal(missingBody.ok, false);
  assert.equal(missingBody.code, 'LINEAPI_PARAM_REQUIRED');
  assert.equal(missingBody.hint, '补充 tag，或提供 range');
  // One refusal names every missing parameter and where each one goes.
  assert.deepEqual(missingBody.details, { param: 'tag', missing: ['tag'], in: { tag: 'query' } });

  const pulled = await client.callTool({
    name: 'fetch_window',
    arguments: { source_id: 'agent_trend', params: { tag: 'TI-101' }, range: { hours: 2 } },
  });
  assert.notEqual(pulled.isError, true, JSON.stringify(body(pulled)));
  const out = body(pulled);
  assert.equal(out.ok, true);
  assert.equal(out.in_run, true);
  assert.equal(out.landing, 'run');
  assert.equal(out.format, 'csv');
  assert.equal(out.rows, 12);
  assert.equal(out.columns, 3);
  assert.match(out.data_path, new RegExp(`^${TEST_DATA_DIR}/run-agent/00_input/data/agent_trend-\\d+T\\d+_\\d+T\\d+\\.csv$`));
  assert.equal(out.run_path, `00_input/data/${out.filename}`);
  assert.equal(out.absolute_path, join(runDir, '00_input', 'data', out.filename));
  assert.equal(existsSync(out.absolute_path), true);
  // Sidecars: next to the CSV and at the location the analysis skills read.
  const stem = out.filename.replace(/\.csv$/, '');
  assert.equal(existsSync(join(runDir, '00_input', 'data', `${stem}.report_context.json`)), true);
  assert.equal(existsSync(join(runDir, '00_input', 'data', `${stem}.manifest.json`)), true);
  assert.equal(existsSync(join(runDir, '00_input', 'report_context.json')), true);
  const csv = readFileSync(out.absolute_path, 'utf8').trim().split('\n');
  assert.equal(csv[0], 'time,temp_C,pressure_bar');
  assert.equal(csv.length, 13);
  // time_range describes the data actually returned (12 one-minute rows).
  assert.equal(out.time_range.start, new Date(NOW - 12 * 60_000).toISOString());
  assert.equal(out.time_range.end, new Date(NOW - 60_000).toISOString());
  // The request honoured the contract: bearer header, JSON body, 2h window in Asia/Shanghai.
  assert.equal(seenBody.tag, undefined, 'a query param never leaks into the JSON body');
  assert.match(seenBody.beginTime, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(Date.parse(`${seenBody.endTime.replace(' ', 'T')}+08:00`) - Date.parse(`${seenBody.beginTime.replace(' ', 'T')}+08:00`), 2 * 3600_000);
  // The audit row names the agent purpose and the run.
  const audit = db.prepare('SELECT purpose, run_id, tool_id, ok, data_path FROM line_api_calls WHERE call_id = ?').get(out.call_id);
  assert.equal(audit.purpose, 'agent');
  assert.equal(audit.run_id, 'run_agent_tools_1');
  assert.equal(audit.tool_id, 'agent_trend');
  assert.equal(audit.ok, 1);
  assert.equal(audit.data_path, out.data_path);
  // The run input folder holds exactly this dataset and its sidecars.
  assert.deepEqual(readdirSync(join(runDir, '00_input', 'data')).sort(),
    [`${stem}.csv`, `${stem}.manifest.json`, `${stem}.report_context.json`].sort());

  // The fixed screening input for the watch protocol is produced from the same path.
  const staged = body(await client.callTool({ name: 'stage_to_run', arguments: { data_path: out.data_path } }));
  assert.equal(staged.ok, true);
  assert.equal(staged.staged_csv, '00_input/watch_window.csv');
  assert.equal(staged.in_run, true);
  assert.equal(readFileSync(join(runDir, '00_input', 'watch_window.csv'), 'utf8'), readFileSync(out.absolute_path, 'utf8'));
});

test('a refused or unknown fetch reaches the model as a typed failure, never as internal detail', async (t) => {
  const runtime = await bindToolRuntime({ run: RUN, actor, lineActor: actor });
  t.after(() => runtime.close());
  const client = await connectLineData(t, runtime);

  const unknown = body(await client.callTool({ name: 'fetch_window', arguments: { source_id: 'not_a_tool' } }));
  assert.deepEqual(unknown, {
    ok: false,
    code: 'LINEAPI_TOOL_UNKNOWN',
    message: '数据源不存在、已停用或不属于本产线: not_a_tool',
    retryable: false,
    hint: '先 list_sources，不要猜测 id',
  });

  // A parameter schema violation is rejected before the handler runs.
  const badRange = await client.callTool({ name: 'fetch_window', arguments: { source_id: 'agent_trend', range: { hours: -1 } } });
  assert.equal(badRange.isError, true);
  assert.match(badRange.content[0].text, /Input validation error|invalid/i);

  // An unauthorized actor sees no sources at all and is refused by name.
  const otherRun = { ...RUN, run_id: 'run_agent_tools_2', line_id: LINE };
  const noActor = await bindToolRuntime({ run: otherRun, actor: null, lineActor: null });
  t.after(() => noActor.close());
  const anonymous = await connectLineData(t, noActor);
  const listed = body(await anonymous.callTool({ name: 'list_sources', arguments: {} }));
  assert.deepEqual(listed.sources, []);
  const refused = body(await anonymous.callTool({ name: 'fetch_window', arguments: { source_id: 'agent_trend' } }));
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'LINEAPI_UNAUTHORIZED');
});

test('OMP catalog teaches the shell invocation channel and still indexes the sources', async (t) => {
  const runtime = await bindToolRuntime({ run: { ...RUN, harness: 'omp' }, actor, lineActor: actor });
  t.after(() => runtime.close());
  assert.match(runtime.catalog, /mcp__idd_memory_memory_search/);
  assert.match(runtime.catalog, /agent_trend/);
  const broker = runtime.transports.find((entry) => entry.name === 'idd_linedata');
  assert.ok(broker?.url, 'the line-data module is mounted on the loopback broker too');
});
