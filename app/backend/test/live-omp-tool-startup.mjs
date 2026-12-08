// Opt-in live smoke: does the real OMP binary publish our MCP tool commands?
//
//   cd app/backend && node test/live-omp-tool-startup.mjs
//
// No model inference is performed — it only spawns OMP RPC, asks get_state and
// checks that every `mcp__idd_*` command the registry declared is present in
// the system prompt (OMP 19.4) or dumpTools (future native registration).
// Exit 0 = PASS, 1 = FAIL (missing commands / startup error).
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

import { bindToolRuntime } from '../src/services/tool-runtime.service.mjs';
import { prepareToolAttempt, resolveOmpBinary } from '../src/engine/omp-client.mjs';

const run = {
  run_id: 'live_tool_startup_smoke',
  harness: 'omp',
  scene_name: 'live tool smoke',
  workspace_path: null,
};

let runtime = null;
let attempt = null;
let proc = null;
try {
  runtime = await bindToolRuntime({ run });
  const commands = [...runtime.registry.commandNames];
  console.log('registry commands:', commands.join(', '));
  attempt = prepareToolAttempt({
    servers: runtime.transports.map(({ name, url, token }) => ({ name, url, token })),
  });
  const binary = resolveOmpBinary();
  console.log('spawning:', binary, attempt.args.join(' '));
  proc = spawn(binary, ['--mode=rpc', '-p', ...attempt.args], {
    env: { ...process.env, ...attempt.env },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', (d) => { stderr += d.toString(); });

  const state = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`get_state timeout; stderr=${stderr.slice(-500)}`)), 60000);
    proc.stdout.on('data', (d) => {
      buf += d.toString();
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let evt;
        try { evt = JSON.parse(line); } catch { continue; }
        if (evt.type === 'ready') {
          setTimeout(() => proc.stdin.write(`${JSON.stringify({ type: 'get_state', id: 'smoke' })}\n`), 2500);
        }
        if (evt.type === 'response' && evt.id === 'smoke') { clearTimeout(timer); resolve(evt); }
      }
    });
    proc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`omp exited ${code}; stderr=${stderr.slice(-500)}`)); });
  });

  const data = state.data || {};
  const native = new Set((data.dumpTools || []).map((tool) => tool.name));
  const prompt = (data.systemPrompt || []).join('\n');
  const missing = commands.filter((name) => !native.has(name) && !prompt.includes(name));
  console.log('model:', data.model ? `${data.model.provider}/${data.model.id}` : '(none)');
  console.log('tool count:', native.size);
  console.log('commands in system prompt:', commands.length - missing.length, '/', commands.length);
  if (missing.length) {
    console.error('MISSING:', missing.join(', '));
    console.error('systemPrompt excerpt:', prompt.slice(0, 1200));
    process.exitCode = 1;
  } else {
    console.log('PASS: every declared idd tool command is published to the model');
  }
} catch (err) {
  console.error('FAIL:', err.message);
  process.exitCode = 1;
} finally {
  try { proc?.kill(); } catch { /* best effort */ }
  await delay(200);
  attempt?.cleanup?.();
  await runtime?.close?.();
}
