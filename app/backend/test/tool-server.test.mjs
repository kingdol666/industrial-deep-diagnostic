// MCP server surface of the tool registry: list/call, schema parsing, errors.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createToolMcpServer } from '../src/tools/server.mjs';
import { createToolRegistry } from '../src/tools/registry.mjs';
import { defineToolModule } from '../src/tools/define.mjs';
import { createOntologyModule } from '../src/tools/modules/ontology.mjs';
import { createKnowledgeModule } from '../src/tools/modules/knowledge.mjs';

const readJson = (reply) => JSON.parse(reply.content[0].text);

async function connect(t, descriptor) {
  const configuration = createToolMcpServer(descriptor);
  const client = new Client({ name: 'idd-tool-test', version: '1' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await configuration.instance.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(async () => { await client.close(); await configuration.instance.close(); });
  return client;
}

function ontologyFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'idd-ontology-tool-'));
  mkdirSync(join(dir, '01_ontology'), { recursive: true });
  writeFileSync(join(dir, '01_ontology', 'ontology.json'), JSON.stringify({
    ontology_version: 'v1',
    scene: { name: 'Demo line', process_type: 'coating', production_goal: 'uniform thickness' },
    signals: {
      process_parameters: [
        { column: 'temp', unit: '°C', role: 'predictor', physical_meaning: 'oven temperature' },
        { column: 'pressure', unit: 'bar', role: 'predictor', physical_meaning: 'chamber pressure' },
      ],
      inspection_signals: [
        { column: 'thickness', unit: 'µm', role: 'target', physical_meaning: 'coating thickness' },
      ],
    },
    relationships: [
      { from: 'temp', to: 'thickness', type: 'causal' },
      { from: 'pressure', to: 'temp', type: 'causal' },
    ],
  }));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('ontology tools list and answer from the run-directory ontology', async (t) => {
  const runDir = ontologyFixture(t);
  const service = {
    impactAnalysis: (_ontology, nodeId, { direction }) => ({
      root: nodeId, direction, reachable: 1,
      levels: [{ depth: 1, nodes: [{ id: 'thickness', via: 'temp→thickness', type: 'causal' }] }],
    }),
  };
  const registry = createToolRegistry([createOntologyModule({ ontologyService: service })]);
  const client = await connect(t, registry.servers({ sceneKey: 'demo', runDir })[0]);

  assert.deepEqual((await client.listTools()).tools.map((tool) => tool.name).sort(), [
    'ontology_diff', 'ontology_impact', 'ontology_lookup', 'ontology_overview',
  ]);

  const overview = readJson(await client.callTool({ name: 'ontology_overview', arguments: {} }));
  assert.equal(overview.available, true);
  assert.equal(overview.source, 'run_dir');
  assert.equal(overview.node_count, 3);
  assert.equal(overview.relationship_count, 2);
  assert.equal(overview.scene.process_type, 'coating');

  const lookup = readJson(await client.callTool({ name: 'ontology_lookup', arguments: { query: 'temp' } }));
  assert.equal(lookup.available, true);
  assert.deepEqual(lookup.nodes.map((node) => node.id), ['temp']);
  assert.equal(lookup.nodes[0].unit, '°C');

  const unit = readJson(await client.callTool({ name: 'ontology_lookup', arguments: { query: 'µm' } }));
  assert.deepEqual(unit.nodes.map((node) => node.id), ['thickness']);

  const impact = readJson(await client.callTool({ name: 'ontology_impact', arguments: { node_id: 'temp' } }));
  assert.equal(impact.available, true);
  assert.deepEqual(impact.levels, [{ depth: 1, nodes: [{ id: 'thickness', via: 'temp→thickness', type: 'causal' }] }]);

  const missingNode = readJson(await client.callTool({ name: 'ontology_impact', arguments: { node_id: 'nope' } }));
  assert.equal(missingNode.found, false);
  assert.equal(missingNode.reason, 'node_not_found');
});

test('ontology tools fail closed without an asset and never take a scene from arguments', async (t) => {
  const registry = createToolRegistry([createOntologyModule({})]);
  const client = await connect(t, registry.servers({ sceneKey: null, runDir: null })[0]);
  const overview = readJson(await client.callTool({
    name: 'ontology_overview',
    // A model-supplied scene must be ignored (and stripped by the schema).
    arguments: { scene_key: 'other-line', run_id: 'foreign' },
  }));
  assert.equal(overview.available, false);
  assert.equal(overview.reason, 'no_ontology_asset');
});

test('knowledge tools keep their bound scope and redact internal errors', async (t) => {
  const calls = [];
  const registry = createToolRegistry([createKnowledgeModule({
    search: (args) => { calls.push(args); return { items: [] }; },
    get: () => { throw new Error('internal-secret-should-not-leave'); },
  })]);
  const client = await connect(t, registry.servers({})[0]);

  const searched = readJson(await client.callTool({
    name: 'memory_search',
    arguments: { query: '测温', user_id: 99, line_id: 'other' },
  }));
  assert.deepEqual(searched, { items: [] });
  assert.deepEqual(calls, [{ query: '测温' }], 'caller-provided scope is stripped');

  const failed = await client.callTool({ name: 'memory_get', arguments: { ref_id: 'ref-1' } });
  assert.equal(failed.isError, true);
  assert.deepEqual(readJson(failed), { code: 'KNOWLEDGE_UNAVAILABLE' });

  const invalid = await client.callTool({ name: 'memory_search', arguments: { query: 'x' } });
  assert.equal(invalid.isError, true);
});

