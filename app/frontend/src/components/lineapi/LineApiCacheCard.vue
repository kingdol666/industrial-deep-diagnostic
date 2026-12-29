<template>
  <!-- Pulled data is a cache: age-based cleanup, protected while a live run
       still references it. "Run cleanup" is enabled only after a preview. -->
  <section class="work-panel lineapi-cache" data-testid="lineapi-cache">
    <header class="panel-head">
      <div>
        <p class="eyebrow">{{ $t('lines.lineapi.kicker') }}</p>
        <h3>{{ $t('lines.lineapi.cache.title') }}</h3>
        <p class="hint">{{ $t('lines.lineapi.cache.hint') }}</p>
      </div>
      <button type="button" class="btn btn-sm" :disabled="busy" @click="load">{{ $t('common.refresh') }}</button>
    </header>

    <p v-if="error" class="error" role="alert">{{ error }}</p>

    <div v-if="summary" class="cache-stats" data-testid="lineapi-cache-stats">
      <div class="stat"><b>{{ formatBytes(summary.total.bytes) }}</b><span>{{ $t('lines.lineapi.cache.files', { n: summary.total.files }) }}</span></div>
      <div class="stat" :class="{ warn: summary.total.stale_files }">
        <b>{{ formatBytes(summary.total.stale_bytes) }}</b><span>{{ $t('lines.lineapi.cache.stale', { n: summary.total.stale_files }) }}</span>
      </div>
      <div class="stat">
        <b>{{ summary.policy.window_retention_days > 0 ? summary.policy.window_retention_days : '—' }}</b>
        <span>{{ summary.policy.window_retention_days > 0 ? $t('lines.lineapi.cache.retentionDays') : $t('lines.lineapi.cache.autoOff') }}</span>
      </div>
      <div class="stat"><b>{{ summary.policy.raw_retention }}</b><span>{{ $t('lines.lineapi.cache.rawRetention') }}</span></div>
    </div>

    <table v-if="summary?.items.length" class="cache-table">
      <thead>
        <tr>
          <th>{{ $t('lines.lineapi.cache.folder') }}</th>
          <th>{{ $t('lines.lineapi.cache.filesCol') }}</th>
          <th>{{ $t('lines.lineapi.result.bytes') }}</th>
          <th>{{ $t('lines.lineapi.cache.staleCol') }}</th>
          <th>{{ $t('lines.lineapi.cache.newest') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="item in summary.items" :key="item.folder">
          <td><code>{{ item.folder }}</code></td>
          <td>{{ item.files }}</td>
          <td>{{ formatBytes(item.bytes) }}</td>
          <td :class="{ warn: item.stale_files }">{{ item.stale_files }}</td>
          <td>{{ formatTime(item.newest) }}</td>
        </tr>
      </tbody>
    </table>
    <p v-else-if="summary" class="hint">{{ $t('lines.lineapi.cache.none') }}</p>

    <div v-if="canManage" class="cache-actions">
      <label>{{ $t('lines.lineapi.cache.beforeDays') }}
        <input v-model="beforeDays" type="number" min="0" max="3650" step="1" data-testid="lineapi-cache-before-days" />
      </label>
      <button type="button" class="btn btn-sm" :disabled="busy || !summary" data-testid="lineapi-cache-preview" @click="sweep(true)">
        {{ $t('lines.lineapi.cache.preview') }}
      </button>
      <button type="button" class="btn btn-sm btn-danger" :disabled="busy || !planned" data-testid="lineapi-cache-sweep" @click="sweep(false)">
        {{ $t('lines.lineapi.cache.sweep') }}
      </button>
    </div>
    <p v-if="plan" class="notice" role="status" data-testid="lineapi-cache-plan">
      <template v-if="plan.removed_files">
        {{ $t('lines.lineapi.cache.plan', { files: plan.removed_files, bytes: formatBytes(plan.removed_bytes) }) }}<template v-if="plan.kept_live">{{ $t('lines.lineapi.cache.planKept', { n: plan.kept_live }) }}</template>
      </template>
      <template v-else>{{ $t('lines.lineapi.cache.planEmpty') }}</template>
    </p>
    <p v-if="done" class="notice" role="status" data-testid="lineapi-cache-done">
      {{ $t('lines.lineapi.cache.done', { files: done.removed_files, bytes: formatBytes(done.removed_bytes), raw: done.raw_removed }) }}
    </p>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { parseTimestamp } from '../../utils/time.js';
import { api } from '../../api/index.js';

const props = defineProps({
  lineId: { type: String, required: true },
  canManage: { type: Boolean, default: false },
  /** Bumped by the parent after a pull, so the usage reflects the new dataset. */
  refreshKey: { type: Number, default: 0 },
});
const emit = defineEmits(['changed']);
const { t, locale } = useI18n();

const summary = ref(null);
const busy = ref(false);
const error = ref('');
const beforeDays = ref('');
const plan = ref(null);
const done = ref('');

// Destructive step follows a preview: the button unlocks only for a plan that removes something.
const planned = computed(() => plan.value?.dry_run === true && plan.value.removed_files > 0);

async function load() {
  busy.value = true;
  error.value = '';
  try {
    summary.value = await api.getLineApiCache(props.lineId);
  } catch (err) {
    error.value = err.message || t('lines.lineapi.cache.loadError');
  } finally {
    busy.value = false;
  }
}

async function sweep(dryRun) {
  if (!dryRun && !window.confirm(t('lines.lineapi.cache.confirm'))) return;
  const days = Number(beforeDays.value);
  if (beforeDays.value !== '' && (!Number.isInteger(days) || days < 0 || days > 3650)) return;
  busy.value = true;
  error.value = '';
  try {
    const out = await api.sweepLineApiCache(props.lineId, {
      ...(beforeDays.value === '' ? {} : { before_days: days }),
      dry_run: dryRun,
    });
    if (dryRun) {
      plan.value = out;
      done.value = '';
    } else {
      done.value = out;
      plan.value = null;
      await load();
      emit('changed', out);
    }
  } catch (err) {
    error.value = `${err.message || t('lines.lineapi.errors.action')}${err.hint ? ` — ${err.hint}` : ''}`;
  } finally {
    busy.value = false;
  }
}

function formatTime(iso) {
  if (!iso) return '—';
  const d = parseTimestamp(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(locale.value);
}

function formatBytes(n) {
  const value = Number(n);
  if (!Number.isFinite(value)) return String(n ?? 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

watch(() => [props.lineId, props.refreshKey], load, { immediate: true });
</script>

<style scoped>
.lineapi-cache { display: flex; flex-direction: column; gap: 0.8rem; }
.hint { color: var(--text3); font-size: 0.82rem; margin: 0; }
.cache-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.6rem; }
.cache-stats .stat { display: flex; flex-direction: column; gap: 0.1rem; padding: 0.55rem 0.7rem; border-radius: 10px; border: 1px solid var(--border, #e5e7eb); background: var(--surface2); }
.cache-stats b { font-size: 1.05rem; }
.cache-stats span { color: var(--text3); font-size: 0.76rem; }
.cache-stats .warn { border-color: var(--border-accent); background: var(--accent-soft); }
.cache-table { border-collapse: collapse; font-size: 0.8rem; }
.cache-table th, .cache-table td { border: 1px solid var(--border, #e5e7eb); padding: 0.3rem 0.5rem; text-align: left; }
.cache-table td.warn { color: var(--accent-bright); font-weight: 600; }
.cache-table code { font-size: 0.74rem; word-break: break-all; }
.cache-actions { display: flex; gap: 0.5rem; align-items: flex-end; flex-wrap: wrap; font-size: 0.83rem; }
.cache-actions label { display: flex; flex-direction: column; gap: 0.2rem; font-weight: 600; }
.cache-actions input { font: inherit; font-weight: 400; width: 9rem; padding: 0.4rem 0.5rem; border-radius: 8px; border: 1px solid var(--border, #d1d5db); background: var(--surface, #fff); }
.notice { color: var(--green); font-size: 0.85rem; margin: 0; }
.error { color: var(--red); font-size: 0.85rem; margin: 0; }
</style>
