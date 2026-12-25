<template>
  <div v-if="hil" class="hil-prompt" data-testid="hil-prompt" :data-hil-kind="hil.kind">
    <div class="hil-head">
      <div class="hil-head-left">
        <span class="hil-icon" aria-hidden="true">{{ kindIcon }}</span>
        <div class="hil-head-text">
          <div class="hil-title">{{ title }}</div>
          <div class="hil-meta">
            <span class="hil-harness-chip" data-testid="hil-harness">{{ harnessLabel }}</span>
            <span class="hil-waiting">{{ $t('hil.waiting') }}</span>
          </div>
        </div>
      </div>
      <button
        type="button"
        class="hil-close"
        data-testid="hil-cancel"
        :disabled="busy"
        :title="$t('hil.cancel')"
        @click="cancel"
      >×</button>
    </div>

    <div class="hil-body">
      <!-- Native structured ask (OMP ask method / Claude AskUserQuestion) -->
      <template v-if="hil.kind === 'question'">
        <div v-for="(q, qi) in questions" :key="q.id || qi" class="hil-question-block">
          <div class="hil-question-head">
            <span v-if="q.header" class="hil-q-chip">{{ q.header }}</span>
            <span class="hil-question-text">{{ q.question }}</span>
            <span v-if="q.multiSelect" class="hil-type-badge">{{ $t('hil.multiSelect') }}</span>
          </div>
          <div class="hil-options">
            <button
              v-for="(opt, oi) in q.options"
              :key="oi"
              type="button"
              class="hil-option"
              :class="{ selected: isSelected(qi, opt.label) }"
              :data-testid="`hil-q-${qi}-opt-${oi}`"
              :disabled="busy"
              @click="selectOption(qi, opt, q)"
            >
              <span class="hil-radio" aria-hidden="true">{{ isSelected(qi, opt.label) ? '●' : '○' }}</span>
              <span class="hil-option-content">
                <span class="hil-option-label">{{ opt.label }}</span>
                <span v-if="opt.description" class="hil-option-desc">{{ opt.description }}</span>
              </span>
              <span
                v-if="opt.preview"
                class="hil-preview-btn"
                role="button"
                tabindex="0"
                :title="$t('hil.previewTitle', { label: opt.label })"
                @click.stop="togglePreview(opt)"
                @keydown.enter.prevent.stop="togglePreview(opt)"
                @keydown.space.prevent.stop="togglePreview(opt)"
              >{{ $t('hil.preview') }}</span>
            </button>
            <input
              v-model="questionState[qi].custom"
              type="text"
              class="hil-text-input"
              :data-testid="`hil-q-${qi}-other`"
              :placeholder="q.options?.length ? $t('hil.otherPlaceholder') : $t('hil.answerPlaceholder')"
              :disabled="busy"
              @focus="focusCustom(qi, q)"
              @input="onCustomInput(qi, q)"
            />
          </div>
          <div v-if="activePreview" class="hil-preview-panel">
            <div class="hil-preview-head">
              <span>{{ $t('hil.previewTitle', { label: activePreviewLabel }) }}</span>
              <button type="button" class="hil-preview-close" @click="closePreview">×</button>
            </div>
            <div class="hil-preview-body" v-html="activePreviewHtml"></div>
          </div>
        </div>
        <div v-if="!allQuestionsAnswered" class="hil-hint">{{ $t('hil.requiredHint') }}</div>
      </template>

      <!-- OMP ask tool HTML form (parsed server-side into structured fields) -->
      <template v-else-if="hil.kind === 'form'">
        <div v-if="!formFields.length && !boolCards.length" class="hil-hint">{{ $t('hil.emptyForm') }}</div>
        <div v-for="(group, gi) in formGroups" :key="gi" class="hil-form-section">
          <div v-if="group.section" class="hil-section-title">{{ group.section }}</div>
          <div v-for="field in group.fields" :key="field.name" class="hil-field" :data-testid="`hil-field-${field.name}`">
            <template v-if="field.type === 'radio' || field.type === 'checkbox'">
              <div v-if="(field.label || field.name) !== group.section" class="hil-field-label">
                {{ field.label || field.name }}
                <span v-if="field.required" class="hil-required">*</span>
                <span v-if="field.type === 'checkbox' && field.multiSelect && field.options.length > 1" class="hil-type-badge">{{ $t('hil.multiSelect') }}</span>
              </div>
              <div class="hil-options">
                <button
                  v-for="(opt, oi) in field.options"
                  :key="oi"
                  type="button"
                  class="hil-option"
                  :class="{ selected: isFieldOptionSelected(field, opt) }"
                  :data-testid="`hil-field-${field.name}-opt-${oi}`"
                  :disabled="busy || field.disabled"
                  @click="toggleFieldOption(field, opt)"
                >
                  <span class="hil-radio" aria-hidden="true">{{ isFieldOptionSelected(field, opt) ? '●' : '○' }}</span>
                  <span class="hil-option-content">
                    <span class="hil-option-label">{{ opt.label }}</span>
                  </span>
                </button>
              </div>
            </template>
            <template v-else-if="field.type === 'select'">
              <label class="hil-field-label" :for="`hil-select-${field.name}`">
                {{ field.label || field.name }}
                <span v-if="field.required" class="hil-required">*</span>
              </label>
              <select
                :id="`hil-select-${field.name}`"
                v-model="formValues[field.name]"
                class="hil-select"
                :multiple="field.multiple || field.multiSelect"
                :disabled="busy || field.disabled"
              >
                <option v-if="!(field.multiple || field.multiSelect)" value="">{{ $t('hil.selectPlaceholder') }}</option>
                <option v-for="(opt, oi) in field.options" :key="oi" :value="opt.value">{{ opt.label }}</option>
              </select>
            </template>
            <template v-else-if="field.type === 'textarea'">
              <label class="hil-field-label" :for="`hil-textarea-${field.name}`">
                {{ field.label || field.name }}
                <span v-if="field.required" class="hil-required">*</span>
              </label>
              <textarea
                :id="`hil-textarea-${field.name}`"
                v-model="formValues[field.name]"
                class="hil-textarea"
                :rows="field.rows || 3"
                :placeholder="field.placeholder || ''"
                :disabled="busy || field.disabled"
                :data-testid="`hil-field-${field.name}-input`"
              ></textarea>
            </template>
            <template v-else>
              <label class="hil-field-label" :for="`hil-input-${field.name}`">
                {{ field.label || field.name }}
                <span v-if="field.required" class="hil-required">*</span>
              </label>
              <input
                :id="`hil-input-${field.name}`"
                v-model="formValues[field.name]"
                :type="field.type || 'text'"
                class="hil-text-input"
                :placeholder="field.placeholder || ''"
                :min="field.min ?? undefined"
                :max="field.max ?? undefined"
                :step="field.step ?? undefined"
                :disabled="busy || field.disabled"
                :data-testid="`hil-field-${field.name}-input`"
              />
            </template>
          </div>
        </div>
        <div v-if="boolCards.length" class="hil-form-section">
          <div class="hil-section-title">{{ $t('hil.booldeckTitle') }}</div>
          <div v-for="card in boolCards" :key="card.name" class="hil-card" :data-testid="`hil-card-${card.name}`">
            <div class="hil-card-label">{{ card.label || card.name }}</div>
            <div class="hil-card-actions">
              <button
                type="button"
                class="hil-option hil-card-opt"
                :class="{ selected: cardState[card.name] === true, 'is-yes': cardState[card.name] === true }"
                :data-testid="`hil-card-${card.name}-yes`"
                :disabled="busy"
                @click="setCard(card.name, true)"
              >{{ card.yes }}</button>
              <button
                type="button"
                class="hil-option hil-card-opt"
                :class="{ selected: cardState[card.name] === false, 'is-no': cardState[card.name] === false }"
                :data-testid="`hil-card-${card.name}-no`"
                :disabled="busy"
                @click="setCard(card.name, false)"
              >{{ card.no }}</button>
              <button
                type="button"
                class="hil-card-skip"
                :data-testid="`hil-card-${card.name}-skip`"
                :disabled="busy"
                @click="setCard(card.name, null)"
              >{{ $t('hil.skip') }}</button>
            </div>
          </div>
        </div>
        <div v-if="!formValid" class="hil-hint">{{ $t('hil.requiredHint') }}</div>
      </template>

      <!-- Native confirm dialog (OMP confirm / approval-style) -->
      <template v-else-if="hil.kind === 'confirm'">
        <div class="hil-message">{{ hil.message || hil.title }}</div>
        <div v-if="hil.message && hil.title" class="hil-submessage">{{ hil.title }}</div>
      </template>

      <!-- Native select (OMP select; approval select is a permission prompt) -->
      <template v-else-if="hil.kind === 'select'">
        <div v-if="hil.title" class="hil-message">{{ hil.title }}</div>
        <div class="hil-options">
          <button
            v-for="(opt, oi) in selectOptions"
            :key="oi"
            type="button"
            class="hil-option"
            :class="{ selected: selectValue === opt.value }"
            :data-testid="`hil-select-opt-${oi}`"
            :disabled="busy"
            @click="selectValue = opt.value"
          >
            <span class="hil-radio" aria-hidden="true">{{ selectValue === opt.value ? '●' : '○' }}</span>
            <span class="hil-option-content">
              <span class="hil-option-label">{{ opt.label }}</span>
              <span v-if="opt.description" class="hil-option-desc">{{ opt.description }}</span>
            </span>
          </button>
        </div>
        <div v-if="hil.approval" class="hil-hint">{{ $t('hil.approvalHint') }}</div>
      </template>

      <!-- Native single-line input / multi-line editor -->
      <template v-else-if="hil.kind === 'input' || hil.kind === 'editor'">
        <div v-if="hil.title" class="hil-message">{{ hil.title }}</div>
        <textarea
          v-if="hil.kind === 'editor'"
          v-model="textValue"
          class="hil-textarea"
          rows="5"
          :placeholder="hil.placeholder || ''"
          :disabled="busy"
          data-testid="hil-editor-input"
        ></textarea>
        <input
          v-else
          v-model="textValue"
          :type="hil.secret ? 'password' : 'text'"
          class="hil-text-input"
          :placeholder="hil.placeholder || ''"
          :disabled="busy"
          data-testid="hil-input-value"
        />
      </template>

      <!-- Tool permission approval (Claude canUseTool / ACP / Codex / OpenCode) -->
      <template v-else-if="hil.kind === 'approval'">
        <div v-if="hil.title" class="hil-message">{{ hil.title }}</div>
        <div v-if="hil.message" class="hil-submessage">{{ hil.message }}</div>
        <div v-if="hil.toolName" class="hil-tool-row">
          <span class="hil-tool-label">{{ $t('hil.approval.tool') }}</span>
          <code class="hil-tool-name">{{ hil.toolName }}</code>
        </div>
        <pre v-if="approvalInputPreview" class="hil-approval-input">{{ approvalInputPreview }}</pre>
        <div v-if="approvalOptions.length" class="hil-options">
          <button
            v-for="(opt, oi) in approvalOptions"
            :key="oi"
            type="button"
            class="hil-option"
            :class="{ selected: approvalOptionValue === opt.value }"
            :data-testid="`hil-approval-opt-${oi}`"
            :disabled="busy"
            @click="approvalOptionValue = opt.value"
          >
            <span class="hil-radio" aria-hidden="true">{{ approvalOptionValue === opt.value ? '●' : '○' }}</span>
            <span class="hil-option-content">
              <span class="hil-option-label">{{ opt.label }}</span>
              <span v-if="opt.description" class="hil-option-desc">{{ opt.description }}</span>
            </span>
          </button>
        </div>
      </template>
    </div>

    <div v-if="hil.kind !== 'confirm'" class="hil-actions">
      <button type="button" class="hil-btn hil-btn-ghost" data-testid="hil-skip" :disabled="busy" @click="cancel">
        {{ $t('hil.cancel') }}
      </button>
      <button
        v-if="hil.kind !== 'approval'"
        type="button"
        class="hil-btn hil-btn-primary"
        data-testid="hil-submit"
        :disabled="busy || !canSubmit"
        @click="submit"
      >
        {{ busy ? $t('hil.submitting') : $t('hil.submit') }}
      </button>
      <template v-else>
        <button type="button" class="hil-btn hil-btn-danger" data-testid="hil-deny" :disabled="busy" @click="respondApproval(false)">
          {{ $t('hil.approval.deny') }}
        </button>
        <button type="button" class="hil-btn hil-btn-approve" data-testid="hil-approve" :disabled="busy" @click="respondApproval(true)">
          {{ $t('hil.approval.approve') }}
        </button>
      </template>
    </div>
    <div v-else class="hil-actions">
      <button type="button" class="hil-btn hil-btn-danger" data-testid="hil-deny" :disabled="busy" @click="respondConfirm(false)">
        {{ $t('hil.approval.deny') }}
      </button>
      <button type="button" class="hil-btn hil-btn-approve" data-testid="hil-approve" :disabled="busy" @click="respondConfirm(true)">
        {{ $t('hil.approval.approve') }}
      </button>
    </div>
  </div>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { renderMarkdown } from '../../utils/markdown.js';

