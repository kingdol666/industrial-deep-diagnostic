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
import { api } from '../../api/index.js';
import WatchPanel from './WatchPanel.vue';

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
    error.value = err.message || 'load failed';
  } finally {
    loading.value = false;
  }
}

onMounted(load);
</script>

<style scoped>
.watch-page { display: grid; grid-template-columns: 280px minmax(0, 1fr); gap: 1rem; align-items: start; }
.watch-lines { display: flex; flex-direction: column; gap: 0.5rem; padding: 0.8rem; border: 1px solid var(--border, #e5e7eb); border-radius: 12px; background: var(--surface, #fff); }
.watch-line-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.35rem; }
.watch-line-list button {
  width: 100%; display: flex; flex-direction: column; gap: 0.15rem; text-align: left;
  padding: 0.45rem 0.55rem; border-radius: 8px; border: 1px solid var(--border, #e5e7eb);
  background: var(--surface-2, #f8fafc); cursor: pointer; font: inherit;
}
.watch-line-list button.active { border-color: #6366f1; background: #eef2ff; }
.watch-line-list small { color: var(--muted, #6b7280); margin-left: 0.35rem; }
.watch-line-list code { font-size: 0.68rem; color: var(--muted, #6b7280); }
.watch-body { min-width: 0; }
.hint { color: var(--muted, #6b7280); font-size: 0.85rem; }
.error { color: #b91c1c; font-size: 0.85rem; }
@media (max-width: 900px) { .watch-page { grid-template-columns: 1fr; } }
</style>
