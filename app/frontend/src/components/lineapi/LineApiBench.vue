<template>
  <!-- Connection test bench for ONE tool definition — the one the editor is
       showing (a draft) or a saved tool. Postman-like: parameters in, the real
       request out, everything about the exchange on screen.
         pre-flight  automatic, sends nothing: the resolved request, where each
                     parameter value came from, credential state, policy verdict
         send        the real request through the SAME engine path as a pull
                     (request builder, outbound policy, transport, response
                     adapter, audit); a test call lands nothing
         business    save / pull / use in diagnosis / copy-ready call examples -->
  <section class="work-panel lineapi-bench" :data-testid="isDraft ? 'lineapi-bench-draft' : 'lineapi-bench-saved'">    <header class="panel-head">
      <div>
        <p class="eyebrow">{{ $t('lines.lineapi.kicker') }}</p>
        <h3>
          {{ $t('lines.lineapi.bench.title') }}
          <span class="badge" :class="isDraft ? 'badge-blue' : 'badge-green'" data-testid="lineapi-bench-mode">
            {{ $t(`lines.lineapi.bench.${modeKey}`) }}
          </span>
        </h3>
        <p class="hint">{{ $t('lines.lineapi.bench.hint') }}</p>
      </div>
      <div class="head-actions">
        <span class="preflight-state" :class="preflightClass" role="status" data-testid="lineapi-bench-preflight-state">{{ preflightLabel }}</span>
        <button type="button" class="btn btn-primary" :disabled="sending" data-testid="lineapi-test" @click="send">
          {{ $t(sending ? 'lines.lineapi.bench.sending' : result ? 'lines.lineapi.bench.resend' : 'lines.lineapi.bench.send') }}
        </button>
      </div>
    </header>
    <p v-if="isDraft && hasSaved" class="hint" data-testid="lineapi-bench-unsaved">{{ $t('lines.lineapi.bench.unsavedEdits') }}</p>

    <div class="bench-grid">
      <!-- ── inputs ── -->
      <div class="bench-inputs">
        <fieldset v-if="shape.timeRange" class="bench-box">
          <legend>{{ $t('lines.lineapi.bench.window') }}</legend>
          <div class="seg" role="radiogroup" :aria-label="$t('lines.lineapi.bench.window')">
            <button
              v-for="mode in WINDOW_MODES" :key="mode" type="button" class="seg-btn"
              :class="{ active: windowMode === mode }" role="radio" :aria-checked="windowMode === mode"
              :data-testid="`lineapi-bench-window-${mode}`" @click="windowMode = mode"
            >{{ $t(`lines.lineapi.bench.windowMode.${mode}`) }}</button>
          </div>
          <p v-if="windowMode === 'default'" class="hint">
            {{ $t('lines.lineapi.bench.windowDefault', { hours: shape.timeRange.default_hours }) }}
          </p>
          <div v-else-if="windowMode === 'hours'" class="window-hours">
            <label>{{ $t('lines.lineapi.bench.windowHours') }}
              <input v-model="hours" type="number" min="0.1" max="720" step="0.1" :placeholder="String(shape.timeRange.default_hours)" data-testid="lineapi-range-hours" />
            </label>
            <div class="quick">
              <button v-for="pick in [1, 6, 24]" :key="pick" type="button" class="btn btn-sm" @click="hours = String(pick)">
                {{ $t(`lines.lineapi.bench.quick${pick}`) }}
              </button>
            </div>
          </div>
          <div v-else class="window-range">
            <label>{{ $t('lines.lineapi.bench.windowStart') }}
              <input v-model="windowStart" type="datetime-local" step="1" data-testid="lineapi-bench-window-start" />
            </label>
            <label>{{ $t('lines.lineapi.bench.windowEnd') }}
              <input v-model="windowEnd" type="datetime-local" step="1" data-testid="lineapi-bench-window-end" />
            </label>
            <p class="hint">{{ $t('lines.lineapi.bench.windowTz', { tz: timezone }) }}</p>
          </div>
        </fieldset>

        <fieldset class="bench-box">
          <legend>{{ $t('lines.lineapi.bench.params') }}</legend>
          <!-- The inputs follow the calling standard: what the Agent passes is
               edited here; what is fixed on the tool is left empty unless this
               test overrides it; the window params come from the window above. -->
          <p class="hint std-summary" data-testid="lineapi-bench-std-summary">
            {{ $t('lines.lineapi.bench.stdSummary', { agent: agentParams.length, fixed: fixedParams.length, auto: autoCount }) }}
          </p>
          <p v-if="!extraParams.length" class="hint">
            {{ $t(shape.timeRange ? 'lines.lineapi.bench.windowAuto' : 'lines.lineapi.bench.noParams') }}
          </p>
          <h5 v-if="agentParams.length" class="group-title agent">{{ $t('lines.lineapi.editor.origin.agent') }}</h5>
          <label v-for="param in agentParams" :key="param.name" class="param-field" :class="{ required: param.required }">
            <span class="param-name">
              <span class="p-title">
                <b v-if="param.label">{{ param.label }}</b>
                <code>{{ param.name }}</code><em v-if="param.required"> *</em>
              </span>
              <small class="hint">
                {{ $t(`lines.lineapi.editor.type.${param.type}`) }} · {{ $t(`lines.lineapi.editor.in.${param.in}`) }}<template v-if="param.unit"> · {{ param.unit }}</template>{{ param.description ? ` · ${param.description}` : '' }}
              </small>
            </span>
            <select v-if="param.options?.length" v-model="values[param.name]" :data-testid="`lineapi-param-${param.name}`">
              <option value="">—</option>
              <option v-for="option in param.options" :key="option" :value="option">{{ option }}</option>
            </select>
            <input
              v-else v-model="values[param.name]"
              :type="param.type === 'boolean' ? 'checkbox' : (['number', 'datetime'].includes(param.type) ? (param.type === 'datetime' ? 'datetime-local' : 'number') : 'text')"
              :step="param.type === 'datetime' ? '1' : undefined"
              :placeholder="paramPlaceholder(param)"
              :data-testid="`lineapi-param-${param.name}`"
            />
          </label>
          <h5 v-if="fixedParams.length" class="group-title fixed">{{ $t('lines.lineapi.editor.origin.fixed') }}</h5>
          <label v-for="param in fixedParams" :key="param.name" class="param-field fixed" :data-testid="`lineapi-bench-fixed-${param.name}`">
            <span class="param-name">
              <span class="p-title">
                <b v-if="param.label">{{ param.label }}</b>
                <code>{{ param.name }}</code>
              </span>
              <small class="hint">
                {{ $t(`lines.lineapi.editor.type.${param.type}`) }} · {{ $t(`lines.lineapi.editor.in.${param.in}`) }} ·
                {{ $t('lines.lineapi.bench.fixedValue', { value: fixedValueLabel(param) }) }}
              </small>
            </span>
            <select v-if="param.options?.length" v-model="values[param.name]" :data-testid="`lineapi-param-${param.name}`">
              <option value="">{{ fixedValueLabel(param) }}</option>
              <option v-for="option in param.options" :key="option" :value="option">{{ option }}</option>
            </select>
            <input
              v-else v-model="values[param.name]"
              :type="param.type === 'boolean' ? 'checkbox' : (param.type === 'number' ? 'number' : 'text')"
              :placeholder="fixedValueLabel(param)"
              :data-testid="`lineapi-param-${param.name}`"
            />
          </label>
        </fieldset>
      </div>

      <!-- ── exchange ── -->
      <div class="bench-exchange">
        <div class="tabs" role="tablist">
          <button
            v-for="tab in TABS" :key="tab" type="button" class="tab-btn" :class="{ active: view === tab }"
            role="tab" :aria-selected="view === tab" :data-testid="`lineapi-bench-tab-${tab}`" @click="view = tab"
          >{{ $t(`lines.lineapi.bench.tab.${tab}`) }}<span v-if="tab === 'diagnose' && issueCount" class="tab-count">{{ issueCount }}</span></button>
        </div>

        <div v-show="view === 'request'" class="tab-body" role="tabpanel" data-testid="lineapi-bench-request">
          <template v-if="pre?.request">
            <p v-if="pre.request_placeholder" class="hint warn" data-testid="lineapi-bench-placeholder">{{ $t('lines.lineapi.bench.placeholderNote') }}</p>
            <div class="url-line">
              <span class="method" :class="pre.request.method.toLowerCase()">{{ pre.request.method }}</span>
              <code class="url" data-testid="lineapi-bench-url">{{ pre.request.url }}</code>
              <CopyButton :text="pre.request.url" data-testid="lineapi-bench-copy-url" />
            </div>
            <h4>{{ $t('lines.lineapi.bench.headers') }}</h4>
            <table class="kv">
              <tbody>
                <tr v-for="(value, name) in pre.request.headers" :key="name"><td>{{ name }}</td><td>{{ value }}</td></tr>
              </tbody>
            </table>
            <template v-if="pre.request.body !== undefined">
              <h4>{{ $t('lines.lineapi.bench.body') }}</h4>
              <pre class="code">{{ prettyJson(pre.request.body) }}</pre>
            </template>
            <h4>{{ $t('lines.lineapi.bench.sources') }}</h4>
            <!-- Every parameter with its value, its place in the calling standard and where this request's value came from. -->
            <table class="kv sources" data-testid="lineapi-bench-sources">
              <thead>
                <tr>
                  <th>{{ $t('lines.lineapi.bench.col.name') }}</th><th>{{ $t('lines.lineapi.bench.col.in') }}</th>
                  <th>{{ $t('lines.lineapi.bench.col.value') }}</th><th>{{ $t('lines.lineapi.bench.col.origin') }}</th>
                  <th>{{ $t('lines.lineapi.bench.col.source') }}</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="param in pre.params" :key="param.name">
                  <td><b>{{ param.name }}</b></td>
                  <td>{{ $t(`lines.lineapi.editor.in.${param.in}`) }}</td>
                  <td><code>{{ param.value === null ? '—' : String(param.value) }}</code></td>
                  <td>
                    <span class="origin-badge" :class="originByName(param.name)">{{ $t(`lines.lineapi.editor.origin.${originByName(param.name)}`) }}</span>
                  </td>
                  <td>
                    <span class="badge" :class="`src-${param.source}`" :data-testid="`lineapi-bench-source-${param.name}`">
                      {{ $t(`lines.lineapi.bench.source.${param.source}`) }}<template v-if="param.template"> · <code>{{ param.template }}</code></template>
                    </span>
                  </td>
                </tr>
              </tbody>
            </table>
            <h4 class="with-action">{{ $t('lines.lineapi.bench.curl') }} <CopyButton :text="pre.curl" data-testid="lineapi-bench-copy-curl" /></h4>
            <pre class="code" data-testid="lineapi-bench-curl">{{ pre.curl }}</pre>
          </template>
          <p v-else class="hint">{{ $t('lines.lineapi.bench.noRequest') }}</p>
        </div>

        <div v-show="view === 'response'" class="tab-body" role="tabpanel" data-testid="lineapi-bench-response">
          <template v-if="result">
            <div class="status-line">
              <span class="status" :class="result.ok ? 'ok' : 'fail'" data-testid="lineapi-bench-status">{{ $t(result.ok ? 'lines.lineapi.bench.result.ok' : 'lines.lineapi.bench.result.fail') }}</span>
              <span v-if="debug?.http" class="status-code" :class="statusClass">{{ debug.http.status }}</span>
              <span v-if="debug?.http">{{ $t('lines.lineapi.bench.result.latency') }} {{ debug.http.latency_ms }} ms</span>
              <span v-if="debug?.response?.bytes != null">{{ $t('lines.lineapi.bench.result.size') }} {{ formatBytes(debug.response.bytes) }}</span>
            </div>
            <template v-if="!result.ok">
              <p class="fail-detail"><b>{{ result.code }}</b> {{ result.message }}</p>
              <!-- No exchange at all (definition, parameter, credential, policy): say so, an upstream error looks different. -->
              <p v-if="!debug?.http" class="hint warn">{{ $t('lines.lineapi.bench.result.notSent') }}</p>
              <p v-if="result.hint || result.retryable !== undefined" class="hint" data-testid="lineapi-bench-hint">
                {{ lineApiHint(result) }}<template v-if="result.retryable !== undefined"> · {{ $t(result.retryable ? 'lines.lineapi.bench.retryable' : 'lines.lineapi.bench.notRetryable') }}</template>
              </p>
            </template>
            <p v-else-if="result.empty" class="hint warn">{{ $t('lines.lineapi.bench.result.empty') }}</p>

            <dl class="facts">
              <div v-if="result.kind"><dt>{{ $t('lines.lineapi.bench.result.detected') }}</dt>
                <dd>{{ result.kind }}<template v-if="result.encoding"> · {{ result.encoding }}</template><template v-if="result.delimiter"> · {{ result.delimiter }}</template></dd></div>
              <div v-if="result.rows !== null && result.rows !== undefined">
                <dt>{{ $t('lines.lineapi.result.rows') }} / {{ $t('lines.lineapi.result.columns') }}</dt>
                <dd>{{ $t('lines.lineapi.bench.result.shape', { rows: result.rows, cols: result.columns ?? 0 }) }}</dd>
              </div>
              <div v-if="result.time_range"><dt>{{ $t('lines.lineapi.bench.result.timeRange') }}</dt>
                <dd :title="`${result.time_range.start} → ${result.time_range.end}`">{{ wallClock(result.time_range.start) }} → {{ wallClock(result.time_range.end) }} · {{ timezone }}</dd></div>
              <div v-if="debug?.http?.final_url"><dt>{{ $t('lines.lineapi.bench.result.finalUrl') }}</dt>
                <dd><code>{{ debug.http.final_url }}</code></dd></div>
              <div v-if="debug?.http?.hops"><dt></dt><dd>{{ $t('lines.lineapi.bench.result.hops', { n: debug.http.hops }) }}</dd></div>
              <div v-if="debug?.http?.content_type"><dt>{{ $t('lines.lineapi.bench.result.contentType') }}</dt>
                <dd>{{ debug.http.content_type }}</dd></div>
            </dl>
            <p v-if="result.warnings?.length" class="hint warn">⚠ {{ result.warnings.join(' · ') }}</p>

            <div v-if="debug" class="subtabs" role="tablist">
              <button
                v-for="sub in RESPONSE_TABS" :key="sub" type="button" class="subtab-btn" :class="{ active: responseTab === sub }"
                role="tab" :aria-selected="responseTab === sub" :data-testid="`lineapi-bench-resp-${sub}`" @click="responseTab = sub"
              >{{ $t(`lines.lineapi.bench.respTab.${sub}`) }}</button>
            </div>
            <!-- Wide tables scroll inside the panel instead of pushing it past the page. -->
            <div v-if="debug && responseTab === 'table'" class="table-scroll">
              <table v-if="result.preview?.rows?.length" class="preview" data-testid="lineapi-bench-preview">
                <thead><tr><th v-for="(col, i) in result.preview?.columns || []" :key="i">{{ col }}</th></tr></thead>
                <tbody>
                  <tr v-for="(row, r) in result.preview?.rows || []" :key="r"><td v-for="(cell, c) in row" :key="c">{{ cell }}</td></tr>
                </tbody>
              </table>
              <p v-else class="hint">{{ $t('lines.lineapi.bench.noBody') }}</p>
            </div>
            <template v-else-if="debug && responseTab === 'raw'">
              <p v-if="debug.response?.error" class="hint">{{ $t('lines.lineapi.bench.errorBody') }}</p>
              <pre class="code raw" data-testid="lineapi-bench-raw">{{ rawText }}</pre>
            </template>
            <table v-else-if="debug" class="kv" data-testid="lineapi-bench-response-headers">
              <tbody><tr v-for="(value, name) in debug.http?.headers || {}" :key="name"><td>{{ name }}</td><td>{{ value }}</td></tr></tbody>
            </table>
          </template>
          <p v-else class="hint">{{ $t('lines.lineapi.bench.noExchange') }}</p>
        </div>

        <div v-show="view === 'diagnose'" class="tab-body" role="tabpanel" data-testid="lineapi-bench-diagnose">
          <template v-if="result && !result.ok">
            <div class="last-failure" data-testid="lineapi-bench-failure">
              <p><b>{{ result.code }}</b> {{ result.message }}</p>
              <p v-if="result.hint" class="hint">{{ lineApiHint(result) }}</p>
              <p class="hint">
                {{ $t(result.retryable ? 'lines.lineapi.bench.retryable' : 'lines.lineapi.bench.notRetryable') }}
                <template v-if="debug?.http?.status"> · {{ $t('lines.lineapi.bench.upstreamStatus') }} {{ debug.http.status }}</template>
              </p>
            </div>
          </template>
          <h4>{{ $t('lines.lineapi.bench.checks') }}</h4>
          <ul class="checks" data-testid="lineapi-bench-checks">
            <li v-for="check in checks" :key="check.key" :class="check.state" :data-testid="`lineapi-bench-check-${check.key}`">
              <span class="dot" aria-hidden="true"></span>
              <div>
                <b>{{ $t(`lines.lineapi.bench.check.${check.key}`) }}</b>
                <p v-for="(line, i) in check.lines" :key="i" class="hint">{{ line }}</p>
                <p v-for="(line, i) in check.fixes" :key="`f${i}`" class="hint fix">{{ line }}</p>
              </div>
            </li>
          </ul>
          <h4>{{ $t('lines.lineapi.bench.issues') }}</h4>
          <p v-if="preError" class="error" role="alert">{{ preError }}</p>
          <p v-else-if="!pre?.issues?.length" class="hint">{{ $t('lines.lineapi.bench.noIssues') }}</p>
          <ul v-else class="issues">
            <li v-for="(issue, i) in pre.issues" :key="i" class="issue" :data-testid="`lineapi-bench-issue-${i}`">
              <p><b>{{ issue.code }}</b> {{ issue.message }}<span v-if="issue.path" class="hint"> — {{ issue.path }}</span></p>
              <p v-if="issue.hint" class="hint">{{ lineApiHint(issue) }}</p>
              <ul v-if="issue.issues?.length" class="hint">
                <li v-for="(sub, j) in issue.issues" :key="j">{{ sub.path ? `${sub.path}: ` : '' }}{{ sub.message }}</li>
              </ul>
            </li>
          </ul>
        </div>
      </div>
    </div>

    <!-- ── business ── -->
    <footer class="bench-biz" data-testid="lineapi-bench-biz">
      <div class="biz-text">
        <b>{{ $t('lines.lineapi.bench.biz.title') }}</b>
        <p class="hint">{{ $t('lines.lineapi.bench.biz.hint') }}</p>
        <p class="hint" :class="{ ok: autoDefault }" data-testid="lineapi-bench-default">
          {{ $t(autoDefault ? 'lines.lineapi.bench.biz.defaultYes' : 'lines.lineapi.bench.biz.defaultNo', { reason: defaultReason }) }}
        </p>
      </div>
      <div class="biz-actions">
        <button v-if="isDraft" type="button" class="btn btn-primary" data-testid="lineapi-bench-save" @click="$emit('save')">
          {{ $t('lines.lineapi.bench.biz.save') }}
        </button>
        <template v-if="hasSaved">
          <button v-if="canRun" type="button" class="btn" :disabled="pulling" data-testid="lineapi-pull" @click="pull">
            {{ $t(pulling ? 'lines.lineapi.bench.biz.pulling' : 'lines.lineapi.bench.biz.pull') }}
          </button>
          <button type="button" class="btn" :title="$t('lines.lineapi.bench.biz.diagnoseHint')" data-testid="lineapi-bench-use-diagnosis" @click="$emit('use-in-diagnosis', rangePayload)">
            {{ $t('lines.lineapi.bench.biz.diagnose') }}
          </button>
        </template>
      </div>
      <p v-if="isDraft && !hasSaved" class="hint">{{ $t('lines.lineapi.bench.biz.saveHint') }}</p>
      <p v-else-if="isDraft && hasSaved" class="hint">{{ $t('lines.lineapi.bench.biz.pullSavedHint') }}</p>
      <LineApiCallResult v-if="pullResult" :result="pullResult" />

      <details class="calls">
        <summary class="hint">{{ $t('lines.lineapi.bench.biz.calls') }}</summary>
        <p class="hint">{{ $t('lines.lineapi.bench.biz.callsHint') }}</p>
        <p v-if="!rangePayload" class="hint">{{ $t('lines.lineapi.bench.biz.noWindow') }}</p>
        <h4 class="with-action">{{ $t('lines.lineapi.bench.biz.callDiagnosis') }} <CopyButton :text="diagnosisCall" /></h4>
        <pre class="code">{{ diagnosisCall }}</pre>
        <h4 class="with-action">{{ $t('lines.lineapi.bench.biz.callSchedule') }} <CopyButton :text="scheduleCall" /></h4>
        <pre class="code">{{ scheduleCall }}</pre>
        <!-- What the Agent would run for exactly this test: tool name, the agent parameters typed above (their examples otherwise), the window. -->
        <h4 class="with-action">{{ $t('lines.lineapi.bench.biz.callAgent') }} <CopyButton :text="agentCall" data-testid="lineapi-bench-copy-agent-call" /></h4>
        <pre class="code" data-testid="lineapi-bench-agent-call">{{ agentCall }}</pre>
      </details>
    </footer>
  </section>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api, lineApiHint } from '../../api/index.js';