const { t } = useI18n();

const props = defineProps({
  hil: { type: Object, default: null },
  busy: { type: Boolean, default: false },
});
const emit = defineEmits(['submit', 'cancel']);

const questions = computed(() => (Array.isArray(props.hil?.questions) ? props.hil.questions : []));
const formFields = computed(() => (Array.isArray(props.hil?.fields) ? props.hil.fields : []));
const boolCards = computed(() => (Array.isArray(props.hil?.cards) ? props.hil.cards : []));
const selectOptions = computed(() => {
  const list = Array.isArray(props.hil?.options) ? props.hil.options : [];
  return list.map((opt) => (typeof opt === 'string'
    ? { label: opt, value: opt, description: '' }
    : { label: opt.label || opt.value || '', value: opt.value ?? opt.label ?? '', description: opt.description || '' }));
});
const approvalOptions = computed(() => {
  const list = Array.isArray(props.hil?.options) ? props.hil.options : [];
  return list.map((opt) => (typeof opt === 'string'
    ? { label: opt, value: opt, description: '', kind: null }
    : { label: opt.label || opt.value || '', value: opt.value ?? opt.label ?? '', description: opt.description || '', kind: opt.kind || null }));
});
const formGroups = computed(() => {
  const groups = [];
  for (const field of formFields.value) {
    const section = field.section || '';
    let group = groups[groups.length - 1];
    if (!group || group.section !== section) {
      group = { section, fields: [] };
      groups.push(group);
    }
    group.fields.push(field);
  }
  return groups;
});

