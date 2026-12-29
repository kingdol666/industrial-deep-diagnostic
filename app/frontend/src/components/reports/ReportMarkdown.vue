<template>
  <div ref="body" class="report-body" data-testid="report-body" @click="selectImage" v-html="rendered"></div>
  <dialog ref="lightbox" class="image-browser" :aria-label="$t('report.openImage')" @keydown.left.prevent="move(-1)" @keydown.right.prevent="move(1)">
    <div class="gallery-tools">
      <button v-if="images.length > 1" class="btn btn-sm" @click="move(-1)" :aria-label="$t('report.previousImage')">‹</button>
      <span>{{ current + 1 }} / {{ images.length }}</span>
      <button v-if="images.length > 1" class="btn btn-sm" @click="move(1)" :aria-label="$t('report.nextImage')">›</button>
      <button class="btn btn-sm" :disabled="scale <= 1" @click="scale--" :aria-label="$t('report.zoomOut')">−</button>
      <button class="btn btn-sm" @click="scale = 1" :aria-label="$t('report.resetZoom')">{{ scale }}×</button>
      <button class="btn btn-sm" :disabled="scale >= 4" @click="scale++" :aria-label="$t('report.zoomIn')">+</button>
      <button class="btn btn-sm" @click="lightbox.close()">{{ $t('common.close') }}</button>
    </div>
    <div class="image-view" ref="stage">
      <img v-if="image" :src="image.src" :alt="image.alt" :style="{ width: scale * 100 + '%' }">
    </div>
    <p aria-live="polite">{{ image?.alt }}</p>
  </dialog>
</template>

<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { renderMarkdown } from '../../utils/markdown.js';
import { reportImageUrl } from '../../utils/reportAssets.js';

const props = defineProps({
  content: { type: String, required: true },
  run: { type: String, required: true },
  path: { type: String, default: 'report.md' },
});
const { t } = useI18n();
const body = ref(null);
const lightbox = ref(null);
const stage = ref(null);
const images = ref([]);
const current = ref(0);
const scale = ref(1);
const image = computed(() => images.value[current.value]);

// Use the application's sanitized Markdown. Perform all report-specific DOM
// edits on the inert fragment, before a relative image URL can be requested.
const rendered = computed(() => {
  const template = document.createElement('template');
  template.innerHTML = renderMarkdown(props.content);
  const doc = template.content;
  for (const table of doc.querySelectorAll('table')) {
    const wrapper = document.createElement('div');
    wrapper.className = 'table-scroll';
    wrapper.tabIndex = 0;
    table.replaceWith(wrapper);
    wrapper.append(table);
  }
  for (const link of doc.querySelectorAll('a')) {
    const url = link.getAttribute('href') || '';
    if (/^https?:\/\//i.test(url)) {
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
    } else if (!url.startsWith('#')) {
      link.removeAttribute('href');
    }
  }
  let index = 0;
  for (const img of doc.querySelectorAll('img')) {
    const src = reportImageUrl(props.run, img.getAttribute('src'), props.path);
    if (!src) {
      img.replaceWith(document.createTextNode(img.alt || t('report.imageMissing')));
      continue;
    }
    img.src = src;
    img.loading = 'lazy';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'figure-open';
    button.dataset.imageIndex = String(index++);
    button.setAttribute('aria-label', t('report.openImage') + ' ' + img.alt);
    const caption = document.createElement('span');
    caption.textContent = img.alt;
    img.closest('a')?.replaceWith(img);
    img.replaceWith(button);
    button.append(img, caption);
  }
  return template.innerHTML;
});

function selectImage(event) {
  const trigger = event.target.closest('button[data-image-index]');
  if (!trigger) return;
  images.value = Array.from(body.value.querySelectorAll('button[data-image-index] img'), img => ({
    src: img.src, alt: img.alt,
  }));
  current.value = Number(trigger.dataset.imageIndex);
  scale.value = 1;
  lightbox.value.showModal();
}

function move(delta) {
  if (!images.value.length) return;
  current.value = (current.value + delta + images.value.length) % images.value.length;
  scale.value = 1;
  stage.value.scrollTo(0, 0);
}

function brokenImage(event) {
  const button = event.target.closest('button[data-image-index]');
  if (!button) return;
  button.disabled = true;
  button.querySelector('span').textContent = t('report.imageMissing') + ' · ' + event.target.alt;
}