import LineApiCallResult from './LineApiCallResult.vue';
import CopyButton from './LineApiCopyButton.vue';

const props = defineProps({
  lineId: { type: String, required: true },
  /** The definition UNDER TEST: the editor's current form content (snake_case,
   *  what the backend validates). Given → draft endpoints, nothing is stored. */
  spec: { type: Object, default: null },
  /** The SAVED tool (list or detail view). Given → the business actions that
   *  need a stored tool: formal pull, use in diagnosis, call examples by id. */
  tool: { type: Object, default: null },
  /** `run` on the line allows the formal pull of a saved tool. */
  canRun: { type: Boolean, default: false },
});
const emit = defineEmits(['save', 'pulled', 'use-in-diagnosis']);
const { t } = useI18n();

const TABS = ['request', 'response', 'diagnose'];
const RESPONSE_TABS = ['table', 'raw', 'headers'];
const WINDOW_MODES = ['default', 'hours', 'range'];
const PARAM_ISSUES = new Set(['LINEAPI_PARAM_UNKNOWN', 'LINEAPI_PARAM_REQUIRED', 'LINEAPI_PARAM_INVALID', 'LINEAPI_RANGE_INVALID']);
const PREFLIGHT_DEBOUNCE_MS = 450;

const isDraft = computed(() => Boolean(props.spec));
const hasSaved = computed(() => Boolean(props.tool?.tool_id));
const sourceId = computed(() => (isDraft.value ? props.spec?.tool_id : props.tool?.tool_id) || '');
const modeKey = computed(() => (isDraft.value ? (hasSaved.value ? 'draftEditing' : 'draft') : 'saved'));