const questionState = ref([]);
const formValues = reactive({});
const cardState = reactive({});
const selectValue = ref('');
const textValue = ref('');
const approvalOptionValue = ref('');
const activePreview = ref('');
const activePreviewLabel = ref('');

function resetState() {
  const hil = props.hil;
  questionState.value = questions.value.map((q) => {
    const initial = Array.isArray(q.options) ? q.options.find((o) => o.checked) : null;
    return {
      selected: initial ? [initial.label] : [],
      custom: '',
    };
  });
  for (const key of Object.keys(formValues)) delete formValues[key];
  for (const key of Object.keys(cardState)) delete cardState[key];
  for (const field of formFields.value) {
    if (!field?.name) continue;
    if (field.type === 'radio') {
      const checked = (field.options || []).find((o) => o.checked);
      formValues[field.name] = checked ? checked.value : '';
    } else if (field.type === 'checkbox') {
      const multiple = field.multiSelect === true && (field.options || []).length > 1;
      if (multiple) {
        formValues[field.name] = (field.options || []).filter((o) => o.checked).map((o) => o.value);
      } else {
        formValues[field.name] = (field.options || []).some((o) => o.checked);
      }
    } else if (field.type === 'select') {
      if (field.multiple || field.multiSelect) {
        formValues[field.name] = Array.isArray(field.value)
          ? [...field.value]
          : ((field.options || []).filter((o) => o.checked).map((o) => o.value));
      } else {
        formValues[field.name] = field.value ?? ((field.options || []).find((o) => o.checked)?.value ?? '');
      }
    } else {
      formValues[field.name] = field.value ?? '';
    }
  }
  for (const card of boolCards.value) {
    if (card?.name) cardState[card.name] = null;
  }
  const checkedSelect = selectOptions.value.find((o) => o.checked)
    || (Number.isInteger(hil?.initialIndex) ? selectOptions.value[hil.initialIndex] : null);
  selectValue.value = checkedSelect ? checkedSelect.value : '';
  textValue.value = hil?.kind === 'editor' ? (hil?.prefill || '') : '';
  approvalOptionValue.value = '';
  activePreview.value = '';
  activePreviewLabel.value = '';
}

