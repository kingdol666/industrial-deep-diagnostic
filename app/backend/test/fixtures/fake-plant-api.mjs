// Fake plant API fixture (plan §10.2) — loopback only.
//
// One factory starts two HTTP servers on 127.0.0.1 with random ports:
//   api  — the "plant" endpoint under test
//   peer — a second origin, used to prove that a cross-origin redirect drops
//          every credential before the hop
//
// Routes (on the api server unless noted):
//   POST /api/trend            bearer-protected (when a token is given) JSON
//                              { beginTime, endTime } → UTF-8 CSV rows, 1/min
//   GET  /csv/utf8             fixed UTF-8 CSV
//   GET  /csv/gbk              GBK bytes: title line + `;` header + rows + footer
//   GET  /json/records         { code: 0, data: [records] }
//   GET  /json/columns         { time: [...], temp_C: [...], pressure_bar: [...] }
//   GET  /json/file-url        { success: true, url: "<base>/file/trend.csv" }
//   GET  /file/trend.csv       the CSV the file-url envelope points at
//   GET  /html/login           an HTML login page (never data)
//   GET  /auth/401, /rate/429, /error/500
//   GET  /slow                 waits `state.slowMs` then CSV
//   GET  /large                ~2.5 MB CSV (`state.largeRows` rows)
//   GET  /empty                header-only CSV
//   GET  /redirect/same        302 → /csv/utf8
//   GET  /redirect/peer        302 → peer /csv/utf8 (peer records the headers)
//   GET  /redirect/hop?left=N  302 → itself until left=0, then CSV
//   GET  /health               { ok: true }
//
// Control surface (returned object): `state.calls`, `state.peerCalls`,
// `control.setEmptyNext(n)` (the next n CSV answers carry a header only),
// `control.setDelay(ms)` (extra latency on the CSV routes), `control.setToken`,
// `control.reset()`.
import { createServer } from 'node:http';

export const DEFAULT_CSV_HEADER = 'time,temp_C,pressure_bar';

// "乐凯 FW3 导出" / "时间;温度;压力" / two data rows / "合计;360;8" in GBK.
const GBK_EXPORT = Buffer.concat([
  Buffer.from([0xc0, 0xd6, 0xbf, 0xc6, 0x20, 0x46, 0x57, 0x33, 0x20, 0xb5, 0xbc, 0xb3, 0xf6, 0x0a]),
  Buffer.from([0xca, 0xb1, 0xbc, 0xe4, 0x3b, 0xce, 0xc2, 0xb6, 0xc8, 0x3b, 0xd1, 0xb9, 0xc1, 0xa6, 0x0a]),
  Buffer.from('2026/12/20 09:50:00;180.1;4.2\n2026/12/20 09:51:00;180.3;4.1\n', 'latin1'),
  Buffer.from([0xba, 0xcf, 0xbc, 0xc6, 0x3b, 0x33, 0x36, 0x30, 0x3b, 0x38, 0x0a]),
]);

/** CSV rows ending at `endMs` (one row per step), ISO UTC timestamps. */
export function csvRows({ rows = 12, stepMs = 60_000, endMs = Date.now(), header = DEFAULT_CSV_HEADER } = {}) {
  const lines = [header];
  for (let i = 0; i < rows; i += 1) {
    const t = endMs - (rows - i) * stepMs;
    lines.push(`${new Date(t).toISOString()},${(180 + i / 10).toFixed(1)},${(4.2 - i / 100).toFixed(2)}`);
  }
  return `${lines.join('\n')}\n`;
}

/** `YYYY-MM-DD HH:mm:ss` in Asia/Shanghai (+08:00) → epoch ms (NaN when malformed). */
function shanghaiToMs(text) {
  return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(text || ''))
    ? Date.parse(`${text.replace(' ', 'T')}+08:00`) : Number.NaN;
}

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    server,
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(resolve);
    }),
  };
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return raw; }
}

/**
 * @param {{ token?: string|null, slowMs?: number, delayMs?: number, largeRows?: number }} [options]
 */
