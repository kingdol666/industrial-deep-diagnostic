// HIL protocol helpers + pending-request manager (pure + registry).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseOmpFormHtml, normalizeOmpUiRequest, buildOmpUiResponse,
  buildClaudeCanUseTool, buildClaudeAskAnswers, formatHilAnswerText,
  normalizeQuestionResponse, normalizeClaudeQuestions,
} from '../src/engine/hil-protocol.mjs';
import {
  openHil, resolveHil, resolveScopedHil, cancelScope, getPendingHil,
  findPendingByNative, resetHilManagerForTests, hilManagerStats,
} from '../src/services/hil.service.mjs';

test('parseOmpFormHtml parses the live OMP ask form (radio + textarea)', () => {
  const html = `<form>
  <fieldset>
    <legend>Which production line should we analyze?</legend>
    <label><input type="radio" name="line" value="Line A"> Line A</label>
    <label><input type="radio" name="line" value="Line B"> Line B</label>
  </fieldset>
  <label>Notes (optional)
    <textarea name="notes" rows="4" placeholder="Anything else to consider?"></textarea>
  </label>
</form>`;
  const model = parseOmpFormHtml(html);
  assert.equal(model.valid, true);
  const line = model.fields.find((f) => f.name === 'line');
  assert.equal(line.type, 'radio');
  assert.equal(line.label, 'Which production line should we analyze?');
  assert.equal(line.section, 'Which production line should we analyze?');
  assert.deepEqual(line.options.map((o) => [o.label, o.value, o.checked]), [
    ['Line A', 'Line A', false], ['Line B', 'Line B', false],
  ]);
  const notes = model.fields.find((f) => f.name === 'notes');
  assert.equal(notes.type, 'textarea');
  assert.equal(notes.label, 'Notes (optional)');
  assert.equal(notes.placeholder, 'Anything else to consider?');
  assert.equal(notes.rows, 4);

  const res = buildOmpUiResponse({ kind: 'form', nativeId: 'u1', payload: model }, {
    data: { line: 'Line B', notes: 'check drift' },
  });
  assert.deepEqual(res, { type: 'extension_ui_response', id: 'u1', data: { line: 'Line B', notes: 'check drift' } });
});

test('parseOmpFormHtml parses checkbox groups, select, number, hidden, required and booldeck', () => {
  const html = `<form>
    <input type="hidden" name="run_ref" value="r42">
    <fieldset><legend>Checks</legend>
      <label><input type="checkbox" name="checks" value="temp" checked> Temperature</label>
      <label><input type="checkbox" name="checks" value="drive"> Drive</label>
    </fieldset>
    <label>Mode <select name="mode" required><option value="fast">Fast</option><option value="full" selected>Full</option></select></label>
    <label>Limit <input type="number" name="limit" min="1" max="10" value="5" required></label>
    <input type="checkbox" name="confirm" value="yes">
  </form>`;
  const model = parseOmpFormHtml(html);
  assert.equal(model.hidden.run_ref, 'r42');
  const checks = model.fields.find((f) => f.name === 'checks');
  assert.equal(checks.type, 'checkbox');
  assert.equal(checks.multiSelect, true);
  assert.equal(checks.options.length, 2);
  assert.equal(checks.options[0].checked, true);
  const mode = model.fields.find((f) => f.name === 'mode');
  assert.equal(mode.type, 'select');
  assert.equal(mode.required, true);
  assert.equal(mode.value, 'full');
  assert.deepEqual(mode.options.map((o) => o.value), ['fast', 'full']);
  const limit = model.fields.find((f) => f.name === 'limit');
  assert.equal(limit.type, 'number');
  assert.equal(limit.min, 1);
  assert.equal(limit.max, 10);

  const data = buildOmpUiResponse({ kind: 'form', nativeId: 'u2', payload: model }, {
    data: { checks: ['temp', 'drive'], mode: 'full', limit: '7', confirm: true },
  }).data;
  assert.deepEqual(data, { run_ref: 'r42', checks: ['temp', 'drive'], mode: 'full', limit: 7, confirm: 'yes' });

  const deck = parseOmpFormHtml(`<form><booldeck yes="Fix" no="Ignore">
    <card name="n_plus_one"><p>N+1 queries in /orders</p></card>
    <card name="stale_badge">Badge count lags</card>
  </booldeck></form>`);
  assert.equal(deck.fields.length, 0);
  assert.deepEqual(deck.cards.map((c) => [c.name, c.yes, c.no]), [
    ['n_plus_one', 'Fix', 'Ignore'], ['stale_badge', 'Fix', 'Ignore'],
  ]);
  const deckData = buildOmpUiResponse({ kind: 'form', nativeId: 'u3', payload: deck }, {
    data: { n_plus_one: true, stale_badge: false },
  }).data;
  assert.deepEqual(deckData, { n_plus_one: true, stale_badge: false });
});