watch(() => props.hil, resetState, { immediate: true, deep: false });

const kindIcon = computed(() => ({
  question: '❓', form: '📝', confirm: '⚠️', select: '☰', input: '⌨', editor: '✎', approval: '🛡',
}[props.hil?.kind] || '❓'));

const title = computed(() => {
  const hil = props.hil || {};
  if (hil.kind === 'confirm' || hil.kind === 'select' || hil.kind === 'input' || hil.kind === 'editor' || hil.kind === 'approval') {
    if (hil.title) return hil.title;
  }
  return {
    question: t('hil.titleQuestion'),
    form: t('hil.titleForm'),
    confirm: t('hil.titleConfirm'),
    select: t('hil.titleSelect'),
    input: t('hil.titleInput'),
    editor: t('hil.titleEditor'),
    approval: t('hil.titleApproval'),
  }[hil.kind] || t('hil.titleFallback');
});

const harnessLabel = computed(() => t('hil.harnessLabel', { harness: String(props.hil?.harness || 'HIL').toUpperCase() }));

function isSelected(qi, label) {
  return questionState.value[qi]?.selected?.includes(label);
}

function selectOption(qi, opt, q) {
  const state = questionState.value[qi];
  if (!state) return;
  if (q.multiSelect) {
    const index = state.selected.indexOf(opt.label);
    if (index >= 0) state.selected.splice(index, 1);
    else state.selected.push(opt.label);
  } else {
    state.selected = state.selected.includes(opt.label) && state.selected.length === 1 ? [opt.label] : [opt.label];
    state.custom = '';
  }
}