onMounted(() => body.value.addEventListener('error', brokenImage, true));
onUnmounted(() => body.value?.removeEventListener('error', brokenImage, true));
watch(() => [props.run, props.path, props.content], () => lightbox.value?.close());
</script>

<style scoped>
.report-body {
  max-width: min(100%, 1040px);
  margin-inline: auto;
  padding-block: 12px;
  font-size: 15px;
  line-height: 1.8;
  color: var(--text);
  overflow-wrap: anywhere;
}
.report-body :deep(h1) { font-size: clamp(21px, 2vw, 27px); line-height: 1.4; margin: 0 0 1em; }
.report-body :deep(h2) {
  border-bottom: 1px solid var(--border);
  padding-bottom: 8px;
  margin: 1.8em 0 .7em;
  font-size: 1.28em;
}
.report-body :deep(h3), .report-body :deep(h4) { margin: 1.4em 0 .5em; font-size: 1.08em; }
.report-body :deep(p) { margin: 10px 0; }
.report-body :deep(ul), .report-body :deep(ol) { padding-inline-start: 1.55em; }
.report-body :deep(li) { margin-block: 6px; }
.report-body :deep(li)::marker, .report-body :deep(a) { color: var(--accent-text, var(--accent)); }
.report-body :deep(code), .report-body :deep(pre) { font: 13px/1.65 var(--font-mono, monospace); background: var(--surface2); }
.report-body :deep(code) { padding: 2px 5px; border-radius: 4px; }
.report-body :deep(pre) { overflow-x: auto; padding: 14px; }
.report-body :deep(blockquote) { margin: 1em 0; border-left: 3px solid var(--accent); padding: 4px 1em; background: var(--surface-soft); }
.report-body :deep(hr) { border: none; border-top: 1px solid var(--border); margin-block: 24px; }
.report-body :deep(.table-scroll) {
  overflow-x: auto; max-width: 100%; margin: 16px 0;
  border: 1px solid var(--border); border-radius: 8px;
}
.report-body :deep(table) { width: 100%; border-collapse: collapse; font-size: 13px; }
.report-body :deep(th), .report-body :deep(td) {
  padding: 10px 12px; color: var(--text); vertical-align: top;
  border-bottom: 1px solid var(--border); min-width: 8em; max-width: 42em;
}
.report-body :deep(th) { background: var(--surface2); text-align: left; }
.report-body :deep(tbody tr:hover) { background: var(--surface-soft); }
.report-body :deep(tbody tr:last-child td) { border-bottom: none; }
.report-body :deep(.figure-open) {
  background: var(--surface-soft); border: 1px solid var(--border);
  border-radius: var(--radius); width: 100%; display: block;
  margin-block: 18px; padding: clamp(6px, 1.2vw, 16px); cursor: zoom-in; text-align: center;
}
.report-body :deep(.figure-open:hover) { border-color: var(--accent); }
.report-body :deep(img) { display: block; margin: 0 auto; max-width: 100%; max-height: 72dvh; object-fit: contain; }
.report-body :deep(.figure-open span) { display: block; margin-top: 8px; line-height: 1.65; font-size: 13px; color: var(--text2); }
.report-body :deep(details) { padding: 10px; border: 1px solid var(--border); border-radius: 8px; }
.report-body :deep(summary) { cursor: pointer; font-weight: 600; }
.image-browser {
  position: fixed; inset: 0; margin: auto; width: min(96vw, 1600px); height: 94dvh;
  max-width: none; max-height: none; border: 1px solid var(--border); border-radius: var(--radius);
  color: var(--text); background: var(--surface-strong); padding: 12px;
}
.image-browser[open] { display: flex; flex-direction: column; gap: 10px; }
.image-browser::backdrop { background: rgb(13 27 42 / .58); }
.gallery-tools { display: flex; align-items: center; justify-content: center; gap: 6px; flex-wrap: wrap; }
.gallery-tools span { font-size: 13px; }
.image-view { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; }
.image-view img { max-width: none; display: block; margin-inline: auto; object-fit: contain; }
.image-browser p { margin: 0; max-height: 21dvh; overflow-y: auto; font-size: 14px; overflow-wrap: anywhere; }
</style>