/** What the inputs are built from: the parameter list and the time window. */
const shape = computed(() => {
  if (isDraft.value) {
    const spec = props.spec;
    return { params: spec.params || [], timeRange: spec.time_range || null, timezone: spec.dataset?.timezone || 'Asia/Shanghai' };
  }
  return { params: props.tool.params || [], timeRange: props.tool.time_range || null, timezone: props.tool.spec?.dataset?.timezone || 'Asia/Shanghai' };
});
const timezone = computed(() => shape.value.timezone);
const windowParams = computed(() => new Set(shape.value.timeRange ? [shape.value.timeRange.start_param, shape.value.timeRange.end_param] : []));
const extraParams = computed(() => shape.value.params.filter((param) => !windowParams.value.has(param.name)));

// The calling standard of each parameter (the backend's rule): window → auto,
// template or default → fixed, everything else → the Agent supplies it.
const originOf = (param) => {
  if (windowParams.value.has(param.name)) return 'auto';
  return (param.template !== undefined && param.template !== '') || param.default !== undefined ? 'fixed' : 'agent';
};
const originByName = (name) => {
  const param = shape.value.params.find((entry) => entry.name === name);
  return param ? originOf(param) : (windowParams.value.has(name) ? 'auto' : 'agent');
};
const agentParams = computed(() => extraParams.value
  .filter((param) => originOf(param) === 'agent')
  .sort((a, b) => Number(Boolean(b.required)) - Number(Boolean(a.required))));