test('normalizeOmpUiRequest covers ask/form/confirm/select/input/editor and ignores one-way methods', () => {
  assert.equal(normalizeOmpUiRequest({ type: 'extension_ui_request', id: 'x', method: 'setWidget' }), null);
  assert.equal(normalizeOmpUiRequest({ type: 'extension_ui_request', id: 'x', method: 'notify`' }), null);

  const ask = normalizeOmpUiRequest({
    type: 'extension_ui_request', id: 'a1', method: 'ask',
    questions: [{ id: 'env', question: 'Which env?', options: [{ label: 'prod', description: 'live' }, { label: 'dev' }], multi: false, recommended: 1 }],
  });
  assert.equal(ask.kind, 'question');
  assert.equal(ask.payload.questions[0].multiSelect, false);
  assert.equal(ask.payload.questions[0].recommended, 1);
  const askResp = buildOmpUiResponse({ kind: 'question', nativeId: 'a1', payload: ask.payload }, {
    answers: { env: { selectedOptions: ['prod'], customInput: '' } },
  });
  assert.deepEqual(askResp, { type: 'extension_ui_response', id: 'a1', answers: [{ id: 'env', selectedOptions: ['prod'] }] });

  // OMP single-select forbids selecting an option AND a custom answer together.
  const customResp = buildOmpUiResponse({ kind: 'question', nativeId: 'a1', payload: ask.payload }, {
    answers: { env: { selectedOptions: ['prod'], customInput: 'staging' } },
  });
  assert.deepEqual(customResp.answers, [{ id: 'env', selectedOptions: [], customInput: 'staging' }]);

  const confirm = normalizeOmpUiRequest({ type: 'extension_ui_request', id: 'c1', method: 'confirm', title: 'Approve?', message: 'Run bash' });
  assert.equal(confirm.kind, 'confirm');
  assert.deepEqual(
    buildOmpUiResponse({ kind: 'confirm', nativeId: 'c1', payload: confirm.payload }, { confirmed: true }),
    { type: 'extension_ui_response', id: 'c1', confirmed: true },
  );

  const select = normalizeOmpUiRequest({
    type: 'extension_ui_request', id: 's1', method: 'select', title: 'Allow tool?',
    options: ['Allow once', 'Deny'], optionDetails: [{ description: 'run it' }, {}],
    approval: true, toolCallId: 'call_1', selectionMarker: 'radio',
  });
  assert.equal(select.kind, 'select');
  assert.equal(select.payload.approval, true);
  assert.equal(select.payload.toolCallId, 'call_1');
  assert.equal(select.payload.options[0].description, 'run it');
  assert.deepEqual(
    buildOmpUiResponse({ kind: 'select', nativeId: 's1', payload: select.payload }, { value: 'Allow once' }),
    { type: 'extension_ui_response', id: 's1', value: 'Allow once' },
  );

  const input = normalizeOmpUiRequest({ type: 'extension_ui_request', id: 'i1', method: 'input', title: 'Key?', placeholder: 'key', secret: true });
  assert.equal(input.payload.secret, true);
  assert.deepEqual(
    buildOmpUiResponse({ kind: 'input', nativeId: 'i1', payload: input.payload }, { value: 'abc' }),
    { type: 'extension_ui_response', id: 'i1', value: 'abc' },
  );
  const editor = normalizeOmpUiRequest({ type: 'extension_ui_request', id: 'e1', method: 'editor', title: 'Notes', prefill: 'x' });
  assert.equal(editor.kind, 'editor');
  assert.equal(editor.payload.prefill, 'x');

  const cancelled = buildOmpUiResponse({ kind: 'form', nativeId: 'f1', payload: {} }, { cancelled: true });
  assert.deepEqual(cancelled, { type: 'extension_ui_response', id: 'f1', cancelled: true });
});

