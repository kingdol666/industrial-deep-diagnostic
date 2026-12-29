<template>
  <!-- Create / edit one line API tool. The form speaks the tool spec
       (snake_case) the backend validates; credentials are env:VAR references
       only, so nothing secret is ever typed or stored here.
       The connection test bench sits BELOW the form, outside <form>, so Enter
       in a bench input sends a test request instead of submitting the tool. -->
  <form class="work-panel lineapi-editor" data-testid="lineapi-editor" @submit.prevent="save()">
    <header class="panel-head">
      <div>
        <p class="eyebrow">{{ $t('lines.lineapi.kicker') }}</p>
        <h3>{{ tool ? $t('lines.lineapi.edit') : $t('lines.lineapi.newTool') }}</h3>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-sm" :disabled="busy" @click="$emit('cancel')">{{ $t('lines.lineapi.editor.cancelEdit') }}</button>
        <button type="button" class="btn btn-sm" data-testid="lineapi-editor-test" @click="focusBench">{{ $t('lines.lineapi.editor.testConnection') }}</button>
        <button type="submit" class="btn btn-sm btn-primary" :disabled="busy" data-testid="lineapi-editor-save">
          {{ busy ? $t('lines.lineapi.editor.saving') : $t('lines.lineapi.editor.save') }}
        </button>
      </div>
    </header>

    <p v-if="error" class="error" role="alert" data-testid="lineapi-editor-error">{{ error }}</p>
    <p v-if="errorHint" class="hint warn">{{ errorHint }}</p>
    <ul v-if="issues.length" class="error">
      <li v-for="(issue, i) in issues" :key="i">{{ issue.path ? `${issue.path}: ` : '' }}{{ issue.message }}</li>
    </ul>

    <fieldset>
      <legend>{{ $t('lines.lineapi.editor.basics') }}</legend>
      <div class="field-grid">
        <label>{{ $t('lines.lineapi.editor.toolId') }}
          <input v-model="form.tool_id" :disabled="Boolean(tool)" maxlength="40" required data-testid="lineapi-tool-id" />
          <small class="hint">{{ $t('lines.lineapi.editor.toolIdHint') }}</small>
        </label>
        <label>{{ $t('lines.lineapi.editor.name') }}
          <input v-model="form.name" maxlength="80" required />
        </label>
        <label class="wide">{{ $t('lines.lineapi.editor.description') }}
          <textarea v-model="form.description" rows="2" maxlength="400" required></textarea>
          <small class="hint">{{ $t('lines.lineapi.editor.descriptionHint') }}</small>
        </label>
        <label class="inline">
          <input v-model="form.enabled" type="checkbox" />{{ $t('lines.lineapi.editor.enabledLabel') }}
        </label>
      </div>
    </fieldset>

    <fieldset>
      <legend>{{ $t('lines.lineapi.editor.request') }}</legend>
      <div class="field-grid">
        <label>{{ $t('lines.lineapi.editor.method') }}
          <select v-model="form.request.method">
            <option value="GET">GET</option>
            <option value="POST">POST</option>
          </select>
        </label>
        <label class="wide">{{ $t('lines.lineapi.editor.url') }}
          <input v-model="form.request.url" maxlength="500" required data-testid="lineapi-url" />
          <small class="hint">{{ $t('lines.lineapi.editor.urlHint') }}</small>
        </label>
        <label>{{ $t('lines.lineapi.editor.authType') }}
          <select v-model="form.request.auth_type">
            <option v-for="(label, value) in authTypes" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <label v-if="needsToken" class="wide">{{ $t('lines.lineapi.editor.tokenRef') }}
          <input v-model="form.request.token_ref" placeholder="env:LINE_API_TOKEN" data-testid="lineapi-token-ref" />
          <small class="hint">{{ $t('lines.lineapi.editor.tokenRefHint') }}</small>
        </label>
        <label v-if="['api_key', 'header'].includes(form.request.auth_type)">{{ $t('lines.lineapi.editor.authName') }}
          <input v-model="form.request.auth_name" maxlength="64" />
        </label>
        <label v-if="form.request.auth_type === 'api_key'">{{ $t('lines.lineapi.editor.authIn') }}
          <select v-model="form.request.auth_in">
            <option value="header">{{ $t('lines.lineapi.editor.in.header') }}</option>
            <option value="query">{{ $t('lines.lineapi.editor.in.query') }}</option>
          </select>
        </label>
        <template v-if="form.request.auth_type === 'basic'">
          <label>{{ $t('lines.lineapi.editor.usernameRef') }}<input v-model="form.request.username_ref" placeholder="env:LINE_API_USER" /></label>
          <label>{{ $t('lines.lineapi.editor.passwordRef') }}<input v-model="form.request.password_ref" placeholder="env:LINE_API_PASS" /></label>
        </template>
        <label v-if="form.request.method === 'POST'">{{ $t('lines.lineapi.editor.encoding') }}
          <select v-model="form.request.encoding">
            <option v-for="(label, value) in encodings" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
      </div>
      <div class="rows">
        <div class="rows-head">
          <b>{{ $t('lines.lineapi.editor.headers') }}</b>
          <button type="button" class="btn btn-sm" @click="form.request.headers.push({ key: '', value: '' })">
            {{ $t('lines.lineapi.editor.addHeader') }}
          </button>
        </div>
        <div v-for="(row, i) in form.request.headers" :key="`header-${i}`" class="row row-2">
          <input v-model="row.key" :placeholder="$t('lines.lineapi.editor.headerKey')" maxlength="64" />
          <input v-model="row.value" :placeholder="$t('lines.lineapi.editor.headerValue')" maxlength="300" />
          <button type="button" class="btn btn-sm" @click="form.request.headers.splice(i, 1)">×</button>
        </div>
      </div>
    </fieldset>

    <fieldset>
      <legend>{{ $t('lines.lineapi.editor.params') }}</legend>
      <div class="rows-head">
        <span class="hint">{{ $t('lines.lineapi.editor.windowHint') }}</span>
        <button type="button" class="btn btn-sm" data-testid="lineapi-add-param" @click="addParam">{{ $t('lines.lineapi.editor.addParam') }}</button>
      </div>
      <p v-if="!form.params.length" class="hint">{{ $t('lines.lineapi.editor.noParams') }}</p>
      <!-- One card per parameter. The badge is the calling standard's verdict for
           this row: what the Agent passes, what is fixed on the tool, what the
           time window fills. It follows the same rule the backend publishes. -->
      <div v-for="(row, i) in form.params" :key="`param-${i}`" class="param-row" :class="`origin-${originOf(row)}`" :data-testid="`lineapi-param-${i}`">
        <div class="param-head">
          <span class="origin-badge" :class="originOf(row)" :data-testid="`lineapi-param-origin-${i}`">{{ $t(`lines.lineapi.editor.origin.${originOf(row)}`) }}</span>
          <span class="hint">{{ $t(`lines.lineapi.editor.originHint.${originOf(row)}`) }}</span>
          <button type="button" class="btn btn-sm" :aria-label="$t('lines.lineapi.editor.removeParam')" @click="form.params.splice(i, 1)">×</button>
        </div>
        <div class="param-grid">
          <label>{{ $t('lines.lineapi.editor.paramName') }}<input v-model="row.name" maxlength="40" /></label>
          <label>{{ $t('lines.lineapi.editor.paramLabel') }}<input v-model="row.label" maxlength="60" :placeholder="$t('lines.lineapi.editor.paramLabelHint')" /></label>
          <label>{{ $t('lines.lineapi.editor.paramIn') }}
            <select v-model="row.in">
              <option v-for="(label, value) in locations" :key="value" :value="value">{{ label }}</option>
            </select>
          </label>
          <label>{{ $t('lines.lineapi.editor.paramType') }}
            <select v-model="row.type">
              <option v-for="(label, value) in types" :key="value" :value="value">{{ label }}</option>
            </select>
          </label>
          <label class="inline" :class="{ muted: originOf(row) === 'auto' }">
            <input v-model="row.required" type="checkbox" :disabled="originOf(row) === 'auto'" />{{ $t('lines.lineapi.editor.paramRequired') }}
          </label>
          <label>{{ $t('lines.lineapi.editor.paramDefault') }}<input v-model="row.default" :disabled="originOf(row) === 'auto'" /></label>
          <template v-if="row.type === 'datetime'">
            <label>{{ $t('lines.lineapi.editor.paramTemplate') }}
              <input v-model="row.template" list="lineapi-time-templates" />
              <datalist id="lineapi-time-templates">
                <option v-for="(label, value) in timeTemplates" :key="value" :value="value" v-text="label" />
              </datalist>
            </label>
            <label>{{ $t('lines.lineapi.editor.paramFormat') }}<input v-model="row.format" placeholder="YYYY-MM-DD HH:mm:ss" maxlength="40" /></label>
          </template>
          <label v-if="row.type === 'enum'">{{ $t('lines.lineapi.editor.paramOptions') }}<input v-model="row.options" /></label>
          <label v-if="['string', 'number', 'datetime'].includes(row.type)">{{ $t('lines.lineapi.editor.paramUnit') }}<input v-model="row.unit" maxlength="30" :placeholder="$t('lines.lineapi.editor.paramUnitHint')" /></label>
          <label>{{ $t('lines.lineapi.editor.paramExample') }}<input v-model="row.example" :placeholder="$t('lines.lineapi.editor.paramExampleHint')" /></label>
          <label v-if="row.type === 'string'">{{ $t('lines.lineapi.editor.paramMaxLength') }}<input v-model.number="row.max_length" type="number" min="1" max="4000" /></label>
          <label class="wide" :class="{ 'needs-desc': needsDescription(row) }">{{ $t('lines.lineapi.editor.paramDesc') }}
            <textarea v-model="row.description" rows="2" maxlength="200" :data-testid="`lineapi-param-desc-${i}`" />
          </label>
        </div>
        <p v-if="rowProblem(row)" class="hint warn" :data-testid="`lineapi-param-warning-${i}`">{{ rowProblem(row) }}</p>
      </div>
    </fieldset>

    <!-- The calling standard as the Agent will see it: tool name + the agent
         parameters; fixed and auto parameters are listed so the person knows
         the Agent never has to pass them. -->
    <fieldset class="standard" data-testid="lineapi-standard">
      <legend>{{ $t('lines.lineapi.editor.standard.title') }}</legend>
      <p class="hint">{{ $t('lines.lineapi.editor.standard.hint') }}</p>
      <div class="standard-grid">
        <section class="std-card agent">
          <b>{{ $t('lines.lineapi.editor.standard.agentTitle') }}</b>
          <ul v-if="standard.agent.length" data-testid="lineapi-standard-agent">
            <li v-for="card in standard.agent" :key="card.name">
              <code>{{ card.name }}<i v-if="card.required">*</i></code>
              <span class="meta">{{ $t(`lines.lineapi.editor.in.${card.in}`) }} · {{ $t(`lines.lineapi.editor.type.${card.type}`) }}<template v-if="card.unit"> · {{ card.unit }}</template></span>
              <span v-if="card.label" class="label">{{ card.label }}</span>
              <span class="desc" :class="{ missing: !card.description }">{{ card.description || $t('lines.lineapi.editor.standard.descMissing') }}</span>
            </li>
          </ul>
          <p v-else class="hint">{{ $t('lines.lineapi.editor.standard.noAgent') }}</p>
        </section>
        <section class="std-card fixed">
          <b>{{ $t('lines.lineapi.editor.standard.fixedTitle') }}</b>
          <template v-if="standard.fixedHeaders.length || standard.fixed.length">
            <p v-if="standard.fixedHeaders.length" class="hint">{{ $t('lines.lineapi.editor.standard.headers') }}:
              <code v-for="name in standard.fixedHeaders" :key="name" class="chip">{{ name }}</code>
            </p>
            <ul v-if="standard.fixed.length" data-testid="lineapi-standard-fixed">
              <li v-for="card in standard.fixed" :key="card.name">
                <code>{{ card.name }}</code>
                <span class="meta">{{ $t(`lines.lineapi.editor.in.${card.in}`) }} = {{ card.template !== undefined ? card.template : card.default }}</span>
              </li>
            </ul>
          </template>
          <p v-else class="hint">{{ $t('lines.lineapi.editor.standard.noFixed') }}</p>
        </section>
        <section class="std-card auto">
          <b>{{ $t('lines.lineapi.editor.standard.autoTitle') }}</b>
          <ul v-if="standard.auto.length" data-testid="lineapi-standard-auto">
            <li v-for="card in standard.auto" :key="card.name">
              <code>{{ card.name }}</code>
              <span class="meta">{{ $t(`lines.lineapi.editor.in.${card.in}`) }} ← range.{{ card.role }}</span>
            </li>
          </ul>
          <p v-else class="hint">{{ $t('lines.lineapi.editor.standard.noAuto') }}</p>
        </section>
      </div>
      <div class="call-example">
        <div class="rows-head">
          <b>{{ $t('lines.lineapi.editor.standard.callTitle') }}</b>
          <LineApiCopyButton :text="standardCallText" />
        </div>
        <pre data-testid="lineapi-standard-call">{{ standardCallText }}</pre>
      </div>
    </fieldset>

    <fieldset>
      <legend>{{ $t('lines.lineapi.editor.window') }}</legend>
      <label class="inline">
        <input v-model="form.window.enabled" type="checkbox" data-testid="lineapi-window-enabled" />
        {{ $t('lines.lineapi.editor.windowEnabled') }}
      </label>
      <div v-if="form.window.enabled" class="field-grid">
        <label>{{ $t('lines.lineapi.editor.startParam') }}
          <select v-model="form.window.start_param">
            <option value="">—</option>
            <option v-for="name in datetimeParams" :key="name" :value="name">{{ name }}</option>
          </select>
        </label>
        <label>{{ $t('lines.lineapi.editor.endParam') }}
          <select v-model="form.window.end_param">
            <option value="">—</option>
            <option v-for="name in datetimeParams" :key="name" :value="name">{{ name }}</option>
          </select>
        </label>
        <label>{{ $t('lines.lineapi.editor.defaultHours') }}
          <input v-model.number="form.window.default_hours" type="number" min="0.1" max="720" step="0.1" />
        </label>
      </div>
    </fieldset>

    <fieldset>
      <legend>{{ $t('lines.lineapi.editor.response') }}</legend>
      <div class="field-grid">
        <label>{{ $t('lines.lineapi.editor.mode') }}
          <select v-model="form.response.mode">
            <option v-for="(label, value) in modes" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <label v-if="form.response.mode === 'dataset'">{{ $t('lines.lineapi.editor.kind') }}
          <select v-model="form.response.kind">
            <option v-for="(label, value) in kinds" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <label>{{ $t('lines.lineapi.editor.encodingResp') }}
          <select v-model="form.response.encoding">
            <option v-for="(label, value) in textEncodings" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <label>{{ $t('lines.lineapi.editor.delimiter') }}
          <select v-model="form.response.delimiter">
            <option v-for="(label, value) in delimiters" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <template v-if="form.response.mode === 'dataset'">
          <label>{{ $t('lines.lineapi.editor.timeColumn') }}<input v-model="form.response.time_column" maxlength="80" data-testid="lineapi-time-column" /></label>
          <label>{{ $t('lines.lineapi.editor.timeFormat') }}<input v-model="form.response.time_format" maxlength="40" /></label>
          <label v-if="['json_records', 'auto'].includes(form.response.kind)">{{ $t('lines.lineapi.editor.recordsPath') }}<input v-model="form.response.records_path" maxlength="80" /></label>
          <label v-if="['file_url', 'auto'].includes(form.response.kind)">{{ $t('lines.lineapi.editor.urlPath') }}<input v-model="form.response.url_path" maxlength="80" /></label>
          <label>{{ $t('lines.lineapi.editor.successPath') }}<input v-model="form.response.success_path" maxlength="80" /></label>
          <label>{{ $t('lines.lineapi.editor.messagePath') }}<input v-model="form.response.message_path" maxlength="80" /></label>
        </template>
        <label>{{ $t('lines.lineapi.editor.headerRow') }}<input v-model.number="form.response.header_row" type="number" min="1" max="20" /></label>
        <label>{{ $t('lines.lineapi.editor.skipFooter') }}<input v-model.number="form.response.skip_footer_rows" type="number" min="0" max="50" /></label>
        <label>{{ $t('lines.lineapi.editor.timeoutMs') }}<input v-model.number="form.response.timeout_ms" type="number" min="500" max="120000" step="500" /></label>
        <label>{{ $t('lines.lineapi.editor.maxBytes') }}<input v-model.number="form.response.max_bytes" type="number" min="1024" max="209715200" step="1024" /></label>
      </div>
    </fieldset>

    <fieldset>
      <legend>{{ $t('lines.lineapi.editor.dataset') }}</legend>
      <div class="field-grid">
        <label>{{ $t('lines.lineapi.editor.profileLabel') }}
          <select v-model="form.dataset.profile">
            <option value="window">{{ $t('lines.lineapi.profile.window') }}</option>
            <option value="table">{{ $t('lines.lineapi.profile.table') }}</option>
          </select>
        </label>
        <label>{{ $t('lines.lineapi.editor.defaultIntent') }}
          <select v-model="form.dataset.default_intent">
            <option v-for="(label, value) in intents" :key="value" :value="value">{{ label }}</option>
          </select>
        </label>
        <label>{{ $t('lines.lineapi.editor.sampleInterval') }}<input v-model="form.dataset.sample_interval_s" type="number" min="0.001" step="0.001" /></label>
        <label>{{ $t('lines.lineapi.editor.minRows') }}<input v-model="form.dataset.min_rows" type="number" min="1" /></label>
        <label>{{ $t('lines.lineapi.editor.timezone') }}<input v-model="form.dataset.timezone" maxlength="64" /></label>
        <label>{{ $t('lines.lineapi.editor.staleAfter') }}<input v-model="form.dataset.stale_after_s" type="number" min="1" /></label>
      </div>
    </fieldset>
  </form>

  <!-- The bench tests the form's CURRENT content (saved or not); the saved tool
       (when there is one) unlocks the formal pull and the diagnosis hand-off. -->
  <LineApiBench
    ref="bench"
    :line-id="lineId"
    :spec="liveSpec"
    :tool="tool"
    :can-run="true"
    @save="save({ stay: true })"
    @pulled="$emit('pulled', $event)"
    @use-in-diagnosis="$emit('use-in-diagnosis', { lineId, sourceId: tool.tool_id, sourceRange: $event })"
  />
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../../api/index.js';
import LineApiBench from './LineApiBench.vue';
import LineApiCopyButton from './LineApiCopyButton.vue';

