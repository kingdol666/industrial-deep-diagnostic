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
      ref="frame"
      @load="syncViewport"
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
const frame = ref(null);
let downloadHtml = '';
const missing = ref(0);
const attempt = ref(0);
const failed = ref(false);
const viewer = ref(null);
const expanded = ref(false);

// On mixed-DPI displays a sandboxed renderer can report its viewport in
// physical pixels even when its host uses CSS pixels. Constrain just the
// preview document in that case, leaving native scrolling and print intact.
const previewScript = `<script>
(() => {
  const bounds = document.createElement('style');
  document.head.append(bounds);
  window.addEventListener('message', event => {
    if (event.source !== window.parent || event.data?.type !== 'idd:report-size') return;
    const { width, height } = event.data;
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    // Top-layer dialogs and fixed controls use the viewport, not html's width.
    const css = innerWidth > width + 2 || innerHeight > height + 2
      ? '@media screen {'
        + 'html { --idd-w:' + width + 'px; --idd-h:' + height + 'px;'
        + 'max-width:var(--idd-w)!important; padding-bottom:max(0px,calc(100vh - var(--idd-h))); }'
        + '.rpt-scope .loader-strip { max-width:var(--idd-w); }'
        + '.rpt-rail { max-height:calc(var(--idd-h) - 26px); overflow:auto; }'
        + '#figureViewer[open] { right:max(0px,calc(100vw - var(--idd-w)));'
        + 'bottom:max(0px,calc(100vh - var(--idd-h)));'
        + 'max-width:calc(var(--idd-w) * .94); max-height:calc(var(--idd-h) * .92); }'
        + '#figureViewer[open] img { max-height:calc(var(--idd-h) * .68); }'
        + '}'
      : '';
    if (css === bounds.textContent) return;
    bounds.textContent = css;
    window.dispatchEvent(new Event('resize'));
  });
})();
<\/script>`;

function syncViewport() {
  const element = frame.value;
  if (!element?.clientWidth || !element.clientHeight) return;
  // The opaque-origin sandbox only receives dimensions. There is no
  // listener for incoming frame messages in the application.
  element.contentWindow?.postMessage({
    type: 'idd:report-size', width: element.clientWidth, height: element.clientHeight,
  }, '*');
}

watch(frame, (element, _, onCleanup) => {
  if (!element) return;
  const observer = new ResizeObserver(syncViewport);
  observer.observe(element);
  onCleanup(() => observer.disconnect());
});

watch(() => [props.url, props.path, props.run, attempt.value], async (_, previous, onCleanup) => {
  const controller = new AbortController();
  onCleanup(() => controller.abort());
  page.value = '';
  downloadHtml = '';
  failed.value = false;
  missing.value = 0;
  try {
    const result = await loadReportDocument(props.url, props.run, props.path, controller.signal);
    if (!controller.signal.aborted) {
      downloadHtml = result.html;
      page.value = result.html.replace(/<\/body>\s*<\/html>$/i, () => previewScript + '</body></html>');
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
  const href = URL.createObjectURL(new Blob([downloadHtml], { type: 'text/html;charset=utf-8' }));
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