const fixedParams = computed(() => extraParams.value.filter((param) => originOf(param) === 'fixed'));
const autoCount = computed(() => shape.value.params.length - extraParams.value.length);

// ── inputs ──
const windowMode = ref('default');
const hours = ref('');
const windowStart = ref('');
const windowEnd = ref('');
const values = reactive({});

// A parameter added or removed in the editor keeps the values already typed.
// A fixed parameter starts EMPTY: the engine answers it with its default or
// template exactly as it does for the Agent; typing a value overrides it for
// this test only.
watch(extraParams, (list) => {
  const next = {};
  for (const param of list) next[param.name] = param.name in values ? values[param.name] : '';
  for (const key of Object.keys(values)) if (!(key in next)) delete values[key];
  Object.assign(values, next);
}, { immediate: true });

const fixedValueLabel = (param) => (param.template !== undefined && param.template !== '' ? param.template : String(param.default ?? ''));
const paramPlaceholder = (param) => (param.example !== undefined && param.example !== null
  ? String(param.example)
  : (param.default === undefined || param.default === null ? '' : String(param.default)));

/** `datetime-local` value → the wall-clock text the engine parses in the tool's time zone. */
function toWallClock(value) {
  const text = String(value || '').trim().replace('T', ' ');
  if (!text) return '';
  return text.length === 16 ? `${text}:00` : text;
}

