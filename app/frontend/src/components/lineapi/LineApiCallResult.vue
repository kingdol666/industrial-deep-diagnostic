<template>
  <!-- One call's outcome: the engine envelope on success, or the typed failure
       (code / message / hint / retryable) that tells a person how to correct it. -->
  <div class="call-result" :class="result?.ok ? 'ok' : 'fail'" data-testid="lineapi-call-result">
    <template v-if="!result.ok">
      <p class="result-head" data-testid="lineapi-call-failure"><b>{{ result.code || 'LINE_API_ERROR' }}</b> {{ result.message }}</p>
      <p v-if="result.hint" class="hint">{{ lineApiHint(result) }}</p>
      <p class="hint">{{ result.retryable ? $t('lines.lineapi.result.retryable') : $t('lines.lineapi.result.notRetryable') }}</p>
      <details v-if="hasDetails">
        <summary class="hint">{{ $t('lines.lineapi.result.details') }}</summary>
        <pre>{{ JSON.stringify(result.details, null, 2) }}</pre>
      </details>
    </template>

    <template v-else-if="result.empty">
      <p class="result-head">{{ $t('lines.lineapi.result.empty') }}</p>
    </template>

    <template v-else>
      <p class="result-head">{{ $t('lines.lineapi.result.ok') }}<span v-if="result.in_run"> · {{ $t('lines.lineapi.result.inRun') }}</span></p>
      <dl class="result-grid">
        <div v-if="result.rows !== null && result.rows !== undefined">
          <dt>{{ $t('lines.lineapi.result.rows') }}</dt><dd>{{ result.rows }}</dd>
        </div>
        <div v-if="result.columns">
          <dt>{{ $t('lines.lineapi.result.columns') }}</dt><dd>{{ result.columns }}</dd>
        </div>
        <div v-if="result.bytes !== null && result.bytes !== undefined">
          <dt>{{ $t('lines.lineapi.result.bytes') }}</dt><dd>{{ formatBytes(result.bytes) }}</dd>
        </div>
        <div v-if="result.file_type">
          <dt>{{ $t('lines.lineapi.result.fileType') }}</dt><dd>{{ result.file_type }}</dd>
        </div>
        <div v-if="result.kind">
          <dt>{{ $t('lines.lineapi.result.detected') }}</dt>
          <dd>{{ result.kind }}<template v-if="result.encoding"> · {{ result.encoding }}</template><template v-if="result.delimiter"> · {{ result.delimiter }}</template></dd>
        </div>
        <div v-if="result.time_range">
          <dt>{{ $t('lines.lineapi.result.timeRange') }}</dt>
          <dd>{{ result.time_range.start }} → {{ result.time_range.end }}</dd>
        </div>
        <div v-if="result.data_path" class="wide">
          <dt>{{ $t('lines.lineapi.result.dataPath') }}</dt>
          <dd><code>{{ result.data_path }}</code></dd>
        </div>
      </dl>
      <p v-if="result.warnings?.length" class="hint warn">⚠ {{ result.warnings.join(' · ') }}</p>
      <table v-if="tableRows.length" class="preview">
        <thead>
          <tr><th v-for="(col, i) in tableColumns" :key="i">{{ col }}</th></tr>
        </thead>
        <tbody>
          <tr v-for="(row, r) in tableRows" :key="r">
            <td v-for="(cell, c) in row" :key="c">{{ cell }}</td>
          </tr>
        </tbody>
      </table>
      <p v-else-if="columnNames.length" class="hint">{{ $t('lines.lineapi.result.columns') }}: {{ columnNames.join(', ') }}</p>
    </template>
  </div>
</template>

<script setup>
import { computed } from 'vue';
import { lineApiHint } from '../../api/index.js';

const props = defineProps({
  /** The engine envelope (`ok: true`) or a failure envelope (`ok: false`). */
  result: { type: Object, required: true },
});

const hasDetails = computed(() => Boolean(props.result?.details)
  && typeof props.result.details === 'object' && Object.keys(props.result.details).length > 0);
// A test call returns a short preview; a formal pull only names the columns.
const tableColumns = computed(() => props.result?.preview?.columns ?? []);
const tableRows = computed(() => props.result?.preview?.rows ?? []);
const columnNames = computed(() => props.result?.column_names ?? []);

function formatBytes(n) {
  const value = Number(n);
  if (!Number.isFinite(value)) return String(n);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
</script>

<style scoped>
.call-result { display: flex; flex-direction: column; gap: 0.45rem; padding: 0.7rem 0.8rem; border-radius: 10px; border: 1px solid var(--border, #e5e7eb); background: var(--surface2); font-size: 0.85rem; }
.call-result.ok { border-color: var(--green-border); background: var(--green-soft); }
.call-result.fail { border-color: var(--red-border); background: var(--red-soft); }
.result-head { margin: 0; }
.result-head b { font-family: var(--font-mono); }
.result-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 0.5rem 0.9rem; margin: 0; }
.result-grid > div { display: flex; flex-direction: column; gap: 0.1rem; min-width: 0; }
.result-grid .wide { grid-column: 1 / -1; }
.result-grid dt { color: var(--text3); font-size: 0.74rem; }
.result-grid dd { margin: 0; word-break: break-all; }
.hint { color: var(--text3); font-size: 0.8rem; margin: 0; }
.hint.warn { color: var(--accent-bright); }
details pre { margin: 0.3rem 0 0; padding: 0.5rem; border-radius: 8px; background: var(--surface, #fff); font-size: 0.75rem; overflow: auto; max-height: 14rem; }
.preview { border-collapse: collapse; font-size: 0.75rem; background: var(--surface, #fff); }
.preview th, .preview td { border: 1px solid var(--border, #e5e7eb); padding: 0.2rem 0.4rem; text-align: left; white-space: nowrap; }
</style>
