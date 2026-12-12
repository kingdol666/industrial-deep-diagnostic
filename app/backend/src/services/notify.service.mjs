// Notification channels (watchdog plan PR9): outbound webhooks for watchdog
// events, HMAC-signed and retried.
//
//   incident_update | dispatch_update | watch_cycle | watch_health
//
// Signing: `X-IDD-Timestamp: <ms>` + `X-IDD-Signature: sha256=<hex>` where the
// HMAC body is `${timestamp}.${payload}` (receiver recomputes and compares).
// Delivery is fire-and-forget on the process event bus; failures are retried
// (3 attempts, exponential) and only logged — a dead webhook never blocks a
// watch cycle. URLs are SSRF-checked on save (injectable guard for tests).
import { createHmac, randomUUID } from 'node:crypto';
import { db } from '../db/database.mjs';
import { config } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import { requireLineAction } from './production-line.service.mjs';
import { assertPublicHttpUrl } from './dataset-spec.service.mjs';
import { subscribeServerEvents } from '../transport/event-bus.mjs';

const fail = (status, code, message) => { throw Object.assign(new Error(message), { status, code }); };
const nowIso = () => new Date().toISOString();
export const NOTIFY_EVENTS = Object.freeze(['incident_update', 'dispatch_update', 'watch_cycle', 'watch_health']);
const MAX_IN_FLIGHT = 64;

let stmts = null;
function S() {
  if (stmts) return stmts;
  stmts = {
    get: db.prepare('SELECT * FROM notify_channels WHERE id = ?'),
    byLine: db.prepare('SELECT * FROM notify_channels WHERE line_id = ? ORDER BY created_at ASC'),
    all: db.prepare('SELECT * FROM notify_channels ORDER BY created_at ASC'),
    insert: db.prepare(`INSERT INTO notify_channels
      (id, line_id, kind, url, secret, events_json, enabled, created_by, created_at, updated_at)
      VALUES (@id, @line_id, @kind, @url, @secret, @events_json, @enabled, @created_by, @now, @now)`),
    update: db.prepare(`UPDATE notify_channels SET url=?, secret=?, events_json=?, enabled=?, updated_at=? WHERE id=?`),
    remove: db.prepare('DELETE FROM notify_channels WHERE id = ?'),
  };
  return stmts;
}

function view(row) {
  if (!row) return null;
  return {
    id: row.id,
    line_id: row.line_id ?? null,
    kind: row.kind,
    url: row.url,
    secret_masked: row.secret ? `${String(row.secret).slice(0, 3)}***${String(row.secret).slice(-2)}` : null,
    events: row.events_json ? JSON.parse(row.events_json) : [],
    enabled: row.enabled === 1,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function normalizeEvents(events) {
  if (!Array.isArray(events) || events.length === 0) fail(400, 'NOTIFY_INVALID', 'events 须为非空数组');
  const unknown = events.filter((e) => !NOTIFY_EVENTS.includes(e));
  if (unknown.length) fail(400, 'NOTIFY_INVALID', `未知事件: ${unknown.join(', ')}`);
  return [...new Set(events)];
}

async function validateWebhook(url, guard) {
  let parsed;
  try { parsed = new URL(String(url || '')); } catch { fail(400, 'NOTIFY_INVALID', 'url 无效'); }
  if (!['http:', 'https:'].includes(parsed.protocol)) fail(400, 'NOTIFY_INVALID', 'url 仅支持 http/https');
  try {
    await (guard || assertPublicHttpUrl)(parsed);
  } catch (err) {
    fail(400, 'NOTIFY_URL_BLOCKED', `webhook 地址不可用: ${err.message}`);
  }
  return parsed.toString();
}

/** Create a channel for a line (or global when lineId is null — admin only). */
export async function createChannel(actor, { lineId = null, url, secret, events, enabled = true }, { urlGuard } = {}) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  if (lineId) requireLineAction(actor, lineId, 'manage');
  else if (actor.role !== 'admin') fail(403, 'NOTIFY_FORBIDDEN', '全局通知通道仅管理员可建');
  const safeUrl = await validateWebhook(url, urlGuard);
  const payload = {
    id: randomUUID(),
    line_id: lineId || null,
    kind: 'webhook',
    url: safeUrl,
    secret: String(secret || '').length >= 8 ? String(secret) : fail(400, 'NOTIFY_INVALID', 'secret 至少 8 字符'),
    events_json: JSON.stringify(normalizeEvents(events)),
    enabled: enabled ? 1 : 0,
    created_by: actor.id,
    now: nowIso(),
  };
  S().insert.run(payload);
  return view(S().get.get(payload.id));
}

export function listChannels(actor, lineId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  if (lineId) requireLineAction(actor, lineId, 'read');
  else if (actor.role !== 'admin') fail(403, 'NOTIFY_FORBIDDEN', '全局通道仅管理员可见');
  const rows = lineId ? S().byLine.all(lineId) : S().all.all();
  return rows.map(view);
}

export async function updateChannel(actor, channelId, patch = {}, { urlGuard } = {}) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  const row = S().get.get(String(channelId || ''));
  if (!row) fail(404, 'NOTIFY_CHANNEL_NOT_FOUND', '通知通道不存在');
  if (row.line_id) requireLineAction(actor, row.line_id, 'manage');
  else if (actor.role !== 'admin') fail(403, 'NOTIFY_FORBIDDEN', '全局通道仅管理员可改');
  const url = patch.url !== undefined ? await validateWebhook(patch.url, urlGuard) : row.url;
  const secret = patch.secret !== undefined
    ? (String(patch.secret || '').length >= 8 ? String(patch.secret) : fail(400, 'NOTIFY_INVALID', 'secret 至少 8 字符'))
    : row.secret;
  const events = patch.events !== undefined ? JSON.stringify(normalizeEvents(patch.events)) : row.events_json;
  const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : row.enabled;
  S().update.run(url, secret, events, enabled, nowIso(), row.id);
  return view(S().get.get(row.id));
}