const props = defineProps({
  lineId: { type: String, required: true },
  /** A list-view tool to edit, or null to create. */
  tool: { type: Object, default: null },
});
const emit = defineEmits(['saved', 'cancel', 'pulled', 'use-in-diagnosis']);
const { t } = useI18n();

// Option labels come from i18n and must stay reactive across a locale switch.
const labeled = (group, values) => computed(() => Object.fromEntries(
  values.map((value) => [value, t(`lines.lineapi.editor.${group}.${value}`)]),
));
const authTypes = labeled('authTypes', ['none', 'bearer', 'api_key', 'basic', 'header']);
const locations = labeled('in', ['query', 'body', 'path', 'header']);
const types = labeled('type', ['string', 'number', 'boolean', 'datetime', 'enum']);
const encodings = labeled('encodings', ['json', 'form']);
const modes = labeled('modes', ['dataset', 'file']);
const kinds = labeled('kinds', ['auto', 'csv_file', 'json_records', 'json_columns', 'file_url']);
const textEncodings = labeled('encodingsResp', ['auto', 'utf-8', 'gbk', 'gb18030']);
const delimiters = labeled('delimiters', ['auto', ',', ';', '\\t', '|']);
// Time templates stay in the script: a literal double brace is not valid in an i18n message.
const timeTemplates = { '{{start}}': '{{start}}', '{{end}}': '{{end}}', '{{now}}': '{{now}}', '{{now-1h}}': '{{now-1h}}', '{{now-15m}}': '{{now-15m}}' };
const INTENTS = ['', 'auto', 'quick-screen', 'stability-report', 'deep-diagnosis', 'doe-analysis', 'experience-mining', 'improvement-advisory', 'optimizer-campaign'];