test('Claude AskUserQuestion answers are keyed by full question text; canUseTool returns updatedInput', async () => {
  const questions = normalizeClaudeQuestions([
    { question: 'Which line?', header: 'Line', options: [{ label: 'Line A', description: 'a' }, { label: 'Line B', description: 'b' }], multiSelect: false },
    { question: 'Which checks?', header: 'Checks', options: [{ label: 'Temp', description: '' }, { label: 'Drive', description: '' }], multiSelect: true },
  ]);
  const answers = buildClaudeAskAnswers(questions, {
    answers: {
      q1: { selectedOptions: ['Line B'], customInput: '' },
      q2: { selectedOptions: ['Temp', 'Drive'], customInput: 'Pressure' },
    },
  });
  assert.deepEqual(answers, {
    'Which line?': 'Line B',
    'Which checks?': 'Temp, Drive, Pressure',
  });

  // legacy text-keyed answers still normalize for compatibility
  const legacy = buildClaudeAskAnswers(questions, { answers: { 'Which line?': 'Line A', 'Which checks?': 'Temp' } });
  assert.deepEqual(legacy, { 'Which line?': 'Line A', 'Which checks?': 'Temp' });

  const calls = [];
  const hil = {
    async request(req) {
      calls.push(req);
      if (req.kind === 'question') {
        return { status: 'answered', response: { answers: { q1: { selectedOptions: ['Line A'], customInput: '' } } } };
      }
      return { status: 'answered', response: { approved: true } };
    },
  };
  const canUse = buildClaudeCanUseTool(hil);
  const askResult = await canUse('AskUserQuestion', {
    questions: [{ question: 'Which line?', header: 'Line', options: [{ label: 'Line A', description: 'a' }, { label: 'Line B', description: 'b' }], multiSelect: false }],
  }, { toolUseID: 'toolu_1', requestId: 'req_1' });
  assert.equal(calls[0].kind, 'question');
  assert.equal(calls[0].nativeMethod, 'AskUserQuestion');
  assert.deepEqual(askResult, {
    behavior: 'allow',
    updatedInput: {
      questions: [{ question: 'Which line?', header: 'Line', options: [{ label: 'Line A', description: 'a' }, { label: 'Line B', description: 'b' }], multiSelect: false }],
      answers: { 'Which line?': 'Line A' },
    },
  });

  const permResult = await canUse('Bash', { command: 'rm -rf tmp' }, { toolUseID: 'toolu_2', title: 'Run bash', description: 'dangerous' });
  assert.equal(calls[1].kind, 'approval');
  assert.equal(permResult.behavior, 'allow');

  const denyHil = { async request() { return { status: 'cancelled', response: { cancelled: true } }; } };
  const deny = await buildClaudeCanUseTool(denyHil)('AskUserQuestion', { questions: [] }, {});
  assert.equal(deny.behavior, 'deny');
});

test('HIL manager opens, resolves, cancels by scope and matches native ids', async () => {
  resetHilManagerForTests();
  const a = openHil({
    scope: 'run', targetId: 'run1', harness: 'omp', kind: 'question',
    payload: { questions: [{ id: 'q1', question: 'Q?', options: [] }] },
    native: { id: 'native-1', method: 'ask' },
  });
  assert.equal(getPendingHil('run', 'run1').hilId, a.hilId);
  assert.equal(getPendingHil('run', 'run1').harness, 'omp');
  assert.equal(findPendingByNative('run', 'run1', 'native-1')?.hilId, a.hilId);
  assert.equal(resolveScopedHil('run', 'wrong-run', a.hilId, {}), null);
  const resolved = resolveScopedHil('run', 'run1', a.hilId, { answers: {} }, 'answered');
  assert.equal(resolved.status, 'answered');
  const settled = await a.promise;
  assert.equal(settled.status, 'answered');
  assert.equal(getPendingHil('run', 'run1'), null);

  const c = openHil({ scope: 'run', targetId: 'run1', harness: 'omp', kind: 'input', payload: { title: 'Next?' } });
  assert.equal(
    resolveScopedHil('run', 'run1', a.hilId, { value: 'stale' }),
    null,
    'a stale hilId must not settle a newer pending prompt',
  );
  assert.equal(getPendingHil('run', 'run1')?.hilId, c.hilId);
  assert.equal(resolveScopedHil('run', 'run1', c.hilId, { value: 'fresh' }).status, 'answered');
  assert.equal((await c.promise).response.value, 'fresh');

  const b = openHil({ scope: 'chat', targetId: 'chat1', harness: 'claude', kind: 'approval', payload: { title: 't' } });
  assert.equal(getPendingHil('chat', 'chat1').hilId, b.hilId);
  assert.equal(cancelScope('chat', 'chat1', 'stopped'), 1);
  const bSettled = await b.promise;
  assert.equal(bSettled.status, 'cancelled');
  assert.equal(bSettled.response.reason, 'stopped');
  assert.equal(resolveHil(b.hilId, {}), null, 'cannot resolve twice');
  assert.deepEqual(hilManagerStats(), { pending: 0, scopes: 0 });
});

test('formatHilAnswerText summarizes answers for transcripts', () => {
  assert.equal(formatHilAnswerText('question', { questions: [{ id: 'q1', question: 'Which?', options: [{ label: 'A', description: '' }], multiSelect: false }] }, { answers: { q1: { selectedOptions: ['A'], customInput: '' } } }), '- Which?: A');
  assert.equal(formatHilAnswerText('confirm', {}, { confirmed: true }), '已确认 / confirmed');
  assert.equal(formatHilAnswerText('select', {}, { value: 'Allow once' }), 'Allow once');
  assert.equal(formatHilAnswerText('question', {}, { cancelled: true }), '（已取消 / cancelled）');
  assert.equal(normalizeQuestionResponse([{ id: 'q1', question: 'Q', options: [{ label: 'A' }], multiSelect: false }], { answers: { Q: 'A' } }).list[0].selectedOptions[0], 'A');
});