export function deleteChannel(actor, channelId) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  const row = S().get.get(String(channelId || ''));
  if (!row) fail(404, 'NOTIFY_CHANNEL_NOT_FOUND', '通知通道不存在');
  if (row.line_id) requireLineAction(actor, row.line_id, 'manage');
  else if (actor.role !== 'admin') fail(403, 'NOTIFY_FORBIDDEN', '全局通道仅管理员可删');
  S().remove.run(row.id);
  return { id: row.id, deleted: true };
}

/** HMAC over `${timestamp}.${body}` — the receiver recomputes this value. */
export function signPayload(secret, timestamp, body) {
  return `sha256=${createHmac('sha256', String(secret)).update(`${timestamp}.${body}`).digest('hex')}`;
}

/**
 * Deliver one event to one channel with up to 3 attempts (exponential).
 * Injection seams: fetchImpl / sleep / timeout are test-only.
 */
export async function deliverEvent(channel, event, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), attempts = 3 } = {}) {
  const timestamp = String(Date.now());
  const payload = JSON.stringify({ event, channel_id: channel.id });
  const signature = signPayload(channel.secret, timestamp, payload);
  const headers = {
    'Content-Type': 'application/json',
    'X-IDD-Timestamp': timestamp,
    'X-IDD-Signature': signature,
    'X-IDD-Event': event.type,
  };
  let lastError = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const res = await fetchImpl(channel.url, {
        method: 'POST', headers, body: payload, signal: AbortSignal.timeout(5000),
      });
      if (res.ok) return { delivered: true, attempts: attempt, status: res.status };
      lastError = new Error(`HTTP ${res.status}`);
    } catch (err) {
      lastError = err;
    }
    if (attempt < attempts) await sleep(1000 * 2 ** (attempt - 1));
  }
  logger.warn(`Notify delivery failed after ${attempts} attempts: ${channel.id} ${event.type} — ${lastError?.message}`, { context: 'Notify' });
  return { delivered: false, attempts, error: lastError?.message ?? 'unknown' };
}

/** Test-send endpoint helper: delivers a synthetic `test` event to one channel. */
export async function testChannel(actor, channelId, deps = {}) {
  if (!actor?.id) fail(401, 'AUTH_REQUIRED', '请先登录');
  const row = S().get.get(String(channelId || ''));
  if (!row) fail(404, 'NOTIFY_CHANNEL_NOT_FOUND', '通知通道不存在');
  if (row.line_id) requireLineAction(actor, row.line_id, 'manage');
  else if (actor.role !== 'admin') fail(403, 'NOTIFY_FORBIDDEN', '全局通道仅管理员可用');
  const event = { type: 'test', data: { line_id: row.line_id, at: nowIso() }, ts: Date.now() };
  return deliverEvent(row, event, deps);
}

// ── Live notifier: the process event bus → matching channels ────────────────

let unsubscribe = null;
let inFlight = 0;

function matches(channel, event) {
  if (channel.enabled !== 1) return false;
  let events = [];
  try { events = JSON.parse(channel.events_json || '[]'); } catch { events = []; }
  if (!events.includes(event.type)) return false;
  const eventLine = event.data?.line_id ?? null;
  return channel.line_id === null || channel.line_id === eventLine;
}

export function dispatchToChannels(event, { fetchImpl = fetch, sleep } = {}) {
  if (!NOTIFY_EVENTS.includes(event?.type)) return [];
  const channels = S().all.all().filter((channel) => matches(channel, event));
  const results = [];
  for (const channel of channels) {
    if (inFlight >= MAX_IN_FLIGHT) {
      logger.warn(`Notify queue saturated (${MAX_IN_FLIGHT}); dropped ${event.type} for ${channel.id}`, { context: 'Notify' });
      continue;
    }
    inFlight += 1;
    const run = deliverEvent(channel, event, { fetchImpl, ...(sleep ? { sleep } : {}) })
      .catch((err) => logger.warn(`Notify delivery crashed: ${err.message}`, { context: 'Notify' }))
      .finally(() => { inFlight -= 1; });
    results.push(run);
  }
  return results;
}

/** Subscribe to the process bus (idempotent). Called on server boot. */
export function startNotifier() {
  if (unsubscribe) return;
  const configured = Number(config.notifications?.enabled);
  if (configured === 0) {
    logger.info('Notifier disabled (notifications.enabled=0)', { context: 'Notify' });
    return;
  }
  unsubscribe = subscribeServerEvents((event) => {
    // Fire-and-forget: the bus never waits for webhook I/O.
    dispatchToChannels(event);
  });
  logger.info('Notifier started (event bus → notify_channels)', { context: 'Notify' });
}

export function stopNotifier() {
  if (unsubscribe) unsubscribe();
  unsubscribe = null;
}
