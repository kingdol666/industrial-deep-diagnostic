<template>
  <div v-if="items.length" class="watch-strip" data-testid="watch-overview-strip">
    <strong>{{ $t('watch.strip.title') }}</strong>
    <button
      v-for="item in items"
      :key="item.line_id"
      type="button"
      class="chip"
      :class="{ armed: item.armed && !item.auto_paused, paused: item.auto_paused || (item.enabled && !item.armed), off: !item.enabled }"
      :title="item.name"
      @click="$emit('go-lines')"
    >
      <span class="dot"></span>
      {{ item.name }}
      <small v-if="item.incidents.active">{{ $t('watch.strip.active', { n: item.incidents.active }) }}</small>
      <small v-else-if="item.auto_paused">⏸</small>
    </button>
  </div>
</template>

<script setup>
import { onMounted, ref } from 'vue';
import { api } from '../../api/index.js';

defineEmits(['go-lines']);
const items = ref([]);

onMounted(async () => {
  try {
    const result = await api.getWatchSummary();
    items.value = result.items ?? [];
  } catch {
    items.value = [];
  }
});
</script>

<style scoped>
.watch-strip {
  display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap;
  padding: 0.45rem 0.7rem; border-bottom: 1px solid var(--border);
  font-size: 0.78rem; background: var(--surface);
}
.chip {
  display: inline-flex; gap: 0.35rem; align-items: center; font: inherit; cursor: pointer;
  padding: 0.15rem 0.55rem; border-radius: 999px; border: 1px solid var(--border);
  background: var(--surface2); color: var(--text);
}
.chip small { color: var(--text3); }
.chip .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--text3); }
.chip.armed .dot { background: var(--green); }
.chip.paused .dot { background: var(--accent); }
.chip.off .dot { background: var(--text3); }
</style>
