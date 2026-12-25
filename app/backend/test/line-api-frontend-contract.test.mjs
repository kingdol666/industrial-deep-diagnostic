// Line-API frontend contract guard: the "API 工具" tab is wired end to end —
// i18n key parity (zh/en), API client methods, the tab entry in App.vue, the
// component tree, and two safety properties that are easy to regress silently:
// the editor handles credentials as env:VAR references only, and the cache
// cleanup's destructive step is gated behind a preview. DOM behaviour is left
// to the browser smoke.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { PROJECT_ROOT } from '../../../config/loader.mjs';

const FRONTEND = join(PROJECT_ROOT, 'app', 'frontend', 'src');
const read = (rel) => readFileSync(join(FRONTEND, rel), 'utf-8');
const loadLocale = async (file) => (await import(new URL(`file:///${join(FRONTEND, 'i18n', file).replace(/\\/g, '/')}`).href)).default;

function flatten(obj, prefix = '', out = []) {
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) flatten(value, path, out);
    else out.push(path);
  }
  return out.sort();
}

test('i18n: the lineapi tab and section exist with zh/en parity and compilable messages', async () => {
  const zh = await loadLocale('zh.js');
  const en = await loadLocale('en.js');
  for (const section of ['lineapi']) {
    const zhKeys = flatten(zh.lines[section]);
    const enKeys = flatten(en.lines[section]);
    assert.deepEqual(enKeys, zhKeys, `zh/en lines.${section} key sets are identical`);
    for (const key of ['kicker', 'title', 'hint', 'newTool', 'test', 'pull', 'cache.title', 'cache.sweep', 'cache.preview',
      'lineDefaultHint', 'lineDefaultBadge',
      'result.retryable', 'editor.toolId', 'editor.tokenRefHint', 'editor.authTypes.api_key', 'editor.delimiters.\\t']) {
      assert.ok(zhKeys.includes(key), `zh has lines.${section}.${key}`);
    }
  }
  assert.deepEqual(flatten(en.tabs.lineapi), flatten(zh.tabs.lineapi), 'zh/en tabs.lineapi key sets are identical');

  // vue-i18n compiles `{x}` as a named placeholder and treats `@` / `|` /
  // literal `{{` specially: only the placeholders the components pass are allowed.
  const allowed = new Set(['{hours}', '{n}', '{name}', '{files}', '{bytes}', '{raw}']);
  const offenders = [];
  const walk = (obj, path) => {
    for (const [key, value] of Object.entries(obj)) {
      if (typeof value === 'string') {
        const where = `lines.lineapi.${path}${path ? '.' : ''}${key}`;
        const tokens = value.match(/\{[^}]*\}/g) || [];
        for (const token of tokens) if (!allowed.has(token)) offenders.push(`${where}: ${token}`);
        if (/[@|]/.test(value)) offenders.push(`${where}: @ or | in message`);
      } else if (value && typeof value === 'object') walk(value, `${path}${path ? '.' : ''}${key}`);
    }
  };
  walk(zh.lines.lineapi, '');
  walk(en.lines.lineapi, '');
  assert.deepEqual(offenders, []);
});

test('api client exposes every line-API endpoint', () => {
  const api = read('api/index.js');
  for (const method of [
    'listLineApiTools', 'getLineApiTool', 'createLineApiTool', 'updateLineApiTool', 'deleteLineApiTool',
    'testLineApiTool', 'pullLineApiTool', 'listLineApiCalls', 'getLineApiCache', 'sweepLineApiCache',
  ]) {
    assert.ok(api.includes(`${method}:`), `api.${method} exists`);
  }
  // Typed service errors reach the UI: hint and retryable ride on ApiError.
  assert.ok(api.includes('hint: data.hint, retryable: data.retryable'), 'ApiError carries hint + retryable');
});

test('the dedicated tab exists, is mounted in App.vue and composes the panel', () => {
  const app = read('App.vue');
  assert.ok(app.includes("key: 'lineapi'"), 'lineapi tab entry exists');
  assert.ok(app.includes("currentTab === 'lineapi'"), 'lineapi view block exists');
  assert.ok(app.includes("components/lineapi/LineApiToolsPage.vue"), 'LineApiToolsPage is lazily imported');

  const page = read('components/lineapi/LineApiToolsPage.vue');
  assert.ok(page.includes('LineApiToolsPanel'));
  assert.ok(page.includes('listProductionLines'));
  assert.ok(page.includes('member-role'), 'the panel learns the member role from the line list');

  const panel = read('components/lineapi/LineApiToolsPanel.vue');
  for (const marker of ['LineApiToolEditor', 'LineApiTryCard', 'LineApiCacheCard', 'listLineApiTools',
    'updateLineApiTool', 'deleteLineApiTool', 'canManage', 'canRun', 'lineapi-new']) {
    assert.ok(panel.includes(marker), `LineApiToolsPanel wires ${marker}`);
  }
  // Only console-managed tools are editable/deletable; file-managed ones are read-only here.
  assert.ok(panel.includes("canManage && tool.managed === 'ui'"), 'file-managed tools stay read-only');
});