function focusCustom(qi, q) {
  if (!q.multiSelect) {
    questionState.value[qi].selected = [];
  }
}

function onCustomInput(qi, q) {
  if (!q.multiSelect && questionState.value[qi].custom) {
    questionState.value[qi].selected = [];
  }
}

const allQuestionsAnswered = computed(() => questions.value.every((q, qi) => {
  const state = questionState.value[qi] || { selected: [], custom: '' };
  return state.selected.length > 0 || String(state.custom || '').trim() !== '';
}));

const activePreviewHtml = computed(() => (activePreview.value ? renderMarkdown(activePreview.value) : ''));
function togglePreview(opt) {
  if (activePreview.value === opt.preview && activePreviewLabel.value === opt.label) {
    closePreview();
  } else {
    activePreview.value = opt.preview;
    activePreviewLabel.value = opt.label;
  }
}
function closePreview() {
  activePreview.value = '';
  activePreviewLabel.value = '';
}

function isFieldOptionSelected(field, opt) {
  const value = formValues[field.name];
  if (field.type === 'checkbox' && field.multiSelect && (field.options || []).length > 1) {
    return Array.isArray(value) && value.includes(opt.value);
  }
  if (field.type === 'checkbox') return value === true;
  return value === opt.value;
}

function toggleFieldOption(field, opt) {
  if (field.type === 'checkbox' && field.multiSelect && (field.options || []).length > 1) {
    const current = Array.isArray(formValues[field.name]) ? [...formValues[field.name]] : [];
    const index = current.indexOf(opt.value);
    if (index >= 0) current.splice(index, 1);
    else current.push(opt.value);
    formValues[field.name] = current;
    return;
  }
  if (field.type === 'checkbox') {
    formValues[field.name] = !formValues[field.name];
    return;
  }
  formValues[field.name] = opt.value;
}

function setCard(name, value) {
  cardState[name] = value;
}

