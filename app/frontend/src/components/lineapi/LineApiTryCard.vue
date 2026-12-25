<template>
  <!-- Test call (real request, lands nothing) and formal pull for one tool.
       Parameters are generated from the tool's declared parameter list; the
       window start/end parameters are filled by the engine from `range`. -->
  <section class="work-panel lineapi-try" data-testid="lineapi-try">
    <header class="panel-head">
      <div>
        <p class="eyebrow">{{ $t('lines.lineapi.kicker') }}</p>
        <h3>{{ $t('lines.lineapi.tryTitle', { name: tool.name }) }}</h3>
        <p class="hint">{{ $t('lines.lineapi.tryHint') }}</p>
      </div>
      <button type="button" class="btn btn-sm" :disabled="busy" @click="$emit('close')">{{ $t('common.close') }}</button>
    </header>

    <div class="try-form">
      <div class="field-grid">
        <label v-if="tool.time_range">
          {{ $t('lines.lineapi.rangeHours') }}
          <input v-model.number="rangeHours" type="number" min="0.1" max="720" step="0.1" :placeholder="String(tool.time_range.default_hours)" data-testid="lineapi-range-hours" />
        </label>
        <label v-for="param in extraParams" :key="param.name">
          <span class="param-name">{{ param.name }}<em v-if="param.required"> *</em>
            <small class="hint">{{ $t(`lines.lineapi.editor.type.${param.type}`) }} · {{ $t(`lines.lineapi.editor.in.${param.in}`) }}{{ param.description ? ` · ${param.description}` : '' }}</small>
          </span>
          <select v-if="param.options?.length" v-model="values[param.name]">
            <option value="">—</option>
            <option v-for="option in param.options" :key="option" :value="option">{{ option }}</option>
          </select>
          <input v-else-if="param.type === 'boolean'" v-model="values[param.name]" type="checkbox" />
          <input v-else v-model="values[param.name]" :type="param.type === 'number' ? 'number' : 'text'" :data-testid="`lineapi-param-${param.name}`" />
        </label>
      </div>
      <p v-if="!extraParams.length" class="hint">{{ tool.time_range ? $t('lines.lineapi.windowParams') : $t('lines.lineapi.noParams') }}</p>
      <div class="try-actions">
        <button v-if="canManage" type="button" class="btn btn-primary" :disabled="busy" data-testid="lineapi-test" @click="run('test')">
          {{ $t('lines.lineapi.test') }}
        </button>
        <button type="button" class="btn" :disabled="busy" data-testid="lineapi-pull" @click="run('pull')">
          {{ $t('lines.lineapi.pull') }}
        </button>
      </div>
    </div>

    <LineApiCallResult v-if="result" :result="result" />
  </section>
</template>

<script setup>
import { computed, reactive, ref } from 'vue';
import { api } from '../../api/index.js';
import LineApiCallResult from './LineApiCallResult.vue';

const props = defineProps({
  lineId: { type: String, required: true },
  tool: { type: Object, required: true },
  canManage: { type: Boolean, default: false },
});
const emit = defineEmits(['close', 'pulled']);

const windowParams = computed(() => new Set(
  props.tool.time_range ? [props.tool.time_range.start_param, props.tool.time_range.end_param] : [],
));
const extraParams = computed(() => (props.tool.params || []).filter((param) => !windowParams.value.has(param.name)));

const values = reactive({});
for (const param of props.tool.params || []) values[param.name] = param.default ?? '';
const rangeHours = ref('');
const busy = ref(false);
const result = ref(null);

/** Only what the caller filled in; the engine supplies every default. */
function payload() {
  const params = {};
  for (const param of extraParams.value) {
    const raw = values[param.name];
    if (raw === '' || raw === null || raw === undefined) continue;
    params[param.name] = param.type === 'number' ? Number(raw) : (param.type === 'boolean' ? Boolean(raw) : raw);
  }
  const hours = Number(rangeHours.value);
  return {
    params: Object.keys(params).length ? params : undefined,
    range: rangeHours.value !== '' && Number.isFinite(hours) && hours > 0 ? { hours } : undefined,
  };
}

async function run(kind) {
  busy.value = true;
  result.value = null;
  try {
    if (kind === 'test') {
      result.value = await api.testLineApiTool(props.lineId, props.tool.tool_id, payload());
    } else {
      result.value = await api.pullLineApiTool(props.lineId, props.tool.tool_id, payload());
      if (result.value?.ok) emit('pulled', result.value);
    }
  } catch (err) {
    // A refused pull arrives as an HTTP error; show it in the same shape as a failure envelope.
    result.value = {
      ok: false, code: err.code || 'LINE_API_ERROR', message: err.message,
      hint: err.hint, retryable: err.retryable === true, details: err.details,
    };
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.lineapi-try { display: flex; flex-direction: column; gap: 0.8rem; border-color: var(--border-accent); }
.hint { color: var(--text3); font-size: 0.8rem; margin: 0.15rem 0 0; }
.try-form { display: flex; flex-direction: column; gap: 0.6rem; }
.try-form label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.85rem; font-weight: 600; }
.try-form input[type="number"], .try-form input[type="text"], .try-form select {
  font: inherit; font-weight: 400; padding: 0.45rem 0.55rem; border-radius: 8px;
  border: 1px solid var(--border, #d1d5db); background: var(--surface, #fff);
}
.try-form input[type="checkbox"] { width: 1rem; height: 1rem; }
.param-name em { color: var(--red); font-style: normal; }
.field-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 0.6rem; }
.try-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
</style>
