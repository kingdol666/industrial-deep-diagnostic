// Fake OMP RPC harness for HIL tests: speaks just enough of `omp --mode=rpc-ui`
// (ready → prompt → assistant toolCall ask → extension_ui_request form →
// extension_ui_response → tool result → assistant text → agent_end).
import { appendFileSync } from 'fs';

const argv = process.argv.slice(2);
const TRACE = process.env.FAKE_OMP_TRACE || '';

function trace(kind, payload = {}) {
  if (!TRACE) return;
  try {
    appendFileSync(TRACE, `${JSON.stringify({ kind, ...payload })}\n`, 'utf-8');
  } catch { /* ignore */ }
}

trace('spawn', { args: argv });

if (argv.includes('--version')) {
  process.stdout.write('omp/0.0-fake-hil\n');
  process.exit(0);
}

const send = (evt) => {
  process.stdout.write(`${JSON.stringify(evt)}\n`);
};

const FORM_HTML = '<form><fieldset><legend>Which production line should we analyze?</legend>'
  + '<label><input type="radio" name="line" value="Line A" checked> Line A</label>'
  + '<label><input type="radio" name="line" value="Line B"> Line B</label></fieldset>'
  + '<label>Notes (optional)<br><textarea name="notes" rows="3" placeholder="Anything to consider?"></textarea></label></form>';

let promptCounter = 0;
let pendingForm = null;
let buf = '';

function handlePrompt(message) {
  promptCounter += 1;
  const id = `prompt_${promptCounter}`;
  const unattended = /无人值守纪律/.test(message || '');
  trace('prompt', { id, unattended, length: String(message || '').length, preview: String(message || '').slice(0, 160) });
  send({ type: 'message_end', message: { role: 'user', content: [{ type: 'text', text: String(message || '').slice(0, 300) }] } });
  const toolCallId = `call_ask_${id}`;
  send({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [{
        type: 'toolCall',
        id: toolCallId,
        name: 'ask',
        arguments: { html: FORM_HTML },
      }],
    },
  });
  send({ type: 'tool_execution_start', toolCallId, toolName: 'ask', args: { html: FORM_HTML } });
  pendingForm = { id: `ui_${id}`, promptId: id, toolCallId, unattended };
  send({ type: 'extension_ui_request', id: pendingForm.id, method: 'form', html: FORM_HTML });
}

function finishAfterAnswer(response) {
  const { toolCallId, promptId, unattended } = pendingForm;
  pendingForm = null;
  trace('response', { promptId, response });
  const cancelled = response?.cancelled === true;
  const data = response?.data || {};
  const text = cancelled
    ? 'HIL cancelled by host'
    : `User answered: line=${data.line || ''}; notes=${data.notes || ''}`;
  send({
    type: 'tool_execution_end',
    toolCallId,
    toolName: 'ask',
    result: { content: [{ type: 'text', text }], isError: cancelled },
  });
  send({
    type: 'message_end',
    message: { role: 'toolResult', toolCallId, toolName: 'ask', content: [{ type: 'text', text }], isError: cancelled },
  });
  send({
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'text', text: unattended ? 'Unattended run done.' : `Chat/diagnosis done. ${text}` }] },
  });
  send({ type: 'agent_end' });
}

process.stdin.setEncoding('utf-8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { continue; }
    if (msg.type === 'get_state') {
      // OMP tool transport startup verification: publish the MCP command list
      // the backend expects to see in get_state.systemPrompt.
      send({
        type: 'response',
        id: msg.id,
        command: 'get_state',
        success: true,
        data: {
          dumpTools: [],
          systemPrompt: [[
            'MCP Tool Commands:',
            'mcp__idd_ontology_ontology_overview',
            'mcp__idd_ontology_ontology_lookup',
            'mcp__idd_ontology_ontology_impact',
            'mcp__idd_ontology_ontology_diff',
            'mcp__idd_linedata_list_sources',
            'mcp__idd_linedata_fetch_window',
            'mcp__idd_linedata_stage_to_run',
            'mcp__idd_memory_memory_search',
            'mcp__idd_memory_memory_get',
            'mcp__idd_memory_memory_propose',
          ].join('\n')],
        },
      });
    } else if (msg.type === 'prompt') {
      handlePrompt(msg.message || '');
    } else if (msg.type === 'extension_ui_response') {
      if (pendingForm && pendingForm.id === msg.id) finishAfterAnswer(msg);
      else trace('stray_response', msg);
    }
  }
});
process.stdin.on('end', () => process.exit(0));

send({
  type: 'ready',
  protocolVersion: 1,
  supportedProtocolVersions: [1, 2],
  maxFrameBytes: 1048576,
  supportsBashExcludeFromContext: true,
});