// #40b guard (2026-12-12 live round): a typed memory-proposal rejection must
// reach the model with its code AND message — the module fallbackError
// (KNOWLEDGE_UNAVAILABLE, no message) masked a workspace-prefixed
// evidence_refs rejection, so the agent could not self-correct across retries.
// Untyped internal errors stay redacted to the bare fallback.
test('memory_propose surfaces typed rejection with message; internal errors stay redacted', async (t) => {
  const registry = createToolRegistry([createKnowledgeModule({
    search: () => ({ items: [] }),
    get: () => ({}),
    propose: () => {
      const err = new Error('证据文件不存在或越界: workspace/diagnostic-runs/x/sentinel/alert.json');
      err.code = 'MEMORY_EVIDENCE_INVALID';
      err.status = 400;
      throw err;
    },
  })]);
  const client = await connect(t, registry.servers({})[0]);

  const rejected = await client.callTool({
    name: 'memory_propose',
    arguments: { subject: '签名', detail: '具体的可复用结论，长度超过十个字符。', evidence_refs: ['sentinel/alert.json'] },
  });
  assert.equal(rejected.isError, true);
  const body = readJson(rejected);
  assert.equal(body.code, 'MEMORY_EVIDENCE_INVALID');
  assert.match(body.message, /证据文件不存在或越界/);
  assert.doesNotMatch(body.message, /KNOWLEDGE_UNAVAILABLE/);
});

test('schema validation rejects bad input before any handler runs', async (t) => {
  const seen = [];
  const registry = createToolRegistry([demoModule(seen)]);
  const client = await connect(t, registry.servers({})[0]);

  const ok = readJson(await client.callTool({ name: 'demo_echo', arguments: { text: 'hi', extra: 1 } }));
  assert.deepEqual(ok, { text: 'hi', extra_stripped: true });
  assert.deepEqual(seen, [{ text: 'hi' }]);

  const bad = await client.callTool({ name: 'demo_echo', arguments: { text: '' } });
  assert.equal(bad.isError, true);
  // The MCP SDK validates the schema before the handler; the protocol error is
  // surfaced as an isError result and the handler never runs.
  assert.match(bad.content[0].text, /Input validation error|invalid/i);
  assert.deepEqual(seen, [{ text: 'hi' }]);
});

// A module declares its own typed-error family with `safeErrorCodes`: those
// keep code + message + retryable + hint (the agent's self-correction surface).
// Codes outside the family stay redacted to the module fallback.
test('safeErrorCodes: validated at definition; listed typed errors carry retryable + hint', async (t) => {
  const base = { id: 'idd_demo', title: 'Demo', description: 'Demo', fallbackError: 'DEMO_UNAVAILABLE' };
  const throws = { name: 'demo_fail', description: 'Fails.', input: {}, handler: () => { throw Object.assign(new Error('x'), { code: 'DEMO_X' }); } };
  for (const bad of [/DEMO_/g, 'DEMO_', ['not a code'], 42]) {
    assert.throws(() => defineToolModule({ ...base, safeErrorCodes: bad, tools: [throws] }), (e) => e.code === 'TOOL_MODULE_INVALID');
  }
  const failing = (safeErrorCodes) => defineToolModule({
    ...base, safeErrorCodes,
    tools: [{
      name: 'demo_fail', description: 'Fails.', input: {},
      handler: () => { throw Object.assign(new Error('补充 tag'), { code: 'DEMO_PARAM', retryable: false, hint: '补充 {param}', details: { param: 'tag' } }); },
    }],
  });
  const call = async (mod) => readJson(await (await connect(t, createToolRegistry([mod]).servers({})[0])).callTool({ name: 'demo_fail', arguments: {} }));

  assert.deepEqual(await call(failing(/^DEMO_/)), { ok: false, code: 'DEMO_PARAM', message: '补充 tag', retryable: false, hint: '补充 {param}', details: { param: 'tag' } });
  // An exact-code list matches whole codes only.
  assert.deepEqual(await call(failing(['DEMO_PARAM'])), { ok: false, code: 'DEMO_PARAM', message: '补充 tag', retryable: false, hint: '补充 {param}', details: { param: 'tag' } });
  assert.deepEqual(await call(failing(['DEMO'])), { code: 'DEMO_UNAVAILABLE' });
  assert.deepEqual(await call(failing(/^OTHER_/)), { code: 'DEMO_UNAVAILABLE' });
  assert.deepEqual(await call(failing(undefined)), { code: 'DEMO_UNAVAILABLE' });
});

function demoModule(seen) {
  return defineToolModule({
    id: 'idd_demo',
    title: 'Demo',
    description: 'Demo',
    tools: [{
      name: 'demo_echo',
      description: 'Echo.',
      input: { text: z.string().min(1) },
      handler: (input) => { seen.push(input); return { ...input, extra_stripped: !('extra' in input) }; },
    }],
  });
}
