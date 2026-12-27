// Canonical block protocol — adapter equivalence and tool-command parsing.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  CANONICAL_VERSION, assertCanonicalMessage, comparableBlocks, normalizeContent,
  normalizeMessage, parseToolCommand, toolNameParts,
} from '../src/engine/blocks/canonical.mjs';
import { adaptClaudeEvent } from '../src/engine/blocks/claude-adapter.mjs';
import { adaptOmpAssistantMessage, adaptOmpToolResult } from '../src/engine/blocks/omp-adapter.mjs';
import { parseStreamEvent as claudeParse } from '../src/engine/claude-client.mjs';
import { parseStreamEvent as ompParse } from '../src/engine/omp-client.mjs';

test('tool names resolve to one module/tool pair across every harness convention', () => {
  const cases = [
    ['mcp__idd_ontology__ontology_lookup', 'idd_ontology', 'ontology_lookup'],
    ['mcp__idd_ontology_ontology_lookup', 'idd_ontology', 'ontology_lookup'],
    ['mcp__idd_ontology.ontology_lookup', 'idd_ontology', 'ontology_lookup'],
    ['idd_ontology_ontology_lookup', 'idd_ontology', 'ontology_lookup'],
    ['idd_ontology.ontology_lookup', 'idd_ontology', 'ontology_lookup'],
    ['mcp__idd_memory__memory_search', 'idd_memory', 'memory_search'],
    ['mcp__idd_memory_memory_search', 'idd_memory', 'memory_search'],
    ['idd_memory_memory_get', 'idd_memory', 'memory_get'],
  ];
  for (const [name, module, tool] of cases) {
    assert.deepEqual(toolNameParts(name), { module, tool, transport: 'mcp-native' }, name);
  }
  for (const name of ['bash', 'Bash', 'read', 'AskUserQuestion', 'Skill', 'memory_search', 'notidd_x_y', 'mcp__other__tool']) {
    assert.equal(toolNameParts(name), null, name);
  }
});

test('a plain MCP tool command parses into a semantic call', () => {
  const parsed = parseToolCommand(`mcp__idd_memory_memory_search -j '{"query":"温度","limit":3}'`);
  assert.deepEqual(parsed, {
    module: 'idd_memory', tool: 'memory_search',
    input: { query: '温度', limit: 3 }, transport: 'mcp-cli',
    command: `mcp__idd_memory_memory_search -j '{"query":"温度","limit":3}'`,
  });
  assert.deepEqual(parseToolCommand('mcp__idd_ontology_ontology_lookup').input, {});
  assert.deepEqual(parseToolCommand(`mcp__idd_ontology_ontology_lookup --json='{"node_id":"T1"}'`).input, { node_id: 'T1' });
  assert.deepEqual(parseToolCommand('mcp__idd_ontology__ontology_impact --json \'{"node_id":"T1","direction":"upstream"}\'').input,
    { node_id: 'T1', direction: 'upstream' });
});

test('benign trailing decorations do not hide a real tool call', () => {
  // The live OMP run invoked the tool exactly like this.
  const observed = parseToolCommand('mcp__idd_ontology_ontology_overview 2>&1 | head -60');
  assert.equal(observed.module, 'idd_ontology');
  assert.equal(observed.tool, 'ontology_overview');
  assert.deepEqual(observed.input, {});
  assert.equal(observed.command, 'mcp__idd_ontology_ontology_overview 2>&1 | head -60');

  for (const command of [
    'mcp__idd_ontology_ontology_overview 2>&1',
    'mcp__idd_ontology_ontology_overview 2> /dev/null',
    'mcp__idd_memory_memory_search -j \'{"query":"x"}\' | head',
    'mcp__idd_memory_memory_search -j \'{"query":"x"}\' | tail -n 5',
    'mcp__idd_ontology_ontology_overview --json=\'{"node_id":"T1"}\' 2>&1 | head -20',
  ]) {
    assert.ok(parseToolCommand(command), command);
  }
});

