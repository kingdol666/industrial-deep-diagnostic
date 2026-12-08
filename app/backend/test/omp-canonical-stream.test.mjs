// OMP RPC stream → canonical blocks (fake directly-owned process, no CLI spawn).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { createOmpQuery } from '../src/engine/omp-client.mjs';
import { assertCanonicalMessage } from '../src/engine/blocks/canonical.mjs';

function fakeOmpProcess() {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.stdin = {
    written: [],
    write(line) { this.written.push(line); return true; },
    on() {},
  };
  proc.killed = false;
  proc.exitCode = null;
  proc.kill = () => { proc.killed = true; };
  proc.send = (event) => proc.stdout.write(`${JSON.stringify(event)}\n`);
  return proc;
}

async function collectUntilEnd(query, limit = 20) {
  const events = [];
  for await (const msg of query) {
    events.push(msg);
    if (msg.type === 'result') break;
    if (events.length > limit) throw new Error('too many events');
  }
  return events;
}

test('an OMP bash-invoked MCP tool surfaces as one canonical tool block and result', async () => {
  const proc = fakeOmpProcess();
  const query = createOmpQuery(proc, { runKey: 'canonical-stream', maxTurns: 0, timeoutMinutes: 0.5 });
  const done = collectUntilEnd(query);

  proc.send({ type: 'ready' });
  await query.sendPrompt('inspect T1');
  proc.send({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Looking up the node.' },
        {
          type: 'toolCall', id: 'call_1', name: 'bash',
          arguments: { command: `mcp__idd_ontology_ontology_lookup -j '{"node_id":"T1"}'` },
        },
      ],
    },
  });
  proc.send({
    type: 'tool_execution_end', toolCallId: 'call_1',
    result: { content: [{ type: 'text', text: '{"nodes":[{"id":"T1","unit":"°C"}]}' }] },
  });
  // The same result arrives a second time as a toolResult message_end; the
  // adapter must emit it once.
  proc.send({
    type: 'message_end',
    message: { role: 'toolResult', toolCallId: 'call_1', content: [{ type: 'text', text: 'duplicate' }] },
  });
  proc.send({ type: 'agent_end' });

  const events = await done;
  const assistant = events.find((e) => e.type === 'assistant');
  assert.ok(assistant, 'assistant frame emitted');
  assertCanonicalMessage(assistant);
  const tool = assistant.message.content.find((b) => b.type === 'tool_use');
  assert.equal(tool.name, 'idd_ontology.ontology_lookup');
  assert.equal(tool.module, 'idd_ontology');
  assert.equal(tool.tool, 'ontology_lookup');
  assert.equal(tool.transport, 'mcp-cli');
  assert.deepEqual(tool.input, { node_id: 'T1' });
  assert.equal(tool.raw_name, 'bash');

  const results = events.filter((e) => e.type === 'user');
  assert.equal(results.length, 1, 'duplicate tool results are collapsed');
  assertCanonicalMessage(results[0]);
  assert.equal(results[0].message.content[0].text, '{"nodes":[{"id":"T1","unit":"°C"}]}');
  assert.equal(results[0].message.content[0].is_error, false);

  assert.equal(events.at(-1).type, 'result');
  assert.equal(events.at(-1).subtype, 'success');
  assert.deepEqual(proc.stdin.written.map((line) => JSON.parse(line).type), ['prompt']);
});

test('an ordinary shell command is not reclassified', async () => {
  const proc = fakeOmpProcess();
  const query = createOmpQuery(proc, { runKey: 'canonical-bash', timeoutMinutes: 0.5 });
  const done = collectUntilEnd(query);

  proc.send({ type: 'ready' });
  await query.sendPrompt('list files');
  proc.send({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'call_2', name: 'bash', arguments: { command: 'ls -la' } }],
    },
  });
  proc.send({ type: 'agent_end' });

  const events = await done;
  const assistant = events.find((e) => e.type === 'assistant');
  const tool = assistant.message.content[0];
  assert.equal(tool.type, 'tool_use');
  assert.equal(tool.name, 'bash');
  assert.equal(tool.module, null);
  assert.equal(tool.transport, 'builtin');
  assert.equal(tool.input.command, 'ls -la');
});
