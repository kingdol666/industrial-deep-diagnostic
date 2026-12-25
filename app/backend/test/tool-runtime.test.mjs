// Native tool transport: OMP broker wiring, startup verification, runtime bind.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { bindToolRuntime, resolveToolSceneKey } from '../src/services/tool-runtime.service.mjs';
import { createOmpQuery, validateToolTransport } from '../src/engine/omp-client.mjs';
import { config, PROJECT_ROOT } from '../../../config/loader.mjs';

function fakeOmpProcess() {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.stdin = { written: [], write(line) { this.written.push(line); return true; }, on() {} };
  proc.killed = false;
  proc.exitCode = null;
  proc.kill = () => { proc.killed = true; };
  proc.send = (event) => proc.stdout.write(`${JSON.stringify(event)}\n`);
  return proc;
}

const run = (overrides = {}) => ({
  run_id: 'run_tool_runtime_1',
  harness: 'claude',
  scene_name: 'Coating Line A',
  workspace_path: null,
  knowledge_policy: null,
  ...overrides,
});

test('validateToolTransport only accepts loopback HTTP brokers (resume supported)', () => {
  const good = { servers: [{ name: 'idd_ontology', url: 'http://127.0.0.1:45678/mcp', token: 'abc_DEF-123' }] };
  assert.doesNotThrow(() => validateToolTransport(good, false));
  assert.doesNotThrow(() => validateToolTransport(good, true));
  assert.throws(() => validateToolTransport({ servers: [] }, false), /1\.\.8 servers/);
  assert.throws(() => validateToolTransport({ servers: [{ ...good.servers[0], name: 'other' }] }, false), /server name/);
  assert.throws(() => validateToolTransport({ servers: [{ ...good.servers[0], url: 'http://example.com/mcp' }] }, false), /loopback/);
  assert.throws(() => validateToolTransport({ servers: [{ ...good.servers[0], token: 'bad token!' }] }, false), /token/);
  assert.throws(() => validateToolTransport({ servers: [good.servers[0], { ...good.servers[0] }] }, false), /Duplicate/);
});

test('OMP waits for get_state and accepts published MCP tool commands', async () => {
  const proc = fakeOmpProcess();
  const query = createOmpQuery(proc, {
    runKey: 'tools-ok', timeoutMinutes: 0.5,
    expectedToolCommands: ['mcp__idd_ontology_ontology_lookup', 'mcp__idd_memory_memory_search'],
    toolNames: new Set(['idd_ontology.ontology_lookup', 'idd_memory.memory_search']),
  });
  const events = [];
  const consume = (async () => { for await (const msg of query) { events.push(msg); if (msg.type === 'result') break; } })();

  proc.send({ type: 'ready' });
  const stateRequest = JSON.parse(proc.stdin.written[0] || '{}');
  assert.equal(stateRequest.type, 'get_state');
  assert.equal(stateRequest.id, 'idd-tools-startup');

  proc.send({
    type: 'response', id: 'idd-tools-startup', command: 'get_state', success: true,
    data: {
      model: { provider: 'any', id: 'any' },
      dumpTools: [{ name: 'read' }],
      systemPrompt: ['MCP Tool Commands', 'mcp__idd_ontology_ontology_lookup', 'mcp__idd_memory_memory_search'],
    },
  });
  await query.sendPrompt('go');
  assert.deepEqual(JSON.parse(proc.stdin.written.at(-1)).type, 'prompt');
  proc.send({ type: 'agent_end' });
  await consume;
  assert.equal(events.at(-1).subtype, 'success');
});

test('OMP fails the run when a declared tool command is not published', async () => {
  const proc = fakeOmpProcess();
  const query = createOmpQuery(proc, {
    runKey: 'tools-missing', timeoutMinutes: 0.5,
    expectedToolCommands: ['mcp__idd_ontology_ontology_lookup'],
  });
  const events = [];
  const consume = (async () => { for await (const msg of query) { events.push(msg); if (msg.type === 'result') break; } })();

  proc.send({ type: 'ready' });
  proc.send({
    type: 'response', id: 'idd-tools-startup', command: 'get_state', success: true,
    data: { dumpTools: [], systemPrompt: ['no tools here'] },
  });
  await consume;
  assert.equal(events.at(-1).type, 'result');
  assert.equal(events.at(-1).stop_reason, 'omp_tools_unavailable');
  assert.equal(proc.killed, true);
});

