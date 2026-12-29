<template>
  <dialog ref="viewer" open class="report-viewport" :aria-label="title" @cancel.prevent="resize(false)">
    <div class="frame-tools">
      <span :title="title">{{ title }}</span>
      <button class="btn btn-sm" :disabled="!page" @click="download">{{ $t('report.downloadHtml') }}</button>
      <button class="btn btn-sm" :aria-pressed="expanded" @click="resize(!expanded)">
        {{ expanded ? $t('report.collapse') : $t('report.expand') }}
      </button>
    </div>
    <p v-if="failed" role="alert">
      {{ $t('report.loadError') }}
      <button class="btn btn-sm" @click="attempt++">{{ $t('report.refresh') }}</button>
    </p>
    <p v-else-if="!page" role="status">{{ $t('report.loadingHtml') }}</p>
    <p v-if="missing" role="status">{{ $t('report.imageMissing') }} ({{ missing }})</p>
    <iframe
      v-if="page"
      :srcdoc="page"
      data-testid="report-html-frame"
      class="report-html-frame"
      sandbox="allow-scripts allow-modals"
      referrerpolicy="no-referrer"
      :title="title"
    ></iframe>
  </dialog>
</template>

<script setup>
import { ref, watch } from 'vue';
import { loadReportDocument } from '../../utils/reportDocument.js';

const props = defineProps({
  run: { type: String, required: true },
  path: { type: String, required: true },
  url: { type: String, required: true },
  title: { type: String, required: true },
});

const page = ref('');
const missing = ref(0);
const attempt = ref(0);
const failed = ref(false);
const viewer = ref(null);
const expanded = ref(false);

watch(() => [props.url, props.path, props.run, attempt.value], async (_, previous, onCleanup) => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  page.value = '';
  failed.value = false;
  missing.value = 0;
  try {
    const result = await loadReportDocument(props.url, props.run, props.path, controller.signal);
    if (!controller.signal.aborted) {
      page.value = result.html;
      missing.value = result.missing;
    }
  } catch {
    if (!controller.signal.aborted) failed.value = true;
  }
}, { immediate: true });

function resize(full) {
  viewer.value.close();
  if (full) viewer.value.showModal();
  else viewer.value.show();
  expanded.value = full;
}

function download() {
  const href = URL.createObjectURL(new Blob([page.value], { type: 'text/html;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = props.run + '-' + props.path.split('/').pop();
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
</script>

<style scoped>
.report-viewport {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: 100%;
  margin: 0;
  padding: 0;
  background: var(--surface-strong);
  color: var(--text);
  border-radius: var(--radius);
  border: 1px solid var(--border);
}
.report-viewport:modal {
  position: fixed;
  inset: 0;
  width: 100vw;
  max-width: none;
  max-height: none;
  height: 100dvh;
  border-radius: 0;
}
.frame-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px;
  flex-wrap: wrap;
}
.frame-tools span {
  flex: 1 1 120px;
  overflow: hidden;
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
}
.report-html-frame {
  width: 100%;
  height: clamp(430px, 78dvh, 1200px);
  border: none;
  border-top: 1px solid var(--border);
  background: white;
}
.report-viewport:modal .report-html-frame { min-height: 0; flex: 1 1 auto; }
.report-viewport p { padding: 18px; margin: 0; color: var(--text2); }
</style>