test('the editor handles credentials as env:VAR references only — there is no field for a secret value', () => {
  const editor = read('components/lineapi/LineApiToolEditor.vue');
  assert.equal(editor.includes('type="password"'), false, 'no password input: a secret value is never typed');
  for (const ref of ['token_ref', 'username_ref', 'password_ref']) {
    assert.ok(editor.includes(ref), `the editor edits the reference ${ref}`);
  }
  assert.ok(editor.includes('placeholder="env:LINE_API_TOKEN"'), 'the reference format is shown');
  // Every auth variant is built from references; a value has no path into the spec.
  assert.match(editor, /bearer: \{ type: 'bearer', token_ref: tokenRef \}/);
  assert.match(editor, /basic: \{ type: 'basic', username_ref: clean\(request\.username_ref\), password_ref: clean\(request\.password_ref\) \}/);
  // A literal double brace is not valid inside an i18n message: time templates live in the script.
  assert.ok(editor.includes('const timeTemplates ='));
  for (const marker of ['getLineApiTool', 'createLineApiTool', 'updateLineApiTool', 'toSpec', 'fromSpec', 'lineapi-editor-save']) {
    assert.ok(editor.includes(marker), `LineApiToolEditor wires ${marker}`);
  }
});

test('test call / pull card shows the engine envelope or the typed failure; the pull feeds the cache card', () => {
  const tryCard = read('components/lineapi/LineApiTryCard.vue');
  for (const marker of ['testLineApiTool', 'pullLineApiTool', 'LineApiCallResult', "emit('pulled'", 'retryable', 'hint', 'lineapi-test', 'lineapi-pull']) {
    assert.ok(tryCard.includes(marker), `LineApiTryCard wires ${marker}`);
  }
  const result = read('components/lineapi/LineApiCallResult.vue');
  for (const marker of ['result.hint', 'result.retryable', 'result.code', 'result.data_path', 'result.empty', 'result.warnings']) {
    assert.ok(result.includes(marker), `LineApiCallResult renders ${marker}`);
  }
});

test('cache cleanup is preview-then-confirm and never offered without manage rights', () => {
  const card = read('components/lineapi/LineApiCacheCard.vue');
  assert.ok(card.includes('getLineApiCache') && card.includes('sweepLineApiCache'));
  assert.ok(card.includes('v-if="canManage" class="cache-actions"'), 'actions are hidden for read/run members');
  assert.ok(card.includes(':disabled="busy || !planned"'), 'the destructive button unlocks only for a preview plan');
  assert.match(card, /plan\.value\?\.dry_run === true && plan\.value\.removed_files > 0/);
  assert.ok(card.includes('window.confirm('), 'a confirmation precedes the real sweep');
  assert.ok(card.includes('dry_run: dryRun'), 'the preview is a real dry run on the server');
});

