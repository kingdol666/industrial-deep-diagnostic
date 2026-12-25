#!/usr/bin/env node
// Long-running fake plant API for live acceptance — loopback only.
//
// Starts the shared fixture (app/backend/test/fixtures/fake-plant-api.mjs) plus
// a small control HTTP server so a running acceptance can steer the "plant":
//   POST /control/empty-next  {n}      next n CSV answers are header-only
//   POST /control/token       {token}  change/clear the expected bearer token
//   POST /control/delay       {ms}     extra latency on CSV routes
//   GET  /control/state                call counts + current knobs
//
// Usage: node scripts/e2e/fake-plant-serve.mjs --state <path> --token <t>
// Writes { plantUrl, controlUrl, pid } to <path> once listening; SIGTERM/SIGINT
// shuts both servers down.
import { writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakePlantApi } from '../../app/backend/test/fixtures/fake-plant-api.mjs';

const args = process.argv.slice(2);
const opt = (n, d = null) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const STATE = resolve(opt('state') || join(dirname(fileURLToPath(import.meta.url)), '.fake-plant-state.json'));
const TOKEN = opt('token') || 'live-plant-secret';

const plant = await startFakePlantApi({ token: TOKEN });

const control = createServer((req, res) => {
  const send = (code, body) => {
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const read = async () => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { return {}; }
  };
  (async () => {
    if (req.method === 'GET' && req.url === '/control/state') {
      return send(200, {
        calls: plant.state.calls.length, peer_calls: plant.state.peerCalls.length,
        empty_next: plant.state.emptyNext, delay_ms: plant.state.delayMs,
        token_set: plant.state.token !== null, plant_url: plant.url,
      });
    }
    if (req.method === 'POST' && req.url === '/control/empty-next') {
      plant.control.setEmptyNext((await read()).n ?? 1);
      return send(200, { ok: true, empty_next: plant.state.emptyNext });
    }
    if (req.method === 'POST' && req.url === '/control/token') {
      const { token } = await read();
      plant.control.setToken(token === null ? null : String(token ?? TOKEN));
      return send(200, { ok: true, token_set: plant.state.token !== null });
    }
    if (req.method === 'POST' && req.url === '/control/delay') {
      plant.control.setDelay((await read()).ms ?? 0);
      return send(200, { ok: true, delay_ms: plant.state.delayMs });
    }
    return send(404, { message: 'no such control route' });
  })().catch((err) => send(500, { message: err.message }));
});
await new Promise((r) => control.listen(0, '127.0.0.1', r));

writeFileSync(STATE, `${JSON.stringify({
  plant_url: plant.url,
  control_url: `http://127.0.0.1:${control.address().port}`,
  pid: process.pid,
})}\n`);

const shutdown = async () => {
  try { plant.control.reset(); } catch { /* best effort */ }
  await plant.close();
  await new Promise((r) => control.close(r));
  process.exit(0);
};
for (const signal of ['SIGTERM', 'SIGINT', 'SIGBREAK']) process.on(signal, () => { shutdown(); });
console.log(`[fake-plant] plant=${plant.url} control=${control.address().port} state=${STATE}`);
setInterval(() => {}, 60_000); // keep the event loop alive