// `label` / `unit` / `example` / `description` are what the Agent reads when it
// has to supply this parameter; `default` / `template` make it a fixed one.
const blankParam = () => ({
  name: '', in: 'query', type: 'string', required: false, default: '', template: '', format: '', options: '',
  description: '', label: '', unit: '', example: '', max_length: '',
});

function blankForm() {
  return {
    tool_id: '', name: '', description: '', enabled: true,
    request: {
      method: 'GET', url: '', auth_type: 'none', token_ref: '', auth_name: '', auth_in: 'header',
      username_ref: '', password_ref: '', headers: [{ key: '', value: '' }], encoding: 'json',
    },
    params: [],
    window: { enabled: false, start_param: '', end_param: '', default_hours: 24 },
    response: {
      mode: 'dataset', kind: 'auto', encoding: 'auto', delimiter: 'auto', time_column: '', time_format: '',
      records_path: '', url_path: '', success_path: '', message_path: '',
      header_row: 1, skip_footer_rows: 0, timeout_ms: 30000, max_bytes: 20971520,
    },
    dataset: { profile: 'window', default_intent: '', sample_interval_s: '', min_rows: '', timezone: 'Asia/Shanghai', stale_after_s: '' },
  };
}

/** The backend's snake_case spec → form state. */
function fromSpec(spec, tool) {
  const form = blankForm();
  form.tool_id = tool.tool_id;
  form.name = tool.name || '';
  form.description = tool.description || '';
  form.enabled = tool.enabled !== false;
  const request = spec.request || {};
  form.request.method = request.method || 'GET';
  form.request.url = request.url || '';
  const auth = request.auth || { type: 'none' };
  form.request.auth_type = auth.type || 'none';
  form.request.token_ref = auth.token_ref || '';
  form.request.auth_name = auth.name || '';
  form.request.auth_in = auth.in || 'header';
  form.request.username_ref = auth.username_ref || '';
  form.request.password_ref = auth.password_ref || '';
  form.request.headers = Object.entries(request.headers || {}).map(([key, value]) => ({ key, value }));
  if (!form.request.headers.length) form.request.headers.push({ key: '', value: '' });
  form.request.encoding = request.body?.encoding || 'json';
  form.params = (spec.params || []).map((param) => ({
    name: param.name,
    in: param.in || 'query',
    type: param.type || 'string',
    required: Boolean(param.required),
    default: param.default === undefined || param.default === null ? '' : String(param.default),
    template: param.template || '',
    format: param.format || '',
    options: (param.options || []).join(', '),
    description: param.description || '',
    label: param.label || '',
    unit: param.unit || '',
    example: param.example === undefined || param.example === null ? '' : String(param.example),
    max_length: param.max_length ?? '',
  }));
  form.window = {
    enabled: Boolean(spec.time_range),
    start_param: spec.time_range?.start_param || '',
    end_param: spec.time_range?.end_param || '',
    default_hours: spec.time_range?.default_hours ?? 24,
  };
  const response = spec.response || {};
  form.response = {
    ...form.response,
    mode: response.mode || 'dataset',
    kind: response.kind || 'auto',
    encoding: response.encoding || 'auto',
    delimiter: response.delimiter || 'auto',
    time_column: response.time_column || '',
    time_format: response.time_format || '',
    records_path: response.records_path || '',
    url_path: response.url_path || '',
    success_path: response.success_path || '',
    message_path: response.message_path || '',
    header_row: response.header_row ?? 1,
    skip_footer_rows: response.skip_footer_rows ?? 0,
    timeout_ms: response.timeout_ms ?? 30000,
    max_bytes: response.max_bytes ?? 20971520,
  };
  const dataset = spec.dataset || {};
  form.dataset = {
    profile: dataset.profile || 'window',
    default_intent: dataset.default_intent || '',
    sample_interval_s: dataset.sample_interval_s ?? '',
    min_rows: dataset.min_rows ?? '',
    timezone: dataset.timezone || 'Asia/Shanghai',
    stale_after_s: dataset.stale_after_s ?? '',
  };
  return form;
}

