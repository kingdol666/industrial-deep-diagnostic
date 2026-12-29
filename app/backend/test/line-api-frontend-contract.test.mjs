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
      'result.retryable', 'editor.toolId', 'editor.tokenRefHint', 'editor.authTypes.api_key', 'editor.delimiters.\\t',
      'bench.title', 'bench.send', 'bench.tab.request', 'bench.tab.response', 'bench.tab.diagnose', 'bench.source.supplied',
      'bench.check.auth', 'bench.check.policy', 'bench.biz.save', 'bench.biz.diagnose', 'bench.errors.send']) {
      assert.ok(zhKeys.includes(key), `zh has lines.${section}.${key}`);
    }
  }
  assert.deepEqual(flatten(en.tabs.lineapi), flatten(zh.tabs.lineapi), 'zh/en tabs.lineapi key sets are identical');

  // vue-i18n compiles `{x}` as a named placeholder and treats `@` / `|` /
  // literal `{{` specially: only the placeholders the components pass are allowed.
  const allowed = new Set(['{hours}', '{n}', '{name}', '{files}', '{bytes}', '{raw}',
    '{tz}', '{ref}', '{host}', '{addresses}', '{rows}', '{cols}', '{reason}',
    // the calling standard: the editor's problem summary and the bench's class counts / fixed value
    '{first}', '{agent}', '{fixed}', '{auto}', '{value}', '{required}']);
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
    'preflightLineApiDraft', 'testLineApiDraft', 'preflightLineApiTool',
  ]) {
    assert.ok(api.includes(`${method}:`), `api.${method} exists`);
  }
  // The bench's two surfaces: the unsaved draft (`/api-tools/preflight`, `/api-tools/test`)
  // and the saved tool (`/api-tools/:toolId/preflight`).
  assert.ok(api.includes('api-tools/preflight`'), 'draft pre-flight path');
  assert.ok(api.includes('api-tools/test`'), 'draft test path');
  assert.ok(api.includes('api-tools/${encodeURIComponent(toolId)}/preflight`'), 'saved-tool pre-flight path');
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

