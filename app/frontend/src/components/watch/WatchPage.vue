<template>
  <div class="watch-page" data-testid="watch-page">
    <aside class="watch-lines">
      <header class="panel-head">
        <div>
          <p class="eyebrow">{{ $t('lines.watch.kicker') }}</p>
          <h2>{{ $t('lines.watch.title') }}</h2>
        </div>
        <button type="button" class="btn btn-sm" :disabled="loading" @click="load">{{ $t('common.refresh') }}</button>
      </header>
      <p v-if="error" class="error" role="alert">{{ error }}</p>
      <p v-else-if="!lines.length" class="hint">{{ $t('lines.watch.pageEmpty') }}</p>
      <ul class="watch-line-list">
        <li v-for="line in lines" :key="line.line_id">
          <button
            type="button"
            :class="{ active: lineId === line.line_id }"
            :data-testid="`watch-line-${line.line_id}`"
            @click="lineId = line.line_id"
          >
            <span><strong>{{ line.name }}</strong><small v-if="line.member_role">{{ $t(`lines.rights.${line.member_role}`) }}</small></span>
            <code>{{ line.line_id }}</code>
          </button>
        </li>
      </ul>
    </aside>
    <div class="watch-body">
      <WatchPanel v-if="lineId" :key="lineId" :line-id="lineId" :line-name="selectedLine?.name || ''" :can-manage="canManage" />
      <p v-else class="hint">{{ $t('lines.watch.selectLine') }}</p>
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../../api/index.js';
import WatchPanel from './WatchPanel.vue';

const { t } = useI18n();
const lines = ref([]);
const lineId = ref('');
const loading = ref(false);
const error = ref('');

const selectedLine = computed(() => lines.value.find((l) => l.line_id === lineId.value));
const canManage = computed(() => !!selectedLine.value && !['read', 'run'].includes(selectedLine.value.member_role));

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const result = await api.listProductionLines();
    lines.value = Array.isArray(result) ? result : result.items ?? result.lines ?? [];
    if (!selectedLine.value) lineId.value = lines.value[0]?.line_id || '';
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.load');
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.watch-page { display: grid; grid-template-columns: 280px minmax(0, 1fr); gap: 1rem; align-items: start; }
.watch-lines { display: flex; flex-direction: column; gap: 0.5rem; padding: 0.8rem; border: 1px solid var(--border-strong); border-radius: 12px; background: var(--surface); color: var(--text); }
.watch-line-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.35rem; }
.watch-line-list button {
  width: 100%; display: flex; flex-direction: column; gap: 0.15rem; text-align: left;
  padding: 0.45rem 0.55rem; border-radius: 8px; border: 1px solid var(--border);
  background: var(--surface2); color: var(--text); cursor: pointer; font: inherit;
}
.watch-line-list button:hover { border-color: var(--border-strong); }
.watch-line-list button.active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 14%, var(--surface2)); color: var(--text); }
.watch-line-list small { color: var(--text3); margin-left: 0.35rem; }
.watch-line-list code { font-size: 0.68rem; color: var(--text3); }
.watch-body { min-width: 0; }
.hint { color: var(--text3); font-size: 0.85rem; }
.error { color: var(--red); font-size: 0.85rem; }
@media (max-width: 900px) { .watch-page { grid-template-columns: 1fr; } }
</style>