test('schema-style named flags are recognized (OMP CLI form)', () => {
  // Observed live: the model used named flags instead of -j.
  const parsed = parseToolCommand('mcp__idd_memory_memory_search --query "temp_c" --signals "temp_c" --limit 10');
  assert.equal(parsed.module, 'idd_memory');
  assert.equal(parsed.tool, 'memory_search');
  assert.deepEqual(parsed.input, { query: 'temp_c', signals: 'temp_c', limit: 10 });
  assert.equal(parseToolCommand('mcp__idd_memory_memory_search --query=temp_c --limit=3').input.limit, 3);
  assert.equal(parseToolCommand('mcp__idd_memory_memory_search --help'), null);
  assert.equal(parseToolCommand('mcp__idd_memory_memory_search --query'), null, 'missing value');
  assert.equal(parseToolCommand('mcp__idd_memory_memory_search -x 1'), null, 'unknown single-dash flag');
});

test('ambiguous or shell-composed commands stay bash calls', () => {
  const rejected = [
    'mcp__idd_memory_memory_search @args.json',
    'mcp__idd_memory_memory_search -',
    'mcp__idd_memory_memory_search --help',
    'mcp__idd_memory_memory_search -j',
    'mcp__idd_memory_memory_search -j {not-json}',
    'cd /tmp && rm -rf x && mcp__idd_memory_memory_search',
    'mcp__idd_memory_memory_search -j \'{"query":"x"}\' | jq .',
    'cd /tmp && mcp__idd_memory_memory_search -j \'{"query":"x"}\' | jq .',
    'echo hi; mcp__idd_memory_memory_search',
    'mcp__idd_memory_memory_search -j "$(cat args.json)"',
    'mcp__idd_memory_memory_search -x 1',
    'bash -lc mcp__idd_memory_memory_search',
  ];
  for (const command of rejected) assert.equal(parseToolCommand(command), null, command);
});

test('output capture around a tool call does not hide it (live OMP rpc-ui form)', () => {
  // Observed live 2026-12-27 (run 4331e802): four fetch_window calls were
  // wrapped like this and rendered as plain bash in the event stream.
  const observed = 'cd "D:/codes/myskills/idd-doe-impl" && mcp__idd_linedata_fetch_window -j \'{"source_id":"lekai_fw3_nodes_mapping"}\' > local://3.log 2>&1; cat "local://3.log" | head -c 2000';
  const parsed = parseToolCommand(observed);
  assert.equal(parsed.module, 'idd_linedata');
  assert.equal(parsed.tool, 'fetch_window');
  assert.deepEqual(parsed.input, { source_id: 'lekai_fw3_nodes_mapping' });
  assert.equal(parsed.command, observed);
  const adapted = adaptOmpAssistantMessage({
    role: 'assistant',
    content: [{ type: 'toolCall', id: 'call_9', name: 'bash', arguments: { command: observed } }],
  });
  const block = adapted.message.message.content[0];
  assert.equal(block.name, 'idd_linedata.fetch_window');
  assert.equal(block.transport, 'mcp-cli');
  assert.equal(block.command, observed);
  assert.equal(adapted.toolCalls[0].name, 'idd_linedata.fetch_window');
  assert.deepEqual(block.input, { source_id: 'lekai_fw3_nodes_mapping' });

  for (const command of [
    `mcp__idd_linedata_fetch_window -j '{"source_id":"a"}' > local://4.log 2>&1`,
    `mcp__idd_linedata_fetch_window -j '{"source_id":"a"}' >> out.json`,
    `mcp__idd_memory_memory_search -j '{"query":"x"}' 2>&1 | head -c 1500`,
    `mcp__idd_memory_memory_search -j '{"query":"x"}' > local://21.log; cat local://21.log`,
    `mcp__idd_memory_memory_search -j '{"query":"x"}' > local://21.log 2>&1; cat "local://21.log" | tail -n 40`,
  ]) {
    assert.ok(parseToolCommand(command), command);
  }
});