/** Only what the person filled in; the engine supplies every default. */
function payload() {
  const params = {};
  for (const param of extraParams.value) {
    const raw = values[param.name];
    if (raw === '' || raw === null || raw === undefined) continue;
    // Numbers and datetimes go as text: the engine's own coercion decides, so
    // the pre-flight reports a bad value the same way a pull would.
    params[param.name] = param.type === 'boolean' ? Boolean(raw) : (param.type === 'datetime' ? toWallClock(raw) : raw);
  }
  let range = null;
  if (shape.value.timeRange) {
    if (windowMode.value === 'hours') {
      const n = Number(hours.value);
      if (hours.value !== '' && Number.isFinite(n) && n > 0) range = { hours: n };
    } else if (windowMode.value === 'range') {
      range = { start: toWallClock(windowStart.value), end: toWallClock(windowEnd.value) };
    }
  }
  return {
    params: Object.keys(params).length ? params : undefined,
    range: range || undefined,
  };
}
const rangePayload = computed(() => payload().range);

// ── pre-flight (automatic; sends nothing) ──
const pre = ref(null);
const preflighting = ref(false);
const preError = ref('');
let preflightSeq = 0;

async function runPreflight() {
  const id = ++preflightSeq;
  const body = payload();
  preflighting.value = true;
  try {
    const out = isDraft.value
      ? await api.preflightLineApiDraft(props.lineId, { spec: props.spec, ...body })
      : await api.preflightLineApiTool(props.lineId, props.tool.tool_id, body);
    if (id !== preflightSeq) return; // a newer edit already asked
    pre.value = out;
    preError.value = '';
  } catch (err) {
    if (id !== preflightSeq) return;
    pre.value = null;
    preError.value = `${t('lines.lineapi.bench.errors.preflight')}: ${err.message || err.code || ''}`;
  } finally {
    if (id === preflightSeq) preflighting.value = false;
  }
}

let preflightTimer = null;
function schedulePreflight() {
  if (preflightTimer) clearTimeout(preflightTimer);
  preflightTimer = setTimeout(() => { preflightTimer = null; runPreflight(); }, PREFLIGHT_DEBOUNCE_MS);
}
watch(
  () => [props.spec, props.tool?.tool_id, windowMode.value, hours.value, windowStart.value, windowEnd.value, JSON.stringify(values)],
  schedulePreflight,
  { immediate: true },
);

const issueCount = computed(() => (pre.value?.issues?.length || 0));
const preflightLabel = computed(() => {
  if (preflighting.value) return t('lines.lineapi.bench.preflightRunning');
  if (preError.value) return preError.value;
  if (!pre.value) return t('lines.lineapi.bench.preflightIdle');
  return pre.value.ok ? t('lines.lineapi.bench.preflightOk') : t('lines.lineapi.bench.preflightIssues', { n: issueCount.value });
});
const preflightClass = computed(() => (preflighting.value || !pre.value ? '' : (pre.value.ok && !preError.value ? 'ok' : 'fail')));

// ── the call ──
const sending = ref(false);
const result = ref(null);
const debug = computed(() => result.value?.debug || null);
const view = ref('request');
const responseTab = ref('table');
const statusClass = computed(() => {
  const status = debug.value?.http?.status;
  if (!status) return '';
  return status < 300 ? 'ok' : 'fail';
});

async function send() {
  sending.value = true;
  try {
    const body = payload();
    const envelope = isDraft.value
      ? await api.testLineApiDraft(props.lineId, { spec: props.spec, ...body })
      : await api.testLineApiTool(props.lineId, props.tool.tool_id, body);
    result.value = envelope;
    // A call that died before an exchange (definition, parameter, credential,
    // policy) has nothing to show under "response": its explanation is a check.
    view.value = envelope.ok || envelope.debug?.http ? 'response' : 'diagnose';
    if (view.value === 'response') responseTab.value = envelope.ok ? 'table' : 'raw';
  } catch (err) {
    // A refusal at the door (403, rate limit) arrives as an HTTP error.
    result.value = {
      ok: false, code: err.code || 'LINE_API_ERROR', message: err.message,
      hint: err.hint, retryable: err.retryable === true, details: err.details, debug: null,
    };
    view.value = 'diagnose';
  } finally {
    sending.value = false;
  }
}