const num = (value, fallback) => {
  const n = Number(value);
  return value === '' || value === null || value === undefined || !Number.isFinite(n) ? fallback : n;
};
const clean = (value) => String(value ?? '').trim();

/** Form state → the tool spec the backend validates. */
function toSpec(form) {
  const request = form.request;
  const tokenRef = clean(request.token_ref);
  const auth = {
    none: { type: 'none' },
    bearer: { type: 'bearer', token_ref: tokenRef },
    api_key: { type: 'api_key', name: clean(request.auth_name), in: request.auth_in, token_ref: tokenRef },
    basic: { type: 'basic', username_ref: clean(request.username_ref), password_ref: clean(request.password_ref) },
    header: { type: 'header', name: clean(request.auth_name), token_ref: tokenRef },
  }[request.auth_type];
  const built = {
    tool_id: clean(form.tool_id).toLowerCase(),
    name: clean(form.name),
    description: clean(form.description),
    enabled: form.enabled,
    request: {
      method: request.method,
      url: clean(request.url),
      auth,
      headers: Object.fromEntries(request.headers
        .filter((row) => clean(row.key))
        .map((row) => [clean(row.key), clean(row.value)])),
      ...(request.method === 'POST' ? { body: { encoding: request.encoding } } : {}),
    },
    params: form.params.filter((row) => clean(row.name)).map((row) => {
      const param = { name: clean(row.name), in: row.in, type: row.type, required: Boolean(row.required) };
      if (row.default !== '' && row.default !== null && row.default !== undefined) {
        param.default = row.type === 'number' ? Number(row.default)
          : (row.type === 'boolean' ? row.default === true || row.default === 'true' : String(row.default));
      }
      if (row.template) param.template = clean(row.template);
      if (row.format) param.format = clean(row.format);
      const options = clean(row.options).split(/[,，]/).map((option) => option.trim()).filter(Boolean);
      if (row.type === 'enum' && options.length) param.options = options;
      if (clean(row.description)) param.description = clean(row.description);
      if (clean(row.label)) param.label = clean(row.label);
      if (clean(row.unit)) param.unit = clean(row.unit);
      if (num(row.max_length, null)) param.max_length = num(row.max_length, null);
      if (row.example !== '' && row.example !== null && row.example !== undefined) {
        param.example = row.type === 'number' ? Number(row.example)
          : (row.type === 'boolean' ? row.example === true || row.example === 'true' : String(row.example));
      }
      return param;
    }),
    time_range: form.window.enabled && form.window.start_param && form.window.end_param
      ? {
        start_param: form.window.start_param,
        end_param: form.window.end_param,
        default_hours: num(form.window.default_hours, 24),
      }
      : null,
    response: {},
    dataset: {},
  };
  const response = form.response;
  const isDataset = response.mode !== 'file';
  built.response = {
    mode: response.mode,
    kind: isDataset ? response.kind : 'auto',
    encoding: response.encoding,
    delimiter: response.delimiter,
    ...(isDataset && clean(response.time_column) ? { time_column: clean(response.time_column) } : {}),
    ...(isDataset && clean(response.time_format) ? { time_format: clean(response.time_format) } : {}),
    ...(isDataset && clean(response.records_path) ? { records_path: clean(response.records_path) } : {}),
    ...(isDataset && clean(response.url_path) ? { url_path: clean(response.url_path) } : {}),
    ...(isDataset && clean(response.success_path) ? { success_path: clean(response.success_path) } : {}),
    ...(isDataset && clean(response.message_path) ? { message_path: clean(response.message_path) } : {}),
    header_row: num(response.header_row, 1),
    skip_footer_rows: num(response.skip_footer_rows, 0),
    timeout_ms: num(response.timeout_ms, 30000),
    max_bytes: num(response.max_bytes, 20971520),
  };
  const dataset = form.dataset;
  built.dataset = {
    profile: dataset.profile,
    timezone: clean(dataset.timezone) || 'Asia/Shanghai',
    ...(dataset.default_intent ? { default_intent: dataset.default_intent } : {}),
    ...(num(dataset.sample_interval_s, null) ? { sample_interval_s: num(dataset.sample_interval_s, null) } : {}),
    ...(num(dataset.min_rows, null) ? { min_rows: num(dataset.min_rows, null) } : {}),
    ...(num(dataset.stale_after_s, null) ? { stale_after_s: num(dataset.stale_after_s, null) } : {}),
  };
  return built;
}

