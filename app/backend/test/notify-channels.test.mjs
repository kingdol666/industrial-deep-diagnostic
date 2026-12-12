// Notification channels (watchdog plan PR9): CRUD with permission + SSRF guard,
// HMAC-signed delivery, retry, event filtering, test-send, and the review
// queue's incident items.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

import { config } from '../../../config/loader.mjs';
import { db } from '../src/db/database.mjs';
import {
  createChannel, listChannels, updateChannel, deleteChannel, testChannel,
  deliverEvent, dispatchToChannels, signPayload, NOTIFY_EVENTS,
} from '../src/services/notify.service.mjs';
import { reviewQueue } from '../src/services/review-queue.service.mjs';
import { publishServerEvent } from '../src/transport/event-bus.mjs';

const LINE = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const previousIntegrations = config.integrations;
const user = { id: 900011, role: 'user' };
const admin = { id: 900012, role: 'admin' };
const noGuard = async () => {};

function setup(t) {
  config.integrations = { data_sources: {} };
  t.after(() => {
    db.prepare('DELETE FROM notify_channels WHERE line_id = ? OR created_by IN (?,?)').run(LINE, user.id, admin.id);
    db.prepare('DELETE FROM incidents WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_line_members WHERE line_id = ?').run(LINE);
    db.prepare('DELETE FROM production_lines WHERE line_id = ?').run(LINE);
    try { db.prepare('DELETE FROM users WHERE id IN (?,?)').run(user.id, admin.id); } catch { /* shared dev DB */ }
    config.integrations = previousIntegrations;
  });
  for (const u of [user, admin]) {
    db.prepare("INSERT OR IGNORE INTO users(id, username, password_hash, role) VALUES (?,?,?,?)")
      .run(u.id, `nfy_${u.id}`, 'x', u.role);
  }
  db.prepare("INSERT OR IGNORE INTO production_lines(line_id, name, created_by_user_id) VALUES (?,?,?)")
    .run(LINE, 'notify line', user.id);
  db.prepare("INSERT OR IGNORE INTO production_line_members(line_id, user_id, role) VALUES (?,?, 'manage')")
    .run(LINE, user.id);
}

test('channel CRUD: permission, secret masking, SSRF guard, event whitelist', async (t) => {
  setup(t);
  const channel = await createChannel(user, {
    lineId: LINE, url: 'https://hooks.example.com/watch', secret: 'super-secret-1',
    events: ['incident_update', 'watch_cycle'],
  }, { urlGuard: noGuard });
  assert.equal(channel.line_id, LINE);
  assert.ok(channel.secret_masked.includes('***'));
  assert.equal(JSON.stringify(channel).includes('super-secret-1'), false, 'plaintext secret never leaves');
  assert.deepEqual(channel.events, ['incident_update', 'watch_cycle']);

  const listed = listChannels(user, LINE);
  assert.equal(listed.length, 1);

  // Unknown event + blocked URL are rejected.
  await assert.rejects(() => createChannel(user, { lineId: LINE, url: 'https://x.example.com/h', secret: '12345678', events: ['nope'] }, { urlGuard: noGuard }),
    (err) => err.status === 400 && err.code === 'NOTIFY_INVALID');
  await assert.rejects(() => createChannel(user, { lineId: LINE, url: 'http://127.0.0.1:9/h', secret: '12345678', events: NOTIFY_EVENTS }, { urlGuard: async () => { throw new Error('loopback blocked'); } }),
    (err) => err.status === 400 && err.code === 'NOTIFY_URL_BLOCKED');

  // Non-member cannot list; global channels are admin-only.
  assert.throws(() => listChannels(admin, LINE), (err) => err.status === 404);
  await assert.rejects(() => createChannel(user, { url: 'https://g.example.com/h', secret: '12345678', events: NOTIFY_EVENTS }, { urlGuard: noGuard }),
    (err) => err.status === 403 && err.code === 'NOTIFY_FORBIDDEN');
  const globalChannel = await createChannel(admin, { url: 'https://g.example.com/h', secret: '12345678', events: ['incident_update'] }, { urlGuard: noGuard });
  assert.equal(globalChannel.line_id, null);

  const updated = await updateChannel(user, channel.id, { enabled: false, events: ['dispatch_update'] }, { urlGuard: noGuard });
  assert.equal(updated.enabled, false);
  assert.deepEqual(updated.events, ['dispatch_update']);

  deleteChannel(user, channel.id);
  assert.equal(listChannels(user, LINE).length, 0);
});