// ── checks (the diagnose tab) ──
const checks = computed(() => {
  const p = pre.value;
  const issues = p?.issues || [];
  const of = (codes) => issues.filter((issue) => codes.has(issue.code));
  const contractIssues = of(new Set(['LINEAPI_CONTRACT_INVALID']));
  const paramIssues = of(PARAM_ISSUES);
  const policyIssues = of(new Set(['LINEAPI_URL_BLOCKED', 'LINEAPI_DNS_FAILED']));

  const authRefs = p?.auth_env || [];
  const unsetRefs = authRefs.filter((entry) => !entry.set);

  return [
    {
      key: 'contract',
      state: !p ? 'unknown' : (contractIssues.length ? 'fail' : 'ok'),
      lines: contractIssues.flatMap((issue) => [issue.message, ...(issue.issues || []).map((sub) => `${sub.path ? `${sub.path}: ` : ''}${sub.message}`)]),
      fixes: contractIssues.length ? [t('lines.lineapi.bench.fix.contract')] : [],
    },
    {
      key: 'params',
      state: !p ? 'unknown' : (paramIssues.length ? 'fail' : 'ok'),
      lines: paramIssues.map((issue) => `${issue.param || issue.path || ''} ${issue.message}`.trim()),
      fixes: paramIssues.length ? [t('lines.lineapi.bench.fix.param')] : [],
    },
    {
      key: 'auth',
      state: !p ? 'unknown' : (unsetRefs.length ? 'fail' : 'ok'),
      lines: authRefs.length
        ? authRefs.map((entry) => t(entry.set ? 'lines.lineapi.bench.authSet' : 'lines.lineapi.bench.authUnset', { ref: entry.ref }))
        : [t('lines.lineapi.bench.authNone')],
      // Name the variable to set, from the engine's own list of references.
      fixes: unsetRefs.map((entry) => t('lines.lineapi.bench.fix.auth', { ref: entry.ref })),
    },
    {
      key: 'policy',
      state: !p?.policy ? 'unknown' : (p.policy.allowed ? 'ok' : 'fail'),
      lines: p?.policy
        ? [t(p.policy.allowed ? 'lines.lineapi.bench.policyAllowed' : 'lines.lineapi.bench.policyBlocked',
          { host: p.policy.host, addresses: (p.policy.addresses || []).join(', ') })]
        : [],
      fixes: policyIssues.length ? [t('lines.lineapi.bench.fix.policy')] : [],
    },
  ];
});

// ── response rendering ──
const rawText = computed(() => {
  const response = debug.value?.response;
  if (!response) return t('lines.lineapi.bench.noBody');
  if (response.binary) return t('lines.lineapi.bench.binary');
  return response.snippet || t('lines.lineapi.bench.noBody');
});

function prettyJson(text) {
  if (typeof text !== 'string') return String(text ?? '');
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return text;
  try { return JSON.stringify(JSON.parse(trimmed), null, 2); } catch { return text; }
}

function formatBytes(n) {
  const value = Number(n);
  if (!Number.isFinite(value)) return String(n);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(2)} MB`;
}

/** An instant (ISO text or epoch ms) as wall clock in the TOOL's time zone — the plant's own clock. */
function wallClock(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value ?? '');
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone.value, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(date);
    const get = (type) => parts.find((part) => part.type === type)?.value || '';
    return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
  } catch {
    return String(value ?? '');
  }
}

// ── business ──
const pulling = ref(false);
const pullResult = ref(null);

async function pull() {
  pulling.value = true;
  pullResult.value = null;
  try {
    pullResult.value = await api.pullLineApiTool(props.lineId, props.tool.tool_id, payload());
    if (pullResult.value?.ok) emit('pulled', pullResult.value);
  } catch (err) {
    pullResult.value = {
      ok: false, code: err.code || 'LINE_API_ERROR', message: err.message,
      hint: err.hint, retryable: err.retryable === true, details: err.details,
    };
  } finally {
    pulling.value = false;
  }
}

/** Task-default eligibility: what the backend marks `auto_default`, shown for a draft before saving. */
const autoDefault = computed(() => {
  if (!isDraft.value) return props.tool.auto_default === true;
  const spec = props.spec;
  const responseMode = spec.response?.mode ?? 'dataset';
  const profile = spec.dataset?.profile ?? 'window';
  const required = extraParams.value.some((param) => param.required);
  return spec.enabled !== false && responseMode !== 'file' && profile === 'window' && !required;
});
const defaultReason = computed(() => {
  const reasons = 'lines.lineapi.bench.biz.defaultReason.';
  if (!isDraft.value) {
    if (props.tool.enabled === false) return t(`${reasons}disabled`);
    if (props.tool.response_mode === 'file') return t(`${reasons}file`);
    if (props.tool.profile !== 'window') return t(`${reasons}table`);
    return t(`${reasons}required`);
  }
  const spec = props.spec;
  if (spec.enabled === false) return t(`${reasons}disabled`);
  if ((spec.response?.mode ?? 'dataset') === 'file') return t(`${reasons}file`);
  if ((spec.dataset?.profile ?? 'window') !== 'window') return t(`${reasons}table`);
  return t(`${reasons}required`);
});

/** Every resolved non-empty parameter of the last pre-flight, by tool parameter name. */
const resolvedParams = computed(() => Object.fromEntries(
  (pre.value?.params || []).filter((param) => param.source !== 'empty').map((param) => [param.name, param.value]),
));
const defaultIntent = computed(() => (isDraft.value ? props.spec?.dataset?.default_intent : props.tool?.default_intent) || 'auto');
const showId = computed(() => sourceId.value || '<tool_id>');

// Copy-ready business calls, generated from the window and parameters of this test.
const diagnosisCall = computed(() => {
  const range = rangePayload.value;
  const supplied = payload().params;
  return [
    'POST /api/diagnosis/start → runId, then POST /api/diagnosis/execute/<runId>',
    JSON.stringify({
      lineId: props.lineId,
      analysisIntent: defaultIntent.value,
      sourceId: showId.value,
      ...(range ? { sourceRange: range } : {}),
      ...(supplied ? { sourceParams: supplied } : {}),
      knowledgePolicy: { mode: 'on_demand', own_line: true, references: [] },
    }, null, 2),
  ].join('\n');
});
const scheduleCall = computed(() => [
  'POST /api/schedules',
  JSON.stringify({
    lineId: props.lineId,
    sourceId: showId.value,
    cadence_seconds: 3600,
    intent: defaultIntent.value === 'auto' ? 'stability-report' : defaultIntent.value,
    // With an explicit window the schedule asks for exactly those rows every
    // tick; without one every tick pulls the tool's default window.
    ...(rangePayload.value ? { params: resolvedParams.value } : {}),
    knowledgePolicy: { mode: 'on_demand', own_line: true, references: [] },
    startNow: false,
  }, null, 2),
].join('\n'));

/** The Agent's call for exactly what was tested: tool name, the agent parameters typed above (their examples otherwise), the resolved window. */
const agentCall = computed(() => {
  const typed = payload().params || {};
  const params = {};
  for (const param of agentParams.value) {
    const value = typed[param.name];
    if (value === undefined || value === '') params[param.name] = param.example ?? `<${param.type}>`;
    else params[param.name] = param.type === 'number' ? Number(value) : value;
  }
  const resolved = pre.value?.window;
  const range = resolved?.start
    ? { start: wallClock(resolved.start), end: wallClock(resolved.end) }
    : (rangePayload.value?.start ? rangePayload.value : undefined);
  const last = result.value
    ? `// last test: HTTP ${debug.value?.http?.status ?? '-'} · ${result.value.ok ? `${result.value.rows ?? '-'} rows × ${result.value.columns ?? '-'} cols` : result.value.code}\n`
    : '';
  return last + JSON.stringify({
    tool: 'fetch_window',
    source_id: showId.value,
    ...(Object.keys(params).length ? { params } : {}),
    ...(range ? { range } : {}),
  }, null, 2);
});
</script>

