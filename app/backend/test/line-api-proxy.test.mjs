// Transport — outbound proxy support: when HTTP(S)_PROXY is configured,
// public targets go through the proxy (undici EnvHttpProxyAgent) while
// loopback targets stay direct so local test doubles remain reachable even
// without NO_PROXY. Regression guard for the proxied-egress deployment mode.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';

import { httpExchange } from '../src/services/line-api/fetch.mjs';

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NO_PROXY', 'no_proxy'];
function snapshotEnv() { return Object.fromEntries(PROXY_ENV_KEYS.map((k) => [k, process.env[k]])); }
function clearProxyEnv() { for (const k of PROXY_ENV_KEYS) delete process.env[k]; }
function restoreEnv(saved) {
  clearProxyEnv();
  for (const k of PROXY_ENV_KEYS) {
    if (saved[k] !== undefined) process.env[k] = saved[k];
  }
}

test('proxied egress: public host goes through HTTP_PROXY (CONNECT tunnel), loopback stays direct', async () => {
  const seenHosts = [];
  const tunnels = [];
  const origin = http.createServer((req, res) => {
    seenHosts.push(String(req.headers.host || ''));
    res.writeHead(200, { 'content-type': 'text/csv' });
    res.end('time,v\n2026-01-01T00:00:00Z,ok\n');
  });
  const originPort = await listen(origin);
  // Minimal CONNECT proxy: every tunnel is routed to the local origin server.
  const proxy = http.createServer((req, res) => { res.writeHead(405); res.end(); });
  proxy.on('connect', (req, clientSocket, head) => {
    tunnels.push(String(req.url || ''));
    const upstream = net.connect(originPort, '127.0.0.1', () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head?.length) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.on('error', () => clientSocket.destroy());
    clientSocket.on('error', () => upstream.destroy());
  });
  const proxyPort = await listen(proxy);
  const saved = snapshotEnv();
  clearProxyEnv();
  process.env.HTTP_PROXY = `http://127.0.0.1:${proxyPort}`;
  process.env.HTTPS_PROXY = `http://127.0.0.1:${proxyPort}`;
  const opts = {
    timeoutMs: 5000,
    maxBytes: 64 * 1024,
    authorize: async (u) => ({
      host: new URL(u).host,
      addresses: [{ address: new URL(u).hostname === '127.0.0.1' ? '127.0.0.1' : '93.184.216.34', family: 4 }],
    }),
  };
  try {
    const proxied = await httpExchange({ url: 'http://plant.example.com/window.csv', method: 'GET', headers: {} }, opts);
    assert.equal(proxied.status, 200);
    assert.match(proxied.bytes.toString(), /2026-01-01/);
    assert.deepEqual(tunnels, ['plant.example.com:80']);
    assert.deepEqual(seenHosts, ['plant.example.com']);

    const direct = await httpExchange({ url: `http://127.0.0.1:${originPort}/local.csv`, method: 'GET', headers: {} }, opts);
    assert.equal(direct.status, 200);
    assert.equal(tunnels.length, 1, 'loopback request must not hit the proxy');
    assert.deepEqual(seenHosts, ['plant.example.com', `127.0.0.1:${originPort}`]);
  } finally {
    restoreEnv(saved);
    await new Promise((r) => proxy.close(r));
    await new Promise((r) => origin.close(r));
  }
});