test('output plumbing that does more than move the output keeps the command a shell call', () => {
  const rejected = [
    `mcp__idd_memory_memory_get -j '{"ref_id":"r"}' > local://2.log; cat local://2.log | python -c "import json,sys;print(1)"`,
    `mcp__idd_memory_memory_search -j '{"query":"x"}' > local://2.log; cat local://other.log`,
    `mcp__idd_memory_memory_search -j '{"query":"x"}' > "$OUT"`,
    `mcp__idd_memory_memory_search -j '{"query":"x"}' > local://2.log; rm -rf x`,
    `mcp__idd_memory_memory_search -j '{"query":"x"}' > local://2.log && rm -rf x`,
    `mcp__idd_memory_memory_search -j '{"query":"x"}' | grep y`,
    `mcp__idd_memory_memory_search -j '{"query":"x"}' > local://2.log; cat local://2.log | head -f`,
    `mcp__idd_memory_memory_search -j '{"query":"x"}' > ; cat x`,
  ];
  for (const command of rejected) assert.equal(parseToolCommand(command), null, command);
});

test('a leading cd into the project root does not hide the tool call', () => {
  // Observed live in the online acceptance: OMP anchored every MCP command.
  const parsed = parseToolCommand(
    'cd "D:/codes/myskills/idd-doe-impl" && mcp__idd_memory_memory_search -j \'{"query":"压力 漂移","limit":5}\'',
  );
  assert.equal(parsed.module, 'idd_memory');
  assert.equal(parsed.tool, 'memory_search');
  assert.deepEqual(parsed.input, { query: '压力 漂移', limit: 5 });
  assert.equal(parsed.command,
    'cd "D:/codes/myskills/idd-doe-impl" && mcp__idd_memory_memory_search -j \'{"query":"压力 漂移","limit":5}\'');
  assert.equal(parseToolCommand('cd /d "D:/proj" && mcp__idd_ontology_ontology_overview').tool, 'ontology_overview');
  assert.equal(parseToolCommand('cd /tmp && mcp__idd_memory_memory_search').tool, 'memory_search');
});

test('claude and omp turns normalize to identical canonical blocks', () => {
  const claude = claudeParse({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Inspecting the ontology.' },
        { type: 'thinking', thinking: 'Need the unit of T1.' },
        { type: 'tool_use', id: 'toolu_1', name: 'mcp__idd_ontology__ontology_lookup', input: { query: 'T1' } },
      ],
    },
  });
  const omp = adaptOmpAssistantMessage({
    role: 'assistant',
    content: [
      { type: 'text', text: 'Inspecting the ontology.' },
      { type: 'thinking', thinking: 'Need the unit of T1.' },
      { type: 'toolCall', id: 'toolu_1', name: 'mcp__idd_ontology_ontology_lookup', arguments: '{"query":"T1"}' },
    ],
  }).message;

  assert.equal(claude.meta.harness, 'claude');
  assert.equal(omp.meta.harness, 'omp');
  assert.equal(claude.meta.canonical, CANONICAL_VERSION);
  assert.deepEqual(comparableBlocks(claude.message.content), comparableBlocks(omp.message.content));
  assertCanonicalMessage(claude);
  assertCanonicalMessage(omp);
});

test('omp bash-invoked MCP commands are reclassified into semantic tool calls', () => {
  const adapted = adaptOmpAssistantMessage({
    role: 'assistant',
    content: [{
      type: 'toolCall',
      id: 'call_9',
      name: 'bash',
      arguments: { command: `mcp__idd_memory_memory_search -j '{"query":"涂层"}'` },
    }],
  });
  const block = adapted.message.message.content[0];
  assert.equal(block.type, 'tool_use');
  assert.equal(block.name, 'idd_memory.memory_search');
  assert.equal(block.module, 'idd_memory');
  assert.equal(block.tool, 'memory_search');
  assert.equal(block.transport, 'mcp-cli');
  assert.deepEqual(block.input, { query: '涂层' });
  assert.equal(adapted.toolCalls[0].name, 'idd_memory.memory_search');
});

