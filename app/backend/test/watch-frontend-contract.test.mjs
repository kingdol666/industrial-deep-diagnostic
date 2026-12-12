// PR10 frontend contract guard: the watch workbench is wired end to end —
// i18n key parity, API client methods, and the component tree that the line
// workspace mounts. The DOM behaviour itself is covered by the PR12 Playwright
// smoke; this test keeps the wiring from silently drifting.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PROJECT_ROOT } from '../../../config/loader.mjs';

const FRONTEND = join(PROJECT_ROOT, 'app', 'frontend', 'src');
const read = (rel) => readFileSync(join(FRONTEND, rel), 'utf-8');

function flatten(obj, prefix = '', out = []) {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) flatten(value, path, out);
    else out.push(path);
  }
  return out.sort();
}

test('i18n: watch keys exist and zh/en parity holds', async () => {
  const zh = (await import(new URL('file:///' + join(FRONTEND, 'i18n', 'zh.js').replace(/\\/g, '/')).href)).default;
  const en = (await import(new URL('file:///' + join(FRONTEND, 'i18n', 'en.js').replace(/\\/g, '/')).href)).default;
  const zhKeys = flatten(zh.lines.watch);
  const enKeys = flatten(en.lines.watch);
  assert.deepEqual(enKeys, zhKeys, 'zh/en watch key sets are identical');
  for (const key of ['taskBrief', 'insertVar', 'preview', 'incidents.title', 'session.title', 'notify.title', 'health.title']) {
    assert.ok(zhKeys.includes(key), `zh has lines.watch.${key}`);
  }
});

test('api client exposes every watch workbench endpoint', () => {
  const api = read('api/index.js');
  for (const method of [
    'getWatchOverview', 'getWatchPolicy', 'saveWatchPolicy', 'enableWatch', 'disableWatch', 'runWatchNow',
    'getWatchSession', 'getWatchDigest', 'compactWatchSession',
    'listWatchIncidents', 'getIncident', 'closeIncident', 'dispatchIncidentNow',
    'listNotifyChannels', 'createNotifyChannel', 'testNotifyChannel', 'deleteNotifyChannel',
  ]) {
    assert.ok(api.includes(`${method}:`), `api.${method} exists`);
  }
});

test('dedicated watch tab page exists and is mounted in App.vue', () => {
  const app = readFileSync(join(FRONTEND, 'App.vue'), 'utf-8');
  assert.ok(app.includes("key: 'watch'"), 'watch tab entry exists');
  assert.ok(app.includes("currentTab === 'watch'"), 'watch view block exists');
  assert.ok(app.includes("components/watch/WatchPage.vue"), 'WatchPage is lazily imported');
  const page = read('components/watch/WatchPage.vue');
  assert.ok(page.includes('WatchPanel'));
  assert.ok(page.includes('listProductionLines'));
  assert.ok(page.includes('canManage'));
});

test('line workspace mounts the watch panel; the panel composes all four cards', () => {
  const lineView = read('components/lines/ProductionLineView.vue');
  assert.ok(lineView.includes("import WatchPanel from '../watch/WatchPanel.vue'"));
  assert.ok(lineView.includes('<WatchPanel'));

  const panel = read('components/watch/WatchPanel.vue');
  for (const marker of ['task_brief', 'taskBriefHint', 'var-row', 'renderedPreview', 'quiet_hours', 'IncidentBoard', 'WatchSessionThread', 'NotifyChannelCard', 'getWatchOverview', 'runWatchNow']) {
    assert.ok(panel.includes(marker), `WatchPanel wires ${marker}`);
  }

  const board = read('components/watch/IncidentBoard.vue');
  for (const marker of ['match_trace', 'dispatchIncidentNow', 'closeIncident', 'listWatchIncidents', 'lanes']) {
    assert.ok(board.includes(marker), `IncidentBoard wires ${marker}`);
  }

  const thread = read('components/watch/WatchSessionThread.vue');
  for (const marker of ['compaction', 'getWatchDigest', 'getWatchSession', 'compactWatchSession', 'digest_snapshot', 'refs']) {
    assert.ok(thread.includes(marker), `WatchSessionThread wires ${marker}`);
  }

  const notify = read('components/watch/NotifyChannelCard.vue');
  for (const marker of ['createNotifyChannel', 'testNotifyChannel', 'incident_update', 'dispatch_update']) {
    assert.ok(notify.includes(marker), `NotifyChannelCard wires ${marker}`);
  }
});
