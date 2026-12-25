// Regression: a chat continuation started inside the post-completion closeRun
// window must not lose its live events.
//
// Observed live (run 74a8bfa6): the run completed at T, chat started T+25s,
// the 60s closeRun timer fired mid-turn at T+60s and deleted the in-memory run
// entry. The assistant reply was still written to diagnosis_logs, but emit()
// became a no-op so no message/stats events reached subscribers or the event
// stream. The close timer must be cancelled when a chat/continue turn starts
// and re-armed when it finishes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workDir = mkdtempSync(join(tmpdir(), 'idd-chat-close-'));
process.env.DATABASE_PATH = join(workDir, 'chat-close.db');
// Far shorter than the mock chat's 20ms reply delay: without cancellation the
// pending closeRun fires mid-turn and drops the reply events.
process.env.ENGINE_CLOSE_RUN_DELAY = '0.001';

const svc = await import('../src/services/diagnosis.service.mjs');
const { default: engine } = await import('../src/engine/diagnosis-engine.mjs');
const { db } = await import('../src/db/database.mjs');

process.on('exit', () => {
  try { rmSync(workDir, { recursive: true, force: true }); } catch { /* windows lock */ }
});

test('chat started right after completion keeps its stream alive past the close timer', async () => {
  const created = svc.createDiagnosisRun({
    harness: 'mock',
    dataPath: 'data/smoke.csv',
    sceneName: 'chat_close_window',
    userQuestion: 'close-window regression',
    reportLanguage: 'zh',
  });
  const runId = created.runId;

  const settled = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('mock run did not settle')), 15000);
    const onChange = (payload) => {
      if (payload?.runId !== runId) return;
      const ev = payload.event || {};
      const done = ev.type === 'complete'
        || (ev.type === 'status' && ev.data?.status === 'completed');
      if (!done) return;
      clearTimeout(timer);
      engine.off('event', onChange);
      resolve();
    };
    engine.on('event', onChange);
  });

  const res = svc.triggerDiagnosis(runId);
  assert.equal(res.status, 'running');
  await settled;
  // Resolve on the completion tick — before the close timer's macrotask fires.
  const chat = await svc.sendChatMessage(runId, '继续会话回归消息');
  assert.equal(chat.mode, 'session');

  await new Promise((r) => setTimeout(r, 250));
  const types = db.prepare('SELECT event_type FROM diagnosis_event_stream WHERE run_id = ?')
    .all(runId).map((r) => r.event_type);
  assert.ok(types.includes('message'), `assistant message event persisted (types: ${types.join(',')})`);
  assert.ok(types.includes('stats'), 'session_chat stats event persisted');
  const reply = db.prepare("SELECT payload_json FROM diagnosis_event_stream WHERE run_id = ? AND event_type = 'message'")
    .all(runId).map((r) => r.payload_json).join('\n');
  assert.match(reply, /已收到消息/);
});