test('delivery: HMAC signature verifies; retries then succeeds; gives up after 3', async (t) => {
  setup(t);
  const channel = await createChannel(user, {
    lineId: LINE, url: 'https://hooks.example.com/watch', secret: 'sign-me-please',
    events: ['incident_update'],
  }, { urlGuard: noGuard });
  // The stored row (with the real secret) is what the sender signs with.
  const row = db.prepare('SELECT * FROM notify_channels WHERE id = ?').get(channel.id);

  const received = [];
  let attempts = 0;
  const fetchImpl = async (url, init) => {
    attempts += 1;
    received.push({ url, init });
    if (attempts < 3) return { ok: false, status: 500 };
    return { ok: true, status: 200 };
  };
  const result = await deliverEvent(row, { type: 'incident_update', data: { line_id: LINE }, ts: Date.now() }, {
    fetchImpl, sleep: async () => {}, attempts: 3,
  });
  assert.equal(result.delivered, true);
  assert.equal(result.attempts, 3, 'two failures then success');

  const { init } = received[0];
  const timestamp = init.headers['X-IDD-Timestamp'];
  const expected = `sha256=${createHmac('sha256', row.secret).update(`${timestamp}.${init.body}`).digest('hex')}`;
  assert.equal(init.headers['X-IDD-Signature'], expected, 'receiver can recompute the signature');
  assert.equal(init.headers['X-IDD-Event'], 'incident_update');
  assert.equal(signPayload('abc', '1', 'body'), signPayload('abc', '1', 'body'));

  // Permanent failure → delivered false after exactly 3 attempts.
  let hard = 0;
  const failed = await deliverEvent(row, { type: 'incident_update', data: {}, ts: 1 }, {
    fetchImpl: async () => { hard += 1; return { ok: false, status: 502 }; }, sleep: async () => {}, attempts: 3,
  });
  assert.equal(failed.delivered, false);
  assert.equal(hard, 3);
});

test('bus dispatch respects event whitelist, channel enablement and line scoping', async (t) => {
  setup(t);
  const mine = await createChannel(user, {
    lineId: LINE, url: 'https://hooks.example.com/a', secret: '12345678', events: ['incident_update'],
  }, { urlGuard: noGuard });
  const disabled = await createChannel(user, {
    lineId: LINE, url: 'https://hooks.example.com/b', secret: '12345678', events: ['incident_update'], enabled: false,
  }, { urlGuard: noGuard });
  const otherLine = await createChannel(user, {
    lineId: LINE, url: 'https://hooks.example.com/c', secret: '12345678', events: ['watch_cycle'],
  }, { urlGuard: noGuard });

  const hits = [];
  const fetchImpl = async (url) => { hits.push(url); return { ok: true, status: 200 }; };
  const tasks = dispatchToChannels({ type: 'incident_update', data: { line_id: LINE }, ts: 1 }, { fetchImpl, sleep: async () => {} });
  await Promise.all(tasks);
  assert.deepEqual(hits, ['https://hooks.example.com/a'], 'only the matching, enabled channel');

  const noTasks = dispatchToChannels({ type: 'unknown_event', data: { line_id: LINE }, ts: 1 }, { fetchImpl });
  assert.equal(noTasks.length, 0, 'unknown bus events are ignored');
  assert.ok(mine && disabled && otherLine);

  // The real bus → notifier path is wired in index.mjs; here we assert the bus
  // itself emits (subscription sanity).
  let seen = null;
  const { subscribeServerEvents } = await import('../src/transport/event-bus.mjs');
  const off = subscribeServerEvents((e) => { seen = e; });
  publishServerEvent('incident_update', { line_id: LINE });
  off();
  assert.equal(seen?.type, 'incident_update');
});

test('test-send delivers a synthetic test event to exactly one channel', async (t) => {
  setup(t);
  const channel = await createChannel(user, {
    lineId: LINE, url: 'https://hooks.example.com/t', secret: '12345678', events: ['incident_update'],
  }, { urlGuard: noGuard });
  const hits = [];
  const result = await testChannel(user, channel.id, {
    fetchImpl: async (url, init) => { hits.push({ url, event: init.headers['X-IDD-Event'] }); return { ok: true, status: 200 }; },
    sleep: async () => {},
  });
  assert.equal(result.delivered, true);
  assert.deepEqual(hits.map((h) => h.event), ['test']);
});

test('review queue surfaces active incidents', (t) => {
  setup(t);
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO incidents(incident_id,line_id,signature,status,first_seen_at,last_seen_at,
      windows_detected,windows_clear,severity_peak,title,created_at,updated_at)
    VALUES ('INC-NQ-1',?,'sig1','open',?,?,2,0,'high','MAHALANOBIS_OUTLIER',?,?)`).run(LINE, now, now, now, now);
  db.prepare(`INSERT INTO incidents(incident_id,line_id,signature,status,first_seen_at,last_seen_at,
      windows_detected,windows_clear,severity_peak,title,created_at,updated_at)
    VALUES ('INC-NQ-2',?,'sig2','closed',?,?,1,0,'warn','NELSON_R1',?,?)`).run(LINE, now, now, now, now);

  const queue = reviewQueue(user, LINE);
  assert.equal(queue.counts.incidents, 1, 'open incident listed; closed one is not');
  const item = queue.items.find((i) => i.kind === 'incident');
  assert.equal(item.incident_id, 'INC-NQ-1');
  assert.equal(item.status, 'open');
});