const form = ref(blankForm());
const busy = ref(false);
const error = ref('');
const errorHint = ref('');
const issues = ref([]);

const needsToken = computed(() => ['bearer', 'api_key', 'header'].includes(form.value.request.auth_type));
const datetimeParams = computed(() => form.value.params
  .filter((row) => row.type === 'datetime' && clean(row.name))
  .map((row) => clean(row.name)));
const intents = computed(() => Object.fromEntries(INTENTS.map((value) => [
  value,
  value === '' ? t('lines.lineapi.editor.intents.none') : t(`lines.lineapi.editor.intents.${value}`),
])));

// ── the calling standard: agent / fixed / auto ──
// The same split the backend publishes (`callingStandard`): a window parameter
// is filled by the time range, a template or a default makes the value fixed,
// everything else is supplied by the Agent.

const windowNames = computed(() => {
  const window = form.value.window;
  return new Set(window.enabled && window.start_param && window.end_param ? [window.start_param, window.end_param] : []);
});
const hasValue = (value) => value !== '' && value !== null && value !== undefined;
const optionsOf = (row) => clean(row.options).split(/[,，]/).map((option) => option.trim()).filter(Boolean);

function originOf(row) {
  if (windowNames.value.has(clean(row.name))) return 'auto';
  if (clean(row.template) || hasValue(row.default)) return 'fixed';
  return 'agent';
}
// A parameter the Agent MUST supply needs a description it can act on (the
// backend refuses to save one without it).
const needsDescription = (row) => originOf(row) === 'agent' && row.required && !clean(row.description);

