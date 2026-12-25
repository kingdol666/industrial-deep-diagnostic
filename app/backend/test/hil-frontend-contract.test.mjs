// HIL frontend contract: shared interactive prompt, run + chat wiring, APIs,
// and zh/en locale parity for the hil.* tree.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, '..', '..', '..');
const src = join(repoRoot, 'app', 'frontend', 'src');
const read = (rel) => readFileSync(join(src, rel), 'utf-8');

function flatten(obj, prefix = '', out = []) {
  for (const [key, value] of Object.entries(obj || {})) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) flatten(value, path, out);
    else out.push(path);
  }
  return out.sort();
}
async function loadLocale(name) {
  return (await import(`file:///${join(src, 'i18n', name).replace(/\\/g, '/')}`)).default;
}

test('HilPrompt renders every native HIL kind through i18n keys with stable testids', () => {
  const hil = read('components/diagnosis/HilPrompt.vue');
  for (const marker of [
    'data-testid="hil-prompt"', 'data-testid="hil-submit"', 'data-testid="hil-cancel"',
    'data-testid="hil-skip"', 'data-testid="hil-approve"', 'data-testid="hil-deny"',
    '`hil-q-${qi}-opt-${oi}`', '`hil-q-${qi}-other`', '`hil-field-${field.name}`',
    '`hil-field-${field.name}-opt-${oi}`', '`hil-card-${card.name}`', '`hil-select-opt-${oi}`',
    '`hil-approval-opt-${oi}`', 'data-testid="hil-editor-input"', 'data-testid="hil-input-value"',
    "hil.kind === 'question'", "hil.kind === 'form'", "hil.kind === 'confirm'",
    "hil.kind === 'select'", "hil.kind === 'input' || hil.kind === 'editor'", "hil.kind === 'approval'",
    'buildQuestionResponse', 'buildFormResponse', 'selectedOptions', 'customInput',
    "emit('submit'", "emit('cancel'", "t('hil.titleQuestion')", "t('hil.titleForm')", "t('hil.titleApproval')",
  ]) {
    assert.ok(hil.includes(marker), `HilPrompt wires ${marker}`);
  }
  // Fixed UI copy must come from i18n; no hardcoded Chinese labels in the template.
  const template = hil.match(/<template>([\s\S]*?)<\/template>/)?.[1] || '';
  assert.equal(/[\u4e00-\u9fff]/.test(template), false, 'HilPrompt template has no hardcoded CJK');
});

test('DiagnosisView and ChatView host the shared HIL prompt and answer through the APIs', () => {
  const view = read('components/diagnosis/DiagnosisView.vue');
  for (const marker of [
    "import HilPrompt from './HilPrompt.vue'", '<HilPrompt', ':hil="pendingHil"', ':busy="hilSubmitting"',
    '@submit="onHilSubmit"', '@cancel="onHilCancel"', 'pendingHil = computed', 'api.submitRunHil',
    "v-if=\"!pendingHil\"", 'hilSubmitting', 'clearPendingHil', 'HIL_NOT_FOUND',
  ]) {
    assert.ok(view.includes(marker), `DiagnosisView wires ${marker}`);
  }
  const chat = read('components/chat/ChatView.vue');
  for (const marker of [
    "import HilPrompt from '../diagnosis/HilPrompt.vue'", '<HilPrompt', 'activePanel.pendingHil',
    'submitActiveHil', 'cancelActiveHil', 'api.submitChatHil', 'api.submitRunHil',
    'applyHilEvent', "event.type === 'hil_request'", "event.type === 'hil_result'",
    'pendingHil: null', 'panel.pendingHil', 'payload.pendingHil', 'HIL_NOT_FOUND',
  ]) {
    assert.ok(chat.includes(marker), `ChatView wires ${marker}`);
  }
  const store = read('stores/diagnosisRealtimeStore.js');
  for (const marker of ['pendingHil: null', "event.type === 'hil_request'", "event.type === 'hil_result'", 'payload.pendingHil', 'clearPendingHil']) {
    assert.ok(store.includes(marker), `realtime store wires ${marker}`);
  }
  const api = read('api/index.js');
  for (const marker of ['submitRunHil:', 'getRunPendingHil:', 'submitChatHil:', 'getChatPendingHil:', '/diagnosis/hil/', '/chat/hil/']) {
    assert.ok(api.includes(marker), `api wires ${marker}`);
  }
});

test('hil.* locale tree is zh/en aligned and carries no CJK in English', async () => {
  const zh = await loadLocale('zh.js');
  const en = await loadLocale('en.js');
  assert.ok(zh.hil && en.hil, 'hil locale tree exists in both locales');
  assert.deepEqual(flatten(en.hil), flatten(zh.hil), 'hil key sets are identical');
  const walk = (obj, out = []) => {
    for (const [key, value] of Object.entries(obj || {})) {
      if (typeof value === 'string') {
        if (/[\u4e00-\u9fff]/.test(value)) out.push(`${key}=${value}`);
      } else if (value && typeof value === 'object') walk(value, out);
    }
    return out;
  };
  assert.deepEqual(walk(en.hil), [], 'English hil copy has no Chinese');
  for (const key of ['titleQuestion', 'titleForm', 'titleApproval', 'submit', 'cancel', 'requiredHint', 'approval']) {
    assert.ok(zh.hil[key], `zh hil.${key} present`);
    assert.ok(en.hil[key], `en hil.${key} present`);
  }
});