test('a registered-tool allowlist keeps unknown commands as bash', () => {
  const names = new Set(['idd_memory.memory_search']);
  const known = adaptOmpAssistantMessage({
    role: 'assistant',
    content: [{ type: 'toolCall', id: 'a', name: 'bash', arguments: { command: 'mcp__idd_memory_memory_search' } }],
  }, { toolNames: names });
  assert.equal(known.message.message.content[0].module, 'idd_memory');

  const unknown = adaptOmpAssistantMessage({
    role: 'assistant',
    content: [{ type: 'toolCall', id: 'b', name: 'bash', arguments: { command: 'mcp__idd_other_do_thing' } }],
  }, { toolNames: names });
  assert.equal(unknown.message.message.content[0].name, 'bash');
  assert.equal(unknown.message.message.content[0].transport, 'builtin');
});

test('tool results carry text, structured content and the error flag', () => {
  const stringResult = adaptOmpToolResult({ toolCallId: 't1', content: 'finding A', isError: false });
  assert.equal(stringResult.type, 'tool_result');
  assert.equal(stringResult.text, 'finding A');
  assert.equal(stringResult.is_error, false);
  assert.deepEqual(stringResult.content, [{ type: 'text', text: 'finding A' }]);

  const arrayResult = adaptOmpToolResult({
    toolCallId: 't2',
    content: [{ type: 'text', text: 'line 1' }, 'line 2'],
    isError: true,
  });
  assert.equal(arrayResult.text, 'line 1\nline 2');
  assert.equal(arrayResult.is_error, true);
});

test('canonical normalization drops empty text and validates nested results', () => {
  const message = normalizeMessage({
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: '   ' },
        { type: 'text', text: 'kept' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
      ],
    },
  }, { harness: 'claude' });
  assert.deepEqual(message.message.content.map((b) => b.type), ['text', 'image']);
  assertCanonicalMessage(message);

  const result = normalizeMessage({
    type: 'user',
    message: {
      role: 'user',
      content: [{
        type: 'tool_result', tool_use_id: 'x', is_error: false,
        content: [{ type: 'text', text: 'ok' }],
      }],
    },
  }, { harness: 'claude' });
  assertCanonicalMessage(result);
  assert.equal(result.message.content[0].text, 'ok');

  assert.throws(() => assertCanonicalMessage({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'bogus' }] } }), /unknown canonical block type/);
  assert.throws(() => assertCanonicalMessage({ type: 'nope', message: { content: [] } }), /assistant\|user/);
});

test('message with no renderable content yields null instead of an empty frame', () => {
  assert.equal(normalizeMessage({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: ' ' }] } }), null);
  assert.equal(adaptOmpAssistantMessage({ role: 'assistant', content: [{ type: 'text', text: '\n' }] }), null);
  assert.deepEqual(normalizeContent('plain', { harness: 'claude' }), [{ type: 'text', text: 'plain' }]);
});

test('omp parseStreamEvent is a canonical passthrough (adapter already ran)', () => {
  const frame = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'x' }] }, meta: { harness: 'omp' } };
  assert.deepEqual(ompParse(frame), frame);
  assert.equal(ompParse(null), null);
});

test('claude parseStreamEvent keeps result/system frames intact', () => {
  const result = claudeParse({ type: 'result', subtype: 'success', duration_ms: 10, num_turns: 1, total_cost_usd: 0.1, stop_reason: 'end' });
  assert.equal(result.type, 'result');
  assert.equal(result.subtype, 'success');
  assert.equal(result.meta.harness, 'claude');

  const init = claudeParse({ type: 'system', subtype: 'init', model: 'm', tools: ['Read'] });
  assert.equal(init.subtype, 'init');
  assert.equal(init.model, 'm');
  assert.equal(init.meta.harness, 'claude');

  const delta = claudeParse({ type: 'stream_event', event: { type: 'content_block_delta' } });
  assert.equal(delta.type, 'stream_event');
  assert.deepEqual(delta.event, { type: 'content_block_delta' });
});