<style scoped>
.lineapi-bench { display: flex; flex-direction: column; gap: 0.8rem; border-color: var(--border-accent); }
.head-actions { display: flex; gap: 0.6rem; align-items: center; flex-wrap: wrap; }
.hint { color: var(--text3); font-size: 0.8rem; margin: 0.15rem 0 0; }
.hint.warn, .hint.fix { color: var(--accent-bright); }
.hint.ok { color: var(--green); }
.error { color: var(--red); font-size: 0.85rem; margin: 0; }
.bench-grid { display: grid; grid-template-columns: minmax(260px, 340px) minmax(0, 1fr); gap: 0.8rem; align-items: start; }
@media (max-width: 980px) { .bench-grid { grid-template-columns: 1fr; } }
.bench-inputs { display: flex; flex-direction: column; gap: 0.6rem; }
.bench-box { border: 1px solid var(--border, #e5e7eb); border-radius: 10px; padding: 0.6rem 0.7rem 0.7rem; margin: 0; display: flex; flex-direction: column; gap: 0.5rem; }
.bench-box legend { font-size: 0.78rem; font-weight: 700; padding: 0 0.3rem; color: #4338ca; }
.preflight-state { font-size: 0.8rem; color: var(--text3); }
.preflight-state.ok { color: var(--green); font-weight: 600; }
.preflight-state.fail { color: var(--red); font-weight: 600; }
.seg { display: inline-flex; border: 1px solid var(--border, #d1d5db); border-radius: 8px; overflow: hidden; }
.seg-btn { font: inherit; font-size: 0.78rem; padding: 0.3rem 0.55rem; border: 0; background: var(--surface, #fff); color: var(--text); cursor: pointer; }
.seg-btn + .seg-btn { border-left: 1px solid var(--border, #d1d5db); }
.seg-btn.active { background: color-mix(in srgb, var(--accent) 14%, var(--surface, #fff)); color: var(--text); font-weight: 600; }
.window-hours, .window-range { display: flex; flex-direction: column; gap: 0.4rem; }
.window-range { display: grid; grid-template-columns: 1fr 1fr; gap: 0.4rem; }
.window-range .hint { grid-column: 1 / -1; }
.quick { display: flex; gap: 0.3rem; flex-wrap: wrap; }
.param-field { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.82rem; font-weight: 600; min-width: 0; }
.param-field.required .param-name em { color: var(--red); font-style: normal; }
.param-name { display: flex; flex-direction: column; }
.param-name small { font-weight: 400; }
.std-summary { font-weight: 600; color: var(--text); }
.group-title { margin: 0.2rem 0 0; font-size: 0.72rem; font-weight: 700; }
.group-title.agent { color: #4338ca; }
.group-title.fixed { color: var(--text3); }
.p-title { display: flex; align-items: baseline; gap: 0.35rem; flex-wrap: wrap; }
.p-title b { font-size: 0.82rem; }
.p-title code { font-family: var(--font-mono); font-size: 0.76rem; font-weight: 600; }
.param-field.fixed .p-title code { color: var(--text3); font-weight: 400; }
.origin-badge { font-size: 0.66rem; font-weight: 700; padding: 0.05rem 0.4rem; border-radius: 999px; color: #fff; white-space: nowrap; }
.origin-badge.agent { background: #6366f1; }
.origin-badge.fixed { background: #64748b; }
.origin-badge.auto { background: #0284c7; }
.bench-box input:not([type="checkbox"]), .bench-box select {
  font: inherit; font-weight: 400; padding: 0.4rem 0.5rem; border-radius: 8px;
  border: 1px solid var(--border, #d1d5db); background: var(--surface, #fff); min-width: 0;
}
.bench-box input[type="checkbox"] { width: 1rem; height: 1rem; padding: 0; }
.bench-exchange { border: 1px solid var(--border, #e5e7eb); border-radius: 10px; min-width: 0; display: flex; flex-direction: column; background: var(--surface, #fff); }
.tabs { display: flex; gap: 0; border-bottom: 1px solid var(--border, #e5e7eb); }
.tab-btn {
  font: inherit; font-size: 0.82rem; padding: 0.45rem 0.75rem; border: 0; background: transparent;
  color: var(--text3); cursor: pointer; border-bottom: 2px solid transparent;
}
.tab-btn.active { color: var(--text); border-bottom-color: var(--accent); font-weight: 600; }
.tab-count { margin-left: 0.3rem; padding: 0 0.35rem; border-radius: 999px; background: var(--red-soft); color: var(--red); font-size: 0.7rem; }
.tab-body { padding: 0.7rem 0.8rem; display: flex; flex-direction: column; gap: 0.5rem; min-width: 0; }
.tab-body h4 { margin: 0.3rem 0 0; font-size: 0.78rem; color: var(--text3); font-weight: 700; }
h4.with-action { display: flex; align-items: center; justify-content: space-between; gap: 0.4rem; }
.url-line { display: flex; align-items: center; gap: 0.45rem; min-width: 0; }
.method { font-family: var(--font-mono); font-size: 0.74rem; font-weight: 700; padding: 0.15rem 0.4rem; border-radius: 6px; background: var(--surface2); }
.method.post { background: color-mix(in srgb, var(--accent) 18%, var(--surface2)); color: #4338ca; }
.url { flex: 1; min-width: 0; font-size: 0.78rem; word-break: break-all; }
.kv { border-collapse: collapse; font-size: 0.76rem; width: 100%; }
.kv td { border-top: 1px solid var(--border, #e5e7eb); padding: 0.2rem 0.4rem; vertical-align: top; text-align: left; }
.kv td:first-child { color: var(--text3); white-space: nowrap; width: 1%; }
.kv thead th { text-align: left; font-size: 0.68rem; font-weight: 600; color: var(--text3); padding: 0 0.4rem 0.1rem; border: 0; }
.kv.sources td:first-child { color: var(--text); white-space: normal; }
.kv.sources td:nth-child(2) { white-space: nowrap; }
.kv code, .facts code { font-family: var(--font-mono); font-size: 0.74rem; word-break: break-all; }
.badge.src-supplied { background: color-mix(in srgb, var(--accent) 14%, var(--surface2)); }
.badge.src-template, .badge.src-default { background: var(--surface2); }
.badge.src-empty { background: var(--surface2); color: var(--text3); }
/* A time template is case-sensitive ({{start}}): never restyled by the badge's uppercase. */
.sources .badge { text-transform: none; }
.sources .badge code { font-size: 0.95em; }
.code { margin: 0; padding: 0.5rem; border-radius: 8px; background: var(--surface2); font-family: var(--font-mono); font-size: 0.72rem; line-height: 1.45; overflow: auto; max-height: 16rem; white-space: pre-wrap; word-break: break-all; }
.code.raw { max-height: 22rem; }
.status-line { display: flex; gap: 0.7rem; align-items: center; flex-wrap: wrap; font-size: 0.8rem; color: var(--text3); }
.status { font-weight: 700; padding: 0.15rem 0.45rem; border-radius: 6px; }
.status.ok { background: var(--green-soft); color: var(--green); }
.status.fail { background: var(--red-soft); color: var(--red); }
.status-code { font-family: var(--font-mono); font-weight: 700; }
.status-code.ok { color: var(--green); }
.status-code.fail { color: var(--red); }
.fail-detail { margin: 0; font-size: 0.85rem; }
.fail-detail b { font-family: var(--font-mono); }
.facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.4rem 0.9rem; margin: 0; }
.facts > div { display: flex; flex-direction: column; gap: 0.1rem; min-width: 0; }
.facts dt { color: var(--text3); font-size: 0.74rem; }
.facts dd { margin: 0; word-break: break-all; font-size: 0.8rem; }
.subtabs { display: inline-flex; gap: 0.25rem; }
.subtab-btn { font: inherit; font-size: 0.76rem; padding: 0.25rem 0.55rem; border-radius: 999px; border: 1px solid var(--border, #d1d5db); background: var(--surface, #fff); color: var(--text3); cursor: pointer; }
.subtab-btn.active { border-color: var(--accent); color: var(--text); font-weight: 600; }
.table-scroll { max-width: 100%; overflow-x: auto; }
.preview { border-collapse: collapse; font-size: 0.74rem; }
.preview th, .preview td { border: 1px solid var(--border, #e5e7eb); padding: 0.2rem 0.4rem; text-align: left; white-space: nowrap; }
.preview th { background: var(--surface2); }
.last-failure { padding: 0.5rem 0.6rem; border-radius: 8px; border: 1px solid var(--red-border); background: var(--red-soft); font-size: 0.84rem; }
.last-failure p { margin: 0; }
.last-failure b { font-family: var(--font-mono); }
.checks, .issues { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.35rem; }
.checks li { display: flex; gap: 0.5rem; align-items: flex-start; font-size: 0.82rem; }
.dot { width: 0.55rem; height: 0.55rem; border-radius: 50%; margin-top: 0.35rem; flex: none; background: var(--border, #d1d5db); }
.checks li.ok .dot { background: var(--green); }
.checks li.fail .dot { background: var(--red); }
.checks li.fail b { color: var(--red); }
.issue { padding: 0.4rem 0.55rem; border-radius: 8px; border: 1px solid var(--red-border); background: var(--red-soft); font-size: 0.82rem; }
.issue p { margin: 0; }
.issue b { font-family: var(--font-mono); }
.issue ul { margin: 0.2rem 0 0; padding-left: 1.1rem; }
.bench-biz { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.4rem 0.9rem; align-items: start; padding: 0.6rem 0.7rem; border-radius: 10px; border: 1px dashed var(--border, #d1d5db); background: var(--surface2); }
.bench-biz > .hint { grid-column: 1 / -1; }
.bench-biz .call-result { grid-column: 1 / -1; }
.biz-text { display: flex; flex-direction: column; gap: 0.15rem; font-size: 0.85rem; }
.biz-actions { display: flex; gap: 0.45rem; flex-wrap: wrap; justify-content: flex-end; }
@media (max-width: 700px) { .bench-biz { grid-template-columns: 1fr; } .biz-actions { justify-content: flex-start; } }
.calls { grid-column: 1 / -1; }
.calls summary { cursor: pointer; font-weight: 600; }
@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }
</style>