const pathPlaceholders = (url) => [...String(url).matchAll(/\{([A-Za-z0-9_]+)\}/g)].map((match) => match[1]);

/** The first contract problem of one parameter row, or '' — the backend's rules, told here before saving. */
function rowProblem(row) {
  const name = clean(row.name);
  if (!name) return '';
  const problem = (key) => t(`lines.lineapi.editor.problems.${key}`, { name });
  if (row.in === 'body' && form.value.request.method === 'GET') return problem('getBody');
  if (row.in === 'path' && !pathPlaceholders(form.value.request.url).includes(name)) return problem('pathPlaceholder');
  if (originOf(row) !== 'auto' && row.required && hasValue(row.default)) return problem('requiredDefault');
  if (needsDescription(row)) return problem('missingDesc');
  if (row.in === 'header' && !/^[A-Za-z0-9-]{1,64}$/.test(name)) return problem('headerName');
  if (row.type === 'enum' && !optionsOf(row).length) return problem('enumOptions');
  if (hasValue(row.example)) {
    if (row.type === 'number' && !Number.isFinite(Number(row.example))) return problem('exampleNumber');
    if (row.type === 'boolean' && ![true, false, 'true', 'false'].includes(row.example)) return problem('exampleBoolean');
    if (row.type === 'enum' && !optionsOf(row).includes(String(row.example))) return problem('exampleEnum');
  }
  return '';
}

