// OMP RPC native HIL: extension_ui_request → hil.request callback → response
// frame written back to the live process (no stream break, no restart).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { createOmpQuery } from '../src/engine/omp-client.mjs';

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

const tick = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

test('OMP extension_ui_request form pauses, waits for hil.request, and writes extension_ui_response', async () => {
  const proc = fakeOmpProcess();
  const requests = [];
  let cancelled = null;
  const hil = {
    request: async (req) => {
      requests.push(req);
      return { status: 'answered', response: { data: { line: 'Line B', notes: 'check drift' } } };
    },
    cancel: (info) => { cancelled = info; },
  };
  const query = createOmpQuery(proc, { runKey: 'hil-form', timeoutMinutes: 0.5, hil });
  const events = [];
  const done = (async () => {
    for await (const msg of query) {
      events.push(msg);
      if (msg.type === 'result') break;
    }
  })();

  proc.send({ type: 'ready' });
  await query.sendPrompt('ask me');
  proc.send({
    type: 'extension_ui_request',
    id: 'ui-form-1',
    method: 'form',
    html: '<form><fieldset><legend>Which line?</legend><label><input type="radio" name="line" value="Line A"> Line A</label><label><input type="radio" name="line" value="Line B"> Line B</label></fieldset><label>Notes <textarea name="notes"></textarea></label></form>',
  });
  await tick();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].harness, 'omp');
  assert.equal(requests[0].kind, 'form');
  assert.equal(requests[0].nativeId, 'ui-form-1');
  assert.equal(requests[0].nativeMethod, 'form');
  assert.equal(requests[0].payload.fields.find((f) => f.name === 'line').options.length, 2);

  const frames = proc.stdin.written.map((line) => JSON.parse(line));
  const response = frames.find((f) => f.type === 'extension_ui_response');
  assert.deepEqual(response, {
    type: 'extension_ui_response',
    id: 'ui-form-1',
    data: { line: 'Line B', notes: 'check drift' },
  });
  // The stream stays alive: OMP continues in the same process.
  assert.equal(events.some((e) => e.type === 'result'), false);

  proc.send({ type: 'extension_ui_request', id: 'ui-s1', method: 'setWidget', widgetKey: 'autoresearch' });
  proc.send({ type: 'extension_ui_request', id: 'ui-c1', method: 'cancel', targetId: 'other-pending' });
  await tick();
  assert.equal(cancelled?.nativeId, 'other-pending', 'server cancel routed to hil.cancel');

  proc.send({
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Answers received' }] },
  });
  proc.send({ type: 'agent_end' });
  await done;

  const assistant = events.find((e) => e.type === 'assistant');
  assert.equal(assistant.message.content[0].text, 'Answers received');
  assert.equal(events.at(-1).type, 'result');
  assert.equal(events.at(-1).subtype, 'success');
});

test('OMP HIL cancelled/timeout response uses extension_ui_response cancelled flag', async () => {
  const proc = fakeOmpProcess();
  const hil = { request: async () => ({ status: 'cancelled', response: { cancelled: true } }) };
  const query = createOmpQuery(proc, { runKey: 'hil-cancel', timeoutMinutes: 0.5, hil });
  const done = (async () => {
    for await (const msg of query) {
      if (msg.type === 'result') break;
    }
  })();
  proc.send({ type: 'ready' });
  await query.sendPrompt('q');
  proc.send({
    type: 'extension_ui_request',
    id: 'ui-ask-1',
    method: 'ask',
    questions: [{ id: 'which', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }], multi: false }],
  });
  await tick();
  const response = proc.stdin.written.map((l) => JSON.parse(l)).find((f) => f.type === 'extension_ui_response');
  assert.equal(response.id, 'ui-ask-1');
  assert.equal(response.cancelled, true);
  proc.send({ type: 'agent_end' });
  await done;
});

test('OMP ask-method answers map to AnswersUiResponse with selectedOptions/customInput', async () => {
  const proc = fakeOmpProcess();
  const hil = {
    request: async () => ({
      status: 'answered',
      response: { answers: { which: { selectedOptions: ['B'], customInput: '' }, env: { selectedOptions: [], customInput: 'staging' } } },
    }),
  };
  const query = createOmpQuery(proc, { runKey: 'hil-ask', timeoutMinutes: 0.5, hil });
  const done = (async () => {
    for await (const msg of query) {
      if (msg.type === 'result') break;
    }
  })();
  proc.send({ type: 'ready' });
  await query.sendPrompt('q');
  proc.send({
    type: 'extension_ui_request',
    id: 'ui-ask-2',
    method: 'ask',
    questions: [
      { id: 'which', question: 'Which?', options: [{ label: 'A' }, { label: 'B' }], multi: false },
      { id: 'env', question: 'Env?', options: [{ label: 'prod' }, { label: 'dev' }], multi: true },
    ],
  });
  await tick();
  const response = proc.stdin.written.map((l) => JSON.parse(l)).find((f) => f.type === 'extension_ui_response');
  assert.deepEqual(response, {
    type: 'extension_ui_response',
    id: 'ui-ask-2',
    answers: [
      { id: 'which', selectedOptions: ['B'] },
      { id: 'env', selectedOptions: [], customInput: 'staging' },
    ],
  });
  proc.send({ type: 'agent_end' });
  await done;
});

test('OMP rpc-ui startup: get_state is polled until MCP tool commands appear before prompting', async () => {
  const proc = fakeOmpProcess();
  const query = createOmpQuery(proc, {
    runKey: 'hil-tools-poll',
    timeoutMinutes: 0.5,
    expectedToolCommands: ['mcp__idd_ontology_ontology_lookup', 'mcp__idd_linedata_fetch_window'],
  });
  const done = (async () => {
    const out = [];
    for await (const msg of query) {
      out.push(msg);
      if (msg.type === 'result') break;
    }
    return out;
  })();
  proc.send({ type: 'ready' });
  await tick(20);
  const firstStates = proc.stdin.written.map((l) => JSON.parse(l)).filter((f) => f.type === 'get_state');
  assert.ok(firstStates.length >= 1, 'initial get_state sent');
  assert.equal(proc.stdin.written.some((l) => JSON.parse(l).type === 'prompt'), false, 'prompt waits for verification');
  // First response: ready but MCP tools not connected yet.
  proc.send({ type: 'response', id: firstStates[0].id, command: 'get_state', success: true, data: { dumpTools: [{ name: 'bash' }], systemPrompt: ['no mcp yet'] } });
  await tick(50);
  assert.equal(proc.stdin.written.some((l) => JSON.parse(l).type === 'prompt'), false, 'still waiting, not failing');
  // Wait for a poll frame, then publish the MCP commands.
  await tick(700);
  const states = proc.stdin.written.map((l) => JSON.parse(l)).filter((f) => f.type === 'get_state');
  assert.ok(states.length >= 2, `poll retried get_state (${states.length})`);
  proc.send({
    type: 'response', id: states[states.length - 1].id, command: 'get_state', success: true,
    data: { dumpTools: [{ name: 'bash' }], systemPrompt: ['MCP Tool Commands: mcp__idd_ontology_ontology_lookup mcp__idd_linedata_fetch_window'] },
  });
  await query.sendPrompt('after tools ready');
  assert.equal(proc.stdin.written.some((l) => JSON.parse(l).type === 'prompt'), true, 'prompt sent after tools verified');
  proc.send({ type: 'agent_end' });
  const events = await done;
  assert.equal(events.at(-1).type, 'result');
  assert.equal(events.at(-1).subtype, 'success');
});