function fieldHasValue(field) {
  const value = formValues[field.name];
  if (field.type === 'checkbox') {
    if (field.multiSelect && (field.options || []).length > 1) return Array.isArray(value) && value.length > 0;
    return value === true || !field.required;
  }
  if (field.type === 'select' && (field.multiple || field.multiSelect)) {
    return Array.isArray(value) && value.length > 0;
  }
  if (field.type === 'number' || field.type === 'range') {
    if (value === '' || value === null || value === undefined) return false;
    const n = Number(value);
    if (!Number.isFinite(n)) return false;
    if (field.min !== undefined && n < field.min) return false;
    if (field.max !== undefined && n > field.max) return false;
    return true;
  }
  if (value === null || value === undefined) return false;
  return String(value).trim() !== '';
}

const formValid = computed(() => formFields.value.every((field) => {
  if (!field?.name) return true;
  if (!field.required) return true;
  return fieldHasValue(field);
}));

const canSubmit = computed(() => {
  const kind = props.hil?.kind;
  if (kind === 'question') return allQuestionsAnswered.value;
  if (kind === 'form') return formValid.value;
  if (kind === 'select') return String(selectValue.value ?? '') !== '';
  if (kind === 'input') return String(textValue.value || '').trim() !== '';
  if (kind === 'editor') return true;
  return false;
});

const approvalInputPreview = computed(() => {
  const input = props.hil?.input;
  if (!input || typeof input !== 'object') return '';
  try {
    const text = JSON.stringify(input, null, 2);
    return text.length > 1600 ? `${text.slice(0, 1600)}…` : text;
  } catch {
    return '';
  }
});

function buildQuestionResponse() {
  const answers = {};
  questions.value.forEach((q, qi) => {
    const state = questionState.value[qi] || { selected: [], custom: '' };
    answers[q.id || `q${qi + 1}`] = {
      selectedOptions: [...state.selected],
      customInput: String(state.custom || '').trim(),
    };
  });
  return { answers };
}

function buildFormResponse() {
  const data = {};
  for (const field of formFields.value) {
    if (!field?.name) continue;
    const value = formValues[field.name];
    if (field.type === 'radio') {
      if (value !== '' && value !== null && value !== undefined) data[field.name] = value;
    } else if (field.type === 'checkbox') {
      if (field.multiSelect && (field.options || []).length > 1) {
        if (Array.isArray(value) && value.length) data[field.name] = [...value];
      } else if (value === true) {
        data[field.name] = true;
      }
    } else if (field.type === 'select') {
      if (field.multiple || field.multiSelect) {
        if (Array.isArray(value) && value.length) data[field.name] = [...value];
      } else if (value !== '' && value !== null && value !== undefined) {
        data[field.name] = value;
      }
    } else if (value !== '' && value !== null && value !== undefined) {
      data[field.name] = value;
    }
  }
  for (const card of boolCards.value) {
    if (card?.name && cardState[card.name] !== null && cardState[card.name] !== undefined) {
      data[card.name] = cardState[card.name];
    }
  }
  return { data };
}

function submit() {
  if (!props.hil || !canSubmit.value) return;
  const kind = props.hil.kind;
  if (kind === 'question') emit('submit', buildQuestionResponse());
  else if (kind === 'form') emit('submit', buildFormResponse());
  else if (kind === 'select') emit('submit', { value: selectValue.value });
  else if (kind === 'input' || kind === 'editor') emit('submit', { value: String(textValue.value || '') });
}

function cancel() {
  emit('cancel', { cancelled: true });
}

function respondConfirm(confirmed) {
  emit('submit', { confirmed: confirmed === true });
}

function respondApproval(approved) {
  const hil = props.hil || {};
  if (approvalOptions.value.length) {
    const picked = approvalOptions.value.find((o) => o.value === approvalOptionValue.value);
    if (!picked) {
      // No option selected: fall back to the explicit approve/deny buttons.
      emit('submit', { approved: approved === true });
      return;
    }
    const rejectLike = /reject|deny|cancel|decline|refuse|拒绝|取消/i.test(`${picked.kind || ''} ${picked.label || ''} ${picked.value || ''}`);
    emit('submit', { approved: approved === true && !rejectLike, optionId: picked.value });
    return;
  }
  emit('submit', { approved: approved === true });
}
</script>