/** The three-way split of a built spec, mirroring the backend's `callingStandard`. */
function callingStandardOf(spec) {
  const range = spec.time_range;
  const names = new Set(range ? [range.start_param, range.end_param] : []);
  const cards = spec.params.map((param) => ({
    ...param,
    origin: names.has(param.name) ? 'auto' : (param.template !== undefined || param.default !== undefined ? 'fixed' : 'agent'),
  }));
  const agent = cards.filter((card) => card.origin === 'agent');
  const auth = spec.request.auth || {};
  const fixedHeaders = [
    ...Object.keys(spec.request.headers || {}),
    ...(auth.type === 'bearer' || auth.type === 'basic' ? ['Authorization'] : []),
    ...(['api_key', 'header'].includes(auth.type) && auth.in !== 'query' && auth.name ? [auth.name] : []),
  ];
  const exampleParams = Object.fromEntries(agent.map((card) => [card.name, hasValue(card.example) ? card.example : `<${card.type}>`]));
  return {
    agent,
    fixed: cards.filter((card) => card.origin === 'fixed'),
    fixedHeaders: [...new Set(fixedHeaders)],
    auto: cards.filter((card) => card.origin === 'auto').map((card) => ({ ...card, role: card.name === range?.start_param ? 'start' : 'end' })),
    call: {
      tool: 'fetch_window',
      source_id: spec.tool_id || '<tool_id>',
      ...(agent.length ? { params: exampleParams } : {}),
      ...(range ? { range: { start: '<YYYY-MM-DD HH:mm:ss>', end: '<YYYY-MM-DD HH:mm:ss>' } } : {}),
    },
  };
}
const standard = computed(() => callingStandardOf(toSpec(form.value)));
const standardCallText = computed(() => JSON.stringify(standard.value.call, null, 2));

function addParam() {
  // A new parameter lands where the request can carry it: a POST body, else the query string.
  form.value.params.push({ ...blankParam(), in: form.value.request.method === 'POST' ? 'body' : 'query' });
}

async function load() {
  error.value = '';
  errorHint.value = '';
  issues.value = [];
  // Switching from "new" to "the tool just saved" keeps what was typed.
  const sameTool = props.tool && clean(form.value.tool_id).toLowerCase() === props.tool.tool_id;
  if (!sameTool) form.value = blankForm();
  if (!props.tool) return;
  busy.value = true;
  try {
    const detail = await api.getLineApiTool(props.lineId, props.tool.tool_id);
    form.value = fromSpec(detail.spec || {}, detail);
  } catch (err) {
    error.value = err.message || t('lines.lineapi.errors.load');
  } finally {
    busy.value = false;
  }
}

// Turning the window on with exactly two datetime parameters wires them at once.
watch(() => form.value.window.enabled, (on) => {
  if (!on || form.value.window.start_param || form.value.window.end_param) return;
  const [start, end] = datetimeParams.value;
  if (start && end) {
    form.value.window.start_param = start;
    form.value.window.end_param = end;
  }
});

// ── connection test bench ──

/** The form as the spec the engine runs — what the bench tests, live. */
const liveSpec = computed(() => toSpec(form.value));
const bench = ref(null);