test('the workbench can start a run on an online source and shows the typed pull failure', async () => {
  const zh = await loadLocale('zh.js');
  const en = await loadLocale('en.js');
  assert.deepEqual(flatten(en.workbench.onlineSource), flatten(zh.workbench.onlineSource), 'zh/en workbench.onlineSource key sets are identical');
  assert.deepEqual(flatten(en.lines.watch.health), flatten(zh.lines.watch.health), 'zh/en watch health keys stay in parity');

  const api = read('api/index.js');
  assert.ok(api.includes('listDataSources:'), 'api.listDataSources exists');
  const view = read('components/diagnosis/DiagnosisView.vue');
  for (const marker of ['useOnlineSource', 'onlineSourceIds', 'selectedOnlineSources', 'listDataSources',
    'payload.sourceId', 'payload.sourceIds', 'payload.sourceRange', 'preprocessingMode', 'auto',
    'data-testid="wb-online-source-toggle"', 'data-testid="wb-online-source"', 'hasInput',
    'lineDefaultSources', 'isLineDefaultSource', 'applyDefaultOnlineSelection', 'onlineSelectionTouched',
    'onOnlineToggle', 'onOnlineToolChange', 'restoreLineDefaults', 'auto_default',
    'data-testid="wb-line-default-hint"', 'data-testid="wb-online-defaults"', 'data-testid="wb-line-bound-badge"',
    'data-testid="wb-online-source-empty-hint"', 'data-testid="wb-local-overrides-hint"']) {
    assert.ok(view.includes(marker), `DiagnosisView wires ${marker}`);
  }
  // The workbench is no longer gated on a selected data target, and a run always
  // needs one input or the other.
  assert.ok(view.includes('<div class="ctrl-bar" v-if="!started">'), 'the workbench renders without a data target');
  assert.match(view, /const hasInput = computed\(\(\) => Boolean\(props\.analysisTarget\) \|\| \(useOnlineSource\.value && selectedOnlineSources\.value\.length > 0\)\)/);
  // Line-bound default APIs are pre-selected automatically; a manual toggle keeps
  // the per-task subset, and another line resets to its own defaults.
  assert.ok(view.includes("source.auto_default === true") && view.includes("source.default_line_id === lineId.value"), 'line defaults come from auto_default line-bound API tools');
  assert.ok(view.includes("useOnlineSource.value = !props.analysisTarget"), 'local data targets are not silently overridden');
  assert.ok(view.includes("onlineSelectionTouched.value = false"), 'switching lines re-applies that line defaults');
  // A refused pull shows the engine message and hint instead of a generic error.
  assert.ok(view.includes("err.code.startsWith('LINEAPI_')"), 'typed pull failures keep their message + hint');

  const panel = read('components/lineapi/LineApiToolsPanel.vue');
  assert.ok(panel.includes('lineDefaultHint') && panel.includes('tool.auto_default') && panel.includes('lineDefaultBadge'), 'API tools panel explains line-default injection');

  const watch = read('components/watch/WatchPanel.vue');
  assert.ok(watch.includes('health.dataStale') && watch.includes('reasonLabel('), 'watch health surfaces stale data and translated skip reasons');
});

test('all zh/en locale trees stay aligned; fixed UI text uses i18n (no hardcoded CJK in en values)', async () => {
  const zh = await loadLocale('zh.js');
  const en = await loadLocale('en.js');
  assert.deepEqual(flatten(en), flatten(zh), 'every zh key exists in en and vice versa');

  // The only allowed CJK in the English locale is the language-switch label and
  // the Chinese report-language option.
  const allowed = new Set(['diagnosis.chinese', 'lang.switch', 'lang.switchTo']);
  const offenders = [];
  const walk = (obj, prefix = '') => {
    for (const [key, value] of Object.entries(obj)) {
      const path = prefix ? `${prefix}.${key}` : key;
      if (typeof value === 'string') {
        if (/[\u4e00-\u9fff]/.test(value) && !allowed.has(path)) offenders.push(`${path} = ${value}`);
      } else if (value && typeof value === 'object') walk(value, path);
    }
  };
  walk(en);
  assert.deepEqual(offenders, [], 'no Chinese copy leaks into the English locale');

  // Components that previously carried fixed copy now read from i18n keys.
  assert.ok(read('App.vue').includes("$t('app.fatalMessage')") && read('App.vue').includes("$t('sidebar.primaryNav')"));
  const graph = read('components/ontology/OntologyGraph.vue');
  for (const key of ['ontology.graph.edgeFallback', 'ontology.graph.inferredHint', 'ontology.graph.tooltipRole', 'ontology.graph.tooltipClickEdit']) {
    assert.ok(graph.includes(key), `OntologyGraph tooltip uses ${key}`);
  }
  assert.ok(read('components/watch/WatchPanel.vue').includes("t('lines.watch.sampleDigest')"));
  assert.ok(read('components/watch/IncidentBoard.vue').includes("$t('lines.watch.incidents.run')"));
  assert.ok(read('components/watch/WatchSessionThread.vue').includes("$t('lines.watch.session.digestSnapshot')"));
  assert.ok(read('components/lineapi/LineApiToolsPage.vue').includes("t('lines.lineapi.errors.load')"));
  assert.ok(read('components/history/HistoryList.vue').includes("t('history.enhanceFailed')"));
  const mainJs = read('main.js');
  assert.ok(mainJs.includes('navigator.language') && mainJs.includes('界面渲染出错') && mainJs.includes('Something went wrong while rendering the UI.'));
});
