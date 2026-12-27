<template>
  <!-- Copies `text` to the clipboard and confirms for a moment. What is copied
       is always a masked request or a call example — never a credential value
       (those never reach the browser). -->
  <button type="button" class="btn btn-sm copy-btn" :class="{ done }" :disabled="!text" @click="copy">
    {{ $t(done ? 'lines.lineapi.bench.copied' : 'lines.lineapi.bench.copy') }}
  </button>
</template>

<script setup>
import { ref } from 'vue';

const props = defineProps({
  text: { type: String, default: '' },
});
const emit = defineEmits(['copied']);

const done = ref(false);
let timer = null;

async function copy() {
  const value = String(props.text ?? '');
  let ok = false;
  try {
    await navigator.clipboard.writeText(value);
    ok = true;
  } catch { /* clipboard API unavailable (non-secure context): fall back below */ }
  if (!ok) {
    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    document.body.removeChild(area);
  }
  emit('copied', ok);
  if (!ok) return;
  done.value = true;
  clearTimeout(timer);
  timer = setTimeout(() => { done.value = false; }, 1500);
}
</script>

<style scoped>
.copy-btn.done { border-color: var(--green-border); color: var(--green); }
</style>