function focusBench() {
  bench.value?.$el?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

/**
 * `stay` (the bench's "save" button) keeps the editor open on the saved tool,
 * so the person can go on testing → pulling → using it without losing context.
 */
async function save({ stay = false } = {}) {
  const spec = toSpec(form.value);
  if (!spec.tool_id || !spec.name || !spec.description || !spec.request.url) {
    error.value = t('lines.lineapi.editor.invalid');
    return;
  }
  // Tell the parameter problems here, row by row, before the backend refuses the whole save.
  const problems = form.value.params.map((row) => rowProblem(row)).filter(Boolean);
  if (problems.length) {
    error.value = t('lines.lineapi.editor.problems.summary', { n: problems.length, first: problems[0] });
    return;
  }
  busy.value = true;
  error.value = '';
  errorHint.value = '';
  issues.value = [];
  try {
    const saved = props.tool
      ? await api.updateLineApiTool(props.lineId, props.tool.tool_id, spec)
      : await api.createLineApiTool(props.lineId, spec);
    emit('saved', { stay, toolId: spec.tool_id, tool: saved });
  } catch (err) {
    error.value = err.message || t('lines.lineapi.errors.save');
    errorHint.value = err.hint || '';
    const details = err.details || {};
    if (Array.isArray(details.issues)) issues.value = details.issues;
    else if (details.path) issues.value = [{ path: details.path, message: '' }];
  } finally {
    busy.value = false;
  }
}

watch(() => props.tool, load, { immediate: true });
</script>

<style scoped>
.lineapi-editor { display: flex; flex-direction: column; gap: 0.9rem; border-color: #6366f166; }
.head-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
fieldset { border: 1px solid var(--border, #e5e7eb); border-radius: 10px; padding: 0.7rem 0.8rem 0.8rem; margin: 0; display: flex; flex-direction: column; gap: 0.6rem; }
legend { font-size: 0.8rem; font-weight: 700; padding: 0 0.3rem; color: #4338ca; }
.field-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0.6rem; }
.field-grid label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.83rem; font-weight: 600; min-width: 0; }
.field-grid label.wide { grid-column: 1 / -1; }
label.inline { flex-direction: row; align-items: center; gap: 0.4rem; display: inline-flex; }
input, select, textarea {
  font: inherit; font-weight: 400; padding: 0.4rem 0.5rem; border-radius: 8px;
  border: 1px solid var(--border, #d1d5db); background: var(--surface, #fff); min-width: 0;
}
input:disabled { background: var(--surface2); color: var(--text3); }
input[type="checkbox"] { width: 1rem; height: 1rem; padding: 0; }
textarea { resize: vertical; }
.hint { color: var(--text3); font-size: 0.76rem; margin: 0; font-weight: 400; }
.hint.warn { color: var(--accent-bright); }
.rows { display: flex; flex-direction: column; gap: 0.35rem; }
.rows-head { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; font-size: 0.83rem; }
.row-2 { display: grid; grid-template-columns: 1fr 2fr auto; gap: 0.35rem; }
.param-row { display: flex; flex-direction: column; gap: 0.3rem; padding: 0.5rem; border-radius: 8px; background: var(--surface2); border: 1px dashed var(--border, #d1d5db); border-left-width: 3px; }
.param-row.origin-agent { border-left-color: #6366f1; }
.param-row.origin-fixed { border-left-color: #64748b; }
.param-row.origin-auto { border-left-color: #0284c7; }
.param-head { display: flex; align-items: center; gap: 0.5rem; }
.param-head .hint { flex: 1; }
.param-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.4rem; align-items: end; }
.param-grid label { display: flex; flex-direction: column; gap: 0.2rem; font-size: 0.74rem; font-weight: 600; min-width: 0; }
.param-grid label.wide { grid-column: 1 / -1; }
.param-grid label.muted { opacity: 0.55; }
.param-grid label.needs-desc textarea { border-color: var(--accent-bright); }
.param-grid textarea { resize: vertical; }
.origin-badge { font-size: 0.7rem; font-weight: 700; padding: 0.1rem 0.5rem; border-radius: 999px; color: #fff; white-space: nowrap; }
.origin-badge.agent { background: #6366f1; }
.origin-badge.fixed { background: #64748b; }
.origin-badge.auto { background: #0284c7; }
.standard-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.6rem; }
.std-card { border: 1px solid var(--border, #e5e7eb); border-radius: 8px; padding: 0.5rem 0.6rem; font-size: 0.8rem; display: flex; flex-direction: column; gap: 0.35rem; background: var(--surface, #fff); }
.std-card ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.45rem; }
.std-card li { display: flex; flex-direction: column; gap: 0.1rem; }
.std-card code { font-size: 0.78rem; }
.std-card code i { color: var(--red); font-style: normal; }
.std-card code.chip { margin-right: 0.3rem; }
.std-card .meta, .std-card .desc { color: var(--text3); font-size: 0.74rem; }
.std-card .label { font-size: 0.76rem; }
.std-card .desc.missing { color: var(--accent-bright); }
.call-example { margin-top: 0.2rem; }
.call-example pre { margin: 0.3rem 0 0; padding: 0.5rem 0.6rem; border-radius: 8px; background: var(--surface2); font-size: 0.74rem; overflow: auto; max-height: 220px; }
.error { color: var(--red); font-size: 0.85rem; margin: 0; }
</style>