export async function startFakePlantApi(options = {}) {
  const state = {
    token: options.token ?? null,
    slowMs: options.slowMs ?? 1200,
    delayMs: options.delayMs ?? 0,
    largeRows: options.largeRows ?? 60_000,
    emptyNext: 0,
    calls: [],
    peerCalls: [],
  };
  let api = null;
  let peer = null;
  const base = () => api.url;

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
  };
  const authorized = (req) => !state.token || req.headers.authorization === `Bearer ${state.token}`;
  const csvReply = (res, body) => {
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="trend.csv"' });
    res.end(body);
  };
  /** CSV answers honour `emptyNext` and `delayMs`. */
  const sendCsv = async (req, res, produce) => {
    if (state.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    if (state.emptyNext > 0) {
      state.emptyNext -= 1;
      csvReply(res, `${DEFAULT_CSV_HEADER}\n`);
      return;
    }
    csvReply(res, produce());
  };

  const handler = async (req, res, seen) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const path = url.pathname;
    const body = req.method === 'POST' ? await readBody(req) : null;
    seen.push({ method: req.method, url: req.url, headers: { ...req.headers }, body });

    if (path === '/health') return json(res, 200, { ok: true });

    if (path === '/api/trend') {
      if (!authorized(req)) return json(res, 401, { message: 'unauthorized' });
      if (req.method !== 'POST') return json(res, 405, { message: 'POST only' });
      const from = shanghaiToMs(body?.beginTime);
      const to = shanghaiToMs(body?.endTime);
      return sendCsv(req, res, () => {
        if (Number.isFinite(from) && Number.isFinite(to) && to > from) {
          const rows = Math.max(1, Math.min(600, Math.round((to - from) / 60_000)));
          return csvRows({ rows, endMs: to });
        }
        return csvRows();
      });
    }

    if (path === '/csv/utf8') return sendCsv(req, res, () => csvRows());
    if (path === '/csv/gbk') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      return res.end(GBK_EXPORT);
    }
    if (path === '/empty') return csvReply(res, `${DEFAULT_CSV_HEADER}\n`);
    if (path === '/json/records') {
      return json(res, 200, {
        code: 0,
        data: [
          { time: '2026-12-20T01:50:00Z', temp_C: 180.1, pressure_bar: 4.2 },
          { time: '2026-12-20T01:51:00Z', temp_C: 180.2, pressure_bar: 4.1 },
        ],
      });
    }
    if (path === '/json/columns') {
      return json(res, 200, {
        time: ['2026-12-20T01:50:00Z', '2026-12-20T01:51:00Z'],
        temp_C: [180.1, 180.2],
        pressure_bar: [4.2, 4.1],
      });
    }
    if (path === '/json/file-url') {
      if (!authorized(req)) return json(res, 401, { message: 'unauthorized' });
      return json(res, 200, { success: true, url: `${base()}/file/trend.csv` });
    }
    if (path === '/file/trend.csv') return sendCsv(req, res, () => csvRows());
    if (path === '/html/login') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end('<!doctype html><html><body><form action="/login">请登录</form></body></html>');
    }
    if (path === '/auth/401') return json(res, 401, { message: 'token expired' });
    if (path === '/rate/429') return json(res, 429, { message: 'too many requests' }, { 'Retry-After': '5' });
    if (path === '/error/500') return json(res, 500, { message: 'internal plant error' });
    if (path === '/slow') {
      await new Promise((resolve) => setTimeout(resolve, state.slowMs));
      if (res.writableEnded || req.destroyed) return undefined;
      return csvReply(res, csvRows());
    }
    if (path === '/large') {
      // One big text body: the engine must refuse it at its byte cap while streaming.
      const row = '2026-12-20T01:50:00.000Z,180.1,4.2\n';
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8' });
      res.write(`${DEFAULT_CSV_HEADER}\n`);
      for (let i = 0; i < state.largeRows && !res.destroyed; i += 1) res.write(row);
      return res.end();
    }
    if (path === '/redirect/same') {
      res.writeHead(302, { Location: `${base()}/csv/utf8` });
      return res.end();
    }
    if (path === '/redirect/peer') {
      res.writeHead(302, { Location: `${peer.url}/csv/utf8` });
      return res.end();
    }
    if (path === '/redirect/hop') {
      const left = Number(url.searchParams.get('left')) || 0;
      if (left <= 0) return sendCsv(req, res, () => csvRows());
      res.writeHead(302, { Location: `${base()}/redirect/hop?left=${left - 1}` });
      return res.end();
    }
    return json(res, 404, { message: `no such route: ${path}` });
  };

  api = await listen((req, res) => handler(req, res, state.calls).catch((err) => json(res, 500, { message: err.message })));
  peer = await listen((req, res) => {
    state.peerCalls.push({ method: req.method, url: req.url, headers: { ...req.headers } });
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    if (path === '/csv/utf8') return csvReply(res, csvRows());
    return json(res, 404, { message: 'peer: no such route' });
  });

  return {
    url: api.url,
    peerUrl: peer.url,
    state,
    control: {
      setEmptyNext(count = 1) { state.emptyNext = Math.max(0, Number(count) || 0); },
      setDelay(ms) { state.delayMs = Math.max(0, Number(ms) || 0); },
      setToken(token) { state.token = token || null; },
      reset() { state.calls.length = 0; state.peerCalls.length = 0; state.emptyNext = 0; state.delayMs = 0; state.token = options.token ?? null; },
    },
    async close() {
      await Promise.all([api.close(), peer.close()]);
    },
  };
}