<style scoped>
.hil-prompt {
  background: var(--surface);
  border: 1px solid var(--purple-border, var(--border));
  border-radius: var(--radius);
  margin-top: 8px;
  overflow: hidden;
  flex-shrink: 0;
  box-shadow: 0 4px 18px rgba(0, 0, 0, .18);
}
.hil-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  background: var(--purple-soft, var(--surface2));
  border-bottom: 1px solid var(--purple-fill, var(--border));
}
.hil-head-left { display: flex; align-items: flex-start; gap: 10px; min-width: 0; }
.hil-icon { font-size: 20px; line-height: 1.2; }
.hil-head-text { min-width: 0; }
.hil-title { font-size: 14px; font-weight: 700; color: var(--text); line-height: 1.35; }
.hil-meta { display: flex; align-items: center; gap: 8px; margin-top: 4px; flex-wrap: wrap; }
.hil-harness-chip {
  font-size: 10px;
  font-weight: 700;
  letter-spacing: .4px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--accent-soft, var(--surface2));
  color: var(--accent);
  border: 1px solid var(--border);
}
.hil-waiting { font-size: 11px; color: var(--text2); }
.hil-close {
  border: none;
  background: transparent;
  color: var(--text2);
  font-size: 20px;
  line-height: 1;
  cursor: pointer;
  padding: 2px 6px;
  border-radius: 6px;
}
.hil-close:hover:not(:disabled) { color: var(--red); background: var(--surface2); }
.hil-body { padding: 14px 16px; max-height: 420px; overflow-y: auto; }
.hil-question-block { margin-bottom: 16px; }
.hil-question-block:last-child { margin-bottom: 0; }
.hil-question-head { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; margin-bottom: 10px; }
.hil-q-chip {
  padding: 2px 8px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  background: var(--purple-fill, var(--surface2));
  color: var(--purple, var(--accent));
}
.hil-question-text { font-size: 14px; font-weight: 600; color: var(--text); line-height: 1.4; }
.hil-type-badge {
  font-size: 10px;
  color: var(--text2);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 1px 7px;
  font-weight: 500;
}
.hil-options { display: flex; flex-direction: column; gap: 7px; }
.hil-option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  width: 100%;
  text-align: left;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  padding: 10px 12px;
  cursor: pointer;
  transition: border-color .15s, background .15s;
  position: relative;
}
.hil-option:hover:not(:disabled) { border-color: var(--purple-border, var(--accent)); background: var(--surface2); }
.hil-option.selected {
  border-color: var(--purple-border, var(--accent));
  background: var(--purple-fill, var(--accent-soft, var(--surface2)));
}
.hil-option:disabled { opacity: .55; cursor: not-allowed; }
.hil-radio { color: var(--purple, var(--accent)); font-size: 14px; line-height: 1.4; flex-shrink: 0; }
.hil-option-content { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.hil-option-label { font-size: 13px; font-weight: 600; color: var(--text); }
.hil-option-desc { font-size: 12px; color: var(--text2); line-height: 1.4; }
.hil-preview-btn {
  border: 1px solid var(--border);
  background: var(--surface2);
  color: var(--text2);
  font-size: 11px;
  border-radius: 5px;
  padding: 2px 7px;
  cursor: pointer;
  flex-shrink: 0;
}
.hil-preview-btn:hover { color: var(--accent); border-color: var(--accent); }
.hil-text-input, .hil-textarea, .hil-select {
  width: 100%;
  background: var(--surface2);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 8px 11px;
  color: var(--text);
  font-size: 13px;
  font-family: inherit;
  box-sizing: border-box;
}
.hil-text-input:focus, .hil-textarea:focus, .hil-select:focus {
  outline: none;
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--cyan-soft, rgba(56, 189, 248, .16));
}
.hil-textarea { resize: vertical; min-height: 76px; line-height: 1.5; }
.hil-preview-panel {
  margin-top: 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface2);
  overflow: hidden;
}
.hil-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 600;
  color: var(--purple, var(--accent));
  border-bottom: 1px solid var(--border);
}
.hil-preview-close { border: none; background: transparent; color: var(--text2); cursor: pointer; font-size: 15px; }
.hil-preview-body { padding: 10px 12px; font-size: 12px; line-height: 1.55; color: var(--text); max-height: 220px; overflow: auto; }
.hil-preview-body :deep(pre) { background: var(--surface); padding: 10px; border-radius: 6px; overflow-x: auto; border: 1px solid var(--border); }
.hil-preview-body :deep(code) { font-family: var(--font-mono, monospace); font-size: 12px; }
.hil-form-section { margin-bottom: 14px; }
.hil-form-section:last-child { margin-bottom: 0; }
.hil-section-title { font-size: 12px; font-weight: 700; color: var(--text2); text-transform: uppercase; letter-spacing: .4px; margin-bottom: 8px; }
.hil-field { margin-bottom: 12px; }
.hil-field:last-child { margin-bottom: 0; }
.hil-field-label { display: block; font-size: 13px; font-weight: 600; color: var(--text); margin-bottom: 6px; line-height: 1.4; }
.hil-required { color: var(--red); margin-left: 2px; }
.hil-card {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 10px 12px;
  margin-bottom: 8px;
  background: var(--surface);
}
.hil-card-label { font-size: 13px; color: var(--text); line-height: 1.45; }
.hil-card-actions { display: flex; gap: 6px; flex-shrink: 0; flex-wrap: wrap; }
.hil-card-opt { width: auto; padding: 6px 11px; }
.hil-card-opt.is-yes.selected { border-color: var(--green-border, var(--green)); background: var(--green-soft, var(--surface2)); }
.hil-card-opt.is-no.selected { border-color: var(--red-border, var(--red)); background: var(--red-soft, var(--surface2)); }
.hil-card-skip {
  border: 1px dashed var(--border);
  background: transparent;
  color: var(--text2);
  font-size: 12px;
  border-radius: 8px;
  padding: 6px 10px;
  cursor: pointer;
}
.hil-card-skip:hover:not(:disabled) { color: var(--text); border-color: var(--text2); }
.hil-message { font-size: 14px; color: var(--text); line-height: 1.55; white-space: pre-wrap; }
.hil-submessage { font-size: 12px; color: var(--text2); margin-top: 6px; line-height: 1.5; white-space: pre-wrap; }
.hil-tool-row { display: flex; align-items: center; gap: 6px; margin-top: 10px; font-size: 12px; color: var(--text2); }
.hil-tool-name { font-family: var(--font-mono, monospace); color: var(--accent); background: var(--surface2); padding: 1px 6px; border-radius: 4px; }
.hil-approval-input {
  margin: 10px 0 0;
  background: var(--surface2);
  border: 1px solid var(--border);
  border-radius: 7px;
  padding: 9px 11px;
  font-family: var(--font-mono, monospace);
  font-size: 11px;
  color: var(--text2);
  max-height: 150px;
  overflow: auto;
  white-space: pre-wrap;
  word-break: break-word;
}
.hil-hint { font-size: 12px; color: var(--text2); margin-top: 8px; }
.hil-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 11px 16px;
  border-top: 1px solid var(--border);
  background: var(--surface2);
}
.hil-btn {
  padding: 8px 16px;
  border-radius: 8px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text);
  transition: all .15s;
}
.hil-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.hil-btn:disabled { opacity: .45; cursor: not-allowed; }
.hil-btn-ghost { color: var(--text2); }
.hil-btn-primary, .hil-btn-approve {
  background: linear-gradient(135deg, var(--accent2, var(--accent)), var(--accent));
  border-color: transparent;
  color: #fff;
}
.hil-btn-primary:hover:not(:disabled), .hil-btn-approve:hover:not(:disabled) { color: #fff; opacity: .92; }
.hil-btn-danger {
  color: var(--red);
  border-color: color-mix(in srgb, var(--red) 45%, var(--border));
  background: color-mix(in srgb, var(--red) 10%, transparent);
}
.hil-btn-danger:hover:not(:disabled) { color: var(--red); border-color: var(--red); background: color-mix(in srgb, var(--red) 18%, transparent); }
</style>