test('claude runtime binds one in-process server per module and a catalog', async () => {
  const runtime = await bindToolRuntime({ run: run() });
  assert.equal(runtime.mode, 'claude-inprocess');
  assert.deepEqual(runtime.servers.map((server) => server.name), ['idd_ontology', 'idd_linedata']);
  assert.ok(runtime.toolNames.has('idd_linedata.fetch_window'), 'line-data tools mount without an actor');
  assert.ok(runtime.toolNames.has('idd_ontology.ontology_lookup'));
  assert.match(runtime.catalog, /## Native Tool Catalog/);
  assert.equal(runtime.registry.hasModule('idd_memory'), false, 'no actor means no memory module');
  await runtime.close();
});

test('omp runtime opens one loopback broker per module and serves the tools', async (t) => {
  const runtime = await bindToolRuntime({
    run: run({ harness: 'omp' }),
    actor: { id: 1 },
    sceneKey: 'demo_scene',
  });
  t.after(() => runtime.close());
  assert.equal(runtime.mode, 'omp-mcp-http');
  assert.deepEqual(runtime.transports.map((transport) => transport.name),
    ['idd_ontology', 'idd_memory', 'idd_linedata']);
  for (const transport of runtime.transports) {
    assert.match(transport.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/);
    assert.ok(transport.token.length > 20);
  }
  assert.ok(runtime.registry.hasModule('idd_memory'));

  // End-to-end over the real broker: unauthenticated is refused, authorized
  // list/call works.
  const broker = runtime.transports[0];
  assert.equal((await fetch(broker.url, { method: 'POST', body: '{}' })).status, 401);
  const client = new Client({ name: 'tool-runtime-test', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(broker.url), {
    requestInit: { headers: { Authorization: `Bearer ${broker.token}` } },
  });
  await client.connect(transport);
  t.after(() => client.close());
  const names = (await client.listTools()).tools.map((tool) => tool.name).sort();
  assert.deepEqual(names, ['ontology_diff', 'ontology_impact', 'ontology_lookup', 'ontology_overview']);
  const reply = await client.callTool({ name: 'ontology_overview', arguments: {} });
  const parsed = JSON.parse(reply.content[0].text);
  assert.equal(parsed.available, false);
});

test('ontology reads a run dir that the skill creates after the attempt binds', async (t) => {
  // Specialist skills name the dir `<ts>_iddline_<runId>` and leave
  // workspace_path null; binding happens before the dir exists.
  const runId = `lazy_${Date.now().toString(36)}`;
  const workspace = join(PROJECT_ROOT, config.data.workspace_dir || 'workspace/diagnostic-runs');
  const dir = join(workspace, `${Date.now()}_iddline_${runId}`);
  mkdirSync(join(dir, '01_ontology'), { recursive: true });
  writeFileSync(join(dir, '01_ontology', 'ontology.json'), JSON.stringify({
    ontology_version: 7,
    scene: { name: 'Lazy Line' },
    signals: { process_parameters: [{ column: 'pressure_bar', unit: 'bar', role: 'input' }] },
    relationships: [],
  }));

  const runtime = await bindToolRuntime({
    run: run({ harness: 'claude', run_id: runId, workspace_path: null }),
  });
  t.after(async () => {
    await runtime.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const descriptor = runtime.servers.find((server) => server.name === 'idd_ontology');
  const client = new Client({ name: 'lazy-run-dir-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await descriptor.server.instance.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(() => client.close());

  const reply = await client.callTool({ name: 'ontology_overview', arguments: {} });
  const parsed = JSON.parse(reply.content[0].text);
  assert.equal(parsed.available, true);
  assert.equal(parsed.source, 'run_dir');
  assert.equal(parsed.version, 7);
  assert.equal(parsed.node_count, 1);
});

test('non-native harnesses get no tool runtime', async () => {
  assert.equal(await bindToolRuntime({ run: run({ harness: 'codex' }) }), null);
  assert.equal(await bindToolRuntime({ run: run({ harness: 'mock' }) }), null);
  assert.equal(await bindToolRuntime({ run: null }), null);
});

test('scene key resolution prefers explicit ontology metadata', () => {
  assert.equal(resolveToolSceneKey(run(), { scene_key: 'explicit_scene' }), 'explicit_scene');
  assert.equal(resolveToolSceneKey(run()), 'Coating_Line_A');
  assert.equal(resolveToolSceneKey(run({ scene_name: '!!' })), null);
});