test('the connection test bench makes the real test call and the formal pull, and shows the engine envelope or the typed failure; the pull feeds the cache card', () => {
  const bench = read('components/lineapi/LineApiBench.vue');
  for (const marker of [
    'preflightLineApiDraft', 'preflightLineApiTool', 'testLineApiDraft', 'testLineApiTool', 'pullLineApiTool', 'LineApiCallResult',
    "emit('pulled'", "emit('save'", "emit('use-in-diagnosis'", 'result.retryable', 'result.hint', 'result.code', 'result.empty', 'result.warnings',
    'lineapi-test', 'lineapi-pull', 'lineapi-bench-request', 'lineapi-bench-response', 'lineapi-bench-diagnose', 'lineapi-bench-preview', 'lineapi-bench-curl',
    'lineapi-bench-sources', 'lineapi-bench-raw', 'lineapi-bench-checks', 'lineapi-bench-issue-', 'lineapi-bench-use-diagnosis', 'lineapi-bench-biz',
  ]) {
    assert.ok(bench.includes(marker), `LineApiBench wires ${marker}`);
  }
  // One test id, one element. Static ids must not repeat, and must not squat on
  // a dynamic id whose value set is closed (tab / window mode / check / response sub-tab).
  const ids = [...bench.matchAll(/data-testid="(lineapi-[\w-]+)"/g)].map((m) => m[1]);
  const duplicates = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(duplicates, [], `LineApiBench repeats test ids: ${duplicates.join(', ')}`);
  const closed = [
    ...['request', 'response', 'diagnose'].map((tab) => `lineapi-bench-tab-${tab}`),
    ...['default', 'hours', 'range'].map((mode) => `lineapi-bench-window-${mode}`),
    ...['contract', 'params', 'auth', 'policy'].map((key) => `lineapi-bench-check-${key}`),
    ...['table', 'raw', 'headers'].map((sub) => `lineapi-bench-resp-${sub}`),
  ];
  const squatters = ids.filter((id) => closed.includes(id));
  assert.deepEqual(squatters, [], `static test ids shadow dynamic ones: ${squatters.join(', ')}`);
  // Both call examples name their endpoint, not only the body.
  assert.match(bench, /'POST \/api\/diagnosis\/start → runId, then POST \/api\/diagnosis\/execute\/<runId>'/);
  assert.match(bench, /'POST \/api\/schedules',\s*\n\s*JSON\.stringify\(\{/);
  const result = read('components/lineapi/LineApiCallResult.vue');
  for (const marker of ['result.hint', 'result.retryable', 'result.code', 'result.data_path', 'result.empty', 'result.warnings']) {
    assert.ok(result.includes(marker), `LineApiCallResult renders ${marker}`);
  }
});

test('the bench: pre-flight is automatic and sends nothing; "Send" runs the draft or the saved tool; a dead call lands on Diagnose', () => {
  const bench = read('components/lineapi/LineApiBench.vue');
  // Pre-flight only ever calls the pre-flight endpoints.
  const preflightBody = bench.slice(bench.indexOf('async function runPreflight()'), bench.indexOf('let preflightTimer'));
  assert.ok(preflightBody.includes('api.preflightLineApiDraft(') && preflightBody.includes('api.preflightLineApiTool('));
  assert.equal(preflightBody.includes('api.testLineApi'), false, 'pre-flight never sends the request');
  assert.ok(preflightBody.includes('if (id !== preflightSeq) return;'), 'a stale pre-flight result is dropped');
  assert.ok(bench.includes('PREFLIGHT_DEBOUNCE_MS'), 'pre-flight is debounced');
  const sendBody = bench.slice(bench.indexOf('async function send()'), bench.indexOf('// ── checks'));
  assert.ok(sendBody.includes('api.testLineApiDraft(') && sendBody.includes('api.testLineApiTool('));
  assert.ok(sendBody.includes("view.value = envelope.ok || envelope.debug?.http ? 'response' : 'diagnose'"), 'a call that never reached the wire is explained under Diagnose');
  // Pull and "use in diagnosis" act on the SAVED tool only: the definition a run fetches is the stored one.
  assert.match(bench, /<template v-if="hasSaved">[\s\S]*?data-testid="lineapi-pull"[\s\S]*?data-testid="lineapi-bench-use-diagnosis"/);
  assert.match(bench, /<button v-if="isDraft"[^>]*data-testid="lineapi-bench-save"/, 'a draft offers save, not pull');
  // Nothing secret is ever put on screen: only the engine's masked request is rendered.
  assert.ok(bench.includes('pre.request.headers'), 'the masked request headers are what gets rendered');
  // A wide preview table scrolls inside its panel instead of widening the page.
  assert.match(bench, /class="table-scroll"[\s\S]{0,200}?<table[^>]*class="preview"/);
  assert.match(bench, /\.table-scroll\s*\{[^}]*overflow-x:\s*auto/);
});

test('the editor embeds the bench on the unsaved form content (outside the form), the list page reuses it for a saved tool, and "use in diagnosis" reaches the workbench', () => {
  const editor = read('components/lineapi/LineApiToolEditor.vue');
  assert.ok(editor.includes('<LineApiBench'), 'the bench is embedded in the create/edit page');
  assert.ok(editor.includes(':spec="liveSpec"'), 'what is tested is the live form content');
  assert.ok(editor.includes('const liveSpec = computed(() => toSpec(form.value))'));
  assert.ok(editor.includes(':tool="tool"'), 'the saved tool unlocks pull / use in diagnosis');
  assert.ok(editor.includes('@save="save({ stay: true })"'), 'saving from the bench keeps the editor open');
  assert.ok(editor.includes("emit('saved', { stay, toolId: spec.tool_id, tool: saved })"));
  assert.ok(editor.includes('data-testid="lineapi-editor-test"'), 'a header button jumps to the bench');
  assert.ok(editor.indexOf('</form>') < editor.indexOf('<LineApiBench'), 'the bench sits outside <form>: Enter sends a test, it does not submit the tool');
  assert.ok(editor.includes('@submit.prevent="save()"'), 'the form submit never reads the submit event as options');

  const tryCard = read('components/lineapi/LineApiTryCard.vue');
  assert.ok(tryCard.includes('<LineApiBench'), 'the list page quick test is the same bench');
  assert.ok(tryCard.includes(':tool="detail || tool"') && tryCard.includes('getLineApiTool'), 'acting on the stored definition');
  assert.equal(tryCard.includes('api.testLineApiTool'), false, 'the card no longer runs its own call');

  const panel = read('components/lineapi/LineApiToolsPanel.vue');
  assert.ok(panel.includes('async function onSaved({ stay = false, toolId = null } = {})'), 'a bench save stays on the tool');
  assert.ok(panel.includes('@use-in-diagnosis="onUseInDiagnosis"'));
  assert.ok(panel.includes("emit('use-in-diagnosis', { lineId, sourceId, sourceRange })"));
  assert.ok(tryCard.includes('sourceRange: $event') && editor.includes('sourceRange: $event'));
  assert.ok(read('components/lineapi/LineApiBench.vue').includes("emit('use-in-diagnosis', rangePayload)"));
  const page = read('components/lineapi/LineApiToolsPage.vue');
  assert.ok(page.includes('@use-in-diagnosis="$emit(\'use-in-diagnosis\', $event)"'), 'the page forwards the hand-off');

  const app = read('App.vue');
  assert.ok(app.includes('@use-in-diagnosis="onPrepareLineRun($event.lineId, $event.sourceId, $event.sourceRange)"'));
  assert.ok(app.includes("function onPrepareLineRun(lineId, sourceId = '', sourceRange = null)"));
  assert.match(app, /function onPrepareLineRun\([^)]*\) \{\s*(?:\/\/[^\n]*\s*)?if \(sourceId\) analysisTarget\.value = null;/, 'an explicit API never inherits the last selected file');
  assert.ok(app.includes(':initial-source-id="intendedSourceId"'), 'the workbench receives the tool to pre-select');
  assert.ok(app.includes(':initial-source-range="intendedSourceRange"'), 'the workbench receives the tested time window');
  assert.ok(app.includes("selectTab(analysisTarget.value || intendedSourceId.value ? 'diagnose' : 'data')"), 'with a tool the workbench opens ready to run');

  const workbench = read('components/diagnosis/DiagnosisView.vue');
  assert.ok(workbench.includes('initialSourceId: { type: String, default: \'\' }'));
  assert.ok(workbench.includes('initialSourceRange: { type: Object, default: null }'));
  assert.ok(workbench.includes('function applyInitialSource()'), 'the handed-over tool is pre-selected once');
  assert.match(workbench, /if \(pendingSourceId\.value\) \{\s*applyInitialSource\(\);\s*\} else/, 'a pending hand-off takes precedence over line defaults');
  assert.match(workbench, /const canCreate = computed\([\s\S]*?!pendingSourceId\.value[\s\S]*?!loadingSources\.value && !sourcesLoadError\.value/, 'block submission until the requested source is ready');
  assert.ok(workbench.includes('data-testid="wb-source-unavailable"'), 'a missing source requires explicit reselection');
  const prefill = workbench.slice(workbench.indexOf('function applyInitialSource()'), workbench.indexOf('async function loadDataSources()'));
  assert.match(prefill, /onlineSourceIds\.value = \[\];[\s\S]*?if \(!source\) return;[\s\S]*?pendingSourceId\.value = '';/, 'a missing or foreign-line id leaves no substitute selected');
  assert.ok(prefill.includes('onlineSourceIds.value = [source.source_id]'), 'a bench window applies only to the tested source');
  for (const field of ['windowStart', 'windowEnd', 'onlineHours']) assert.ok(prefill.includes(field + '.value ='));
  assert.doesNotMatch(prefill, /\b(?:start|startDiagnosis|executePending)\(/, 'the operator confirms before execution');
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

test('the editor and the bench speak the calling standard: agent / fixed / auto, with a meaning for every Agent-supplied parameter', () => {
  const editor = read('components/lineapi/LineApiToolEditor.vue');
  for (const marker of [
    'data-testid="lineapi-standard"', 'data-testid="lineapi-standard-agent"', 'data-testid="lineapi-standard-fixed"',
    'data-testid="lineapi-standard-auto"', 'data-testid="lineapi-standard-call"',
    // one card per parameter with its class badge, its description field and its warning line
    'data-testid="`lineapi-param-origin-${i}`"', 'data-testid="`lineapi-param-desc-${i}`"', 'data-testid="`lineapi-param-warning-${i}`"',
    // the Agent-facing fields survive the round trip to the backend spec
    'if (clean(row.label)) param.label = clean(row.label);', 'if (clean(row.unit)) param.unit = clean(row.unit);',
    'if (num(row.max_length, null)) param.max_length = num(row.max_length, null);', 'param.example = row.type',
    'label: param.label || \'\'', 'unit: param.unit || \'\'', "example: param.example === undefined || param.example === null ? '' : String(param.example)",
    // the backend's rules are told row by row before a save is attempted
    'function rowProblem(row)', "const needsDescription = (row) => originOf(row) === 'agent' && row.required && !clean(row.description);",
    "if (needsDescription(row)) return problem('missingDesc');", "if (row.in === 'body' && form.value.request.method === 'GET') return problem('getBody');",
    'const problems = form.value.params.map((row) => rowProblem(row)).filter(Boolean);',
    'function callingStandardOf(spec)', "tool: 'fetch_window'",
  ]) {
    assert.ok(editor.includes(marker), `LineApiToolEditor wires ${marker}`);
  }
  const bench = read('components/lineapi/LineApiBench.vue');
  for (const marker of [
    'data-testid="lineapi-bench-std-summary"', 'data-testid="lineapi-bench-agent-call"', 'data-testid="lineapi-bench-copy-agent-call"',
    'data-testid="`lineapi-bench-fixed-${param.name}`"',
    'const agentParams = computed(', 'const fixedParams = computed(', 'const originByName = ',
    // a fixed parameter starts empty (the engine answers it like it does for the Agent); typing overrides it for this test
    "param.name in values ? values[param.name] : ''",
    "tool: 'fetch_window'", 'source_id: showId.value',
  ]) {
    assert.ok(bench.includes(marker), `LineApiBench wires ${marker}`);
  }
  // Both copy-ready business calls state the reference list: a backend that reads an omitted
  // list as "at most 8" refused the diagnosis call (2026-12-28).
  const policy = "knowledgePolicy: { mode: 'on_demand', own_line: true, references: [] }";
  assert.equal(bench.split(policy).length - 1, 2, 'the diagnosis and the schedule call both carry references: []');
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
