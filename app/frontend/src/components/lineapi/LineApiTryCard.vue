<template>
  <!-- Quick test of a SAVED tool from the list page: the same connection test
       bench the editor embeds, acting on the stored definition. The detail view
       is loaded for its `spec` (the tool's time zone, shown at the window
       inputs); until it arrives the list view already renders. -->
  <section class="work-panel lineapi-try" data-testid="lineapi-try">
    <header class="panel-head">
      <div>
        <p class="eyebrow">{{ $t('lines.lineapi.kicker') }}</p>
        <h3>{{ $t('lines.lineapi.tryTitle', { name: tool.name }) }}</h3>
        <p class="hint">{{ $t('lines.lineapi.tryHint') }}</p>
      </div>
      <button type="button" class="btn btn-sm" @click="$emit('close')">{{ $t('common.close') }}</button>
    </header>

    <LineApiBench
      :line-id="lineId"
      :tool="detail || tool"
      :can-run="canRun"
      @pulled="$emit('pulled', $event)"
      @use-in-diagnosis="$emit('use-in-diagnosis', { lineId, sourceId: tool.tool_id, sourceRange: $event })"
    />
  </section>
</template>

<script setup>
import { ref, watch } from 'vue';
import { api } from '../../api/index.js';
import LineApiBench from './LineApiBench.vue';

const props = defineProps({
  lineId: { type: String, required: true },
  tool: { type: Object, required: true },
  canManage: { type: Boolean, default: false },
  canRun: { type: Boolean, default: false },
});
const emit = defineEmits(['close', 'pulled', 'use-in-diagnosis']);

const detail = ref(null);
async function load() {
  detail.value = null;
  try {
    detail.value = await api.getLineApiTool(props.lineId, props.tool.tool_id);
  } catch { /* the list view is enough to test; only the time-zone hint is missing */ }
}

watch(() => props.tool?.tool_id, load, { immediate: true });
</script>

<style scoped>
.lineapi-try { display: flex; flex-direction: column; gap: 0.8rem; }
.lineapi-try :deep(.lineapi-bench) { border-color: var(--border, #e5e7eb); }
.hint { color: var(--text3); font-size: 0.8rem; margin: 0.15rem 0 0; }
</style>
