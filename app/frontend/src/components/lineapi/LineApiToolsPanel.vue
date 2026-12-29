<template>
  <!-- Tool list of one line: metadata, credential state (references only),
       last call, enable/disable, test call, pull, edit, delete — plus the
       data-cache cleanup card. File-managed tools are read-only here. -->
  <section class="work-panel lineapi-panel" data-testid="lineapi-panel">
    <header class="panel-head">
      <div>
        <p class="eyebrow">{{ $t('lines.lineapi.kicker') }}</p>
        <h2>{{ $t('lines.lineapi.title') }}</h2>
        <p class="hint">{{ $t('lines.lineapi.hint') }}</p>
        <p class="hint line-default-hint" data-testid="lineapi-default-hint">{{ $t('lines.lineapi.lineDefaultHint') }}</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-sm" :disabled="busy" @click="load">{{ $t('common.refresh') }}</button>
        <button v-if="canManage" type="button" class="btn btn-sm btn-primary" data-testid="lineapi-new" @click="editing = 'new'">
          {{ $t('lines.lineapi.newTool') }}
        </button>
      </div>
    </header>

    <p v-if="!canManage" class="hint">{{ $t('lines.lineapi.readOnly') }}</p>
    <p v-if="error" class="error" role="alert">{{ error }}<template v-if="errorHint"> — {{ errorHint }}</template></p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <LineApiToolEditor
      v-if="editing"
      :line-id="lineId"
      :tool="editing === 'new' ? null : editing"
      @saved="onSaved"
      @cancel="editing = null"
      @pulled="onPulled"
      @use-in-diagnosis="onUseInDiagnosis"
    />

    <p v-else-if="!tools.length" class="empty-state" data-testid="lineapi-empty">{{ $t('lines.lineapi.empty') }}</p>

    <ul v-else class="tool-list">
      <li
        v-for="tool in tools"
        :key="tool.tool_id"
        class="tool-card"
        :class="{ off: !tool.enabled }"
        :data-testid="`lineapi-tool-${tool.tool_id}`"
      >
        <div class="tool-main">
          <p class="tool-title">
            <strong>{{ tool.name }}</strong>
            <code>{{ tool.tool_id }}</code>
            <span class="badge" :class="tool.managed === 'file' ? 'badge-purple' : 'badge-blue'">
              {{ $t(`lines.lineapi.managed.${tool.managed}`) }}
            </span>
            <span class="badge badge-neutral">{{ $t(`lines.lineapi.profile.${tool.profile}`) }}</span>
            <span class="badge" :class="tool.enabled ? 'badge-green' : 'badge-neutral'">
              {{ tool.enabled ? $t('lines.lineapi.enabled') : $t('lines.lineapi.disabled') }}
            </span>
            <span
              v-if="tool.auto_default" class="badge badge-green" :data-testid="`lineapi-default-${tool.tool_id}`"
            >{{ $t('lines.lineapi.lineDefaultBadge') }}</span>
          </p>
          <p class="hint">{{ tool.description }}</p>
          <p class="mono tool-url"><b>{{ tool.method }}</b> {{ tool.url }}</p>
          <p class="hint tool-meta">
            <template v-if="tool.auth_state?.length">
              {{ $t('lines.lineapi.authState') }}:
              <span v-for="entry in tool.auth_state" :key="entry.ref" class="badge" :class="entry.set ? 'badge-green' : 'badge-red'">
                {{ entry.ref }}{{ entry.set ? '' : ` (${$t('lines.lineapi.authMissing')})` }}
              </span>
            </template>
            <span v-if="tool.time_range">{{ $t('lines.lineapi.defaultHours', { hours: tool.time_range.default_hours }) }}</span>
            <!-- The calling standard at a glance: what the Agent supplies (required starred), what is fixed, what the window fills. -->
            <span v-if="tool.agent_params" class="tool-standard" :data-testid="`lineapi-standard-${tool.tool_id}`">
              {{ $t('lines.lineapi.standardBrief', {
                agent: tool.agent_params.length, required: tool.required_params.length,
                fixed: tool.fixed?.params?.length || 0, auto: tool.auto?.length || 0,
              }) }}
              <span
                v-for="param in tool.agent_params" :key="param.name" class="std-param" :class="{ req: param.required }"
                :title="param.description" :data-testid="`lineapi-agent-param-${tool.tool_id}-${param.name}`"
              >{{ param.label || param.name }}{{ param.required ? '*' : '' }}</span>
            </span>
            <span v-if="tool.last_call">
              {{ $t('lines.lineapi.lastCall') }}:
              <b :class="tool.last_call.ok ? 'ok' : 'err'">{{ tool.last_call.ok ? 'OK' : tool.last_call.code }}</b>
              {{ formatTime(tool.last_call.created_at) }}
            </span>
          </p>
        </div>
        <div class="tool-actions">
          <button v-if="canManage" type="button" class="btn btn-sm" :data-testid="`lineapi-test-${tool.tool_id}`" @click="trying = tool">
            {{ $t('lines.lineapi.test') }}
          </button>
          <button v-if="canRun" type="button" class="btn btn-sm" :data-testid="`lineapi-pull-${tool.tool_id}`" @click="trying = tool">
            {{ $t('lines.lineapi.pull') }}
          </button>
          <button
            v-if="canManage"
            type="button" class="btn btn-sm" :disabled="busy"
            :data-testid="`lineapi-toggle-${tool.tool_id}`"
            @click="toggle(tool)"
          >
            {{ tool.enabled ? $t('lines.lineapi.disable') : $t('lines.lineapi.enable') }}
          </button>
          <button
            v-if="canManage && tool.managed === 'ui'"
            type="button" class="btn btn-sm" :data-testid="`lineapi-edit-${tool.tool_id}`"
            @click="startEdit(tool)"
          >
            {{ $t('lines.lineapi.edit') }}
          </button>
          <button
            v-if="canManage && tool.managed === 'ui'"
            type="button" class="btn btn-sm btn-danger" :disabled="busy"
            :data-testid="`lineapi-remove-${tool.tool_id}`"
            @click="remove(tool)"
          >
            {{ $t('lines.lineapi.remove') }}
          </button>
        </div>
      </li>
    </ul>

    <LineApiTryCard
      v-if="trying"
      :line-id="lineId"
      :tool="trying"
      :can-manage="canManage"
      :can-run="canRun"
      @pulled="onPulled"
      @use-in-diagnosis="onUseInDiagnosis"
      @close="trying = null"
    />

    <LineApiCacheCard :line-id="lineId" :can-manage="canManage" :refresh-key="cacheRevision" />
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { parseTimestamp } from '../../utils/time.js';
import { api } from '../../api/index.js';
import LineApiToolEditor from './LineApiToolEditor.vue';
import LineApiTryCard from './LineApiTryCard.vue';
import LineApiCacheCard from './LineApiCacheCard.vue';

const props = defineProps({
  lineId: { type: String, required: true },
  memberRole: { type: String, default: 'read' },
});
// `use-in-diagnosis`: { lineId, sourceId } — the bench hands this line and this
// tool to the diagnosis workbench (the page forwards it to the app shell).
const emit = defineEmits(['use-in-diagnosis']);
const { t, locale } = useI18n();

// `manage` may configure and run test calls; `run` may pull; `read` only looks.
const canManage = computed(() => props.memberRole === 'manage');
const canRun = computed(() => ['manage', 'run'].includes(props.memberRole));

const tools = ref([]);
const busy = ref(false);
const error = ref('');
const errorHint = ref('');
const notice = ref('');
/** null | 'new' | a list-view tool being edited */
const editing = ref(null);
const trying = ref(null);
const cacheRevision = ref(0);

function showError(err, fallback) {
  error.value = err?.message || fallback;
  errorHint.value = err?.hint || '';
}

function formatTime(iso) {
  if (!iso) return '';
  const d = parseTimestamp(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(locale.value);
}

async function load() {
  busy.value = true;
  error.value = '';
  errorHint.value = '';
  try {
    tools.value = await api.listLineApiTools(props.lineId);
  } catch (err) {
    showError(err, t('lines.lineapi.errors.load'));
  } finally {
    busy.value = false;
  }
}

function startEdit(tool) {
  error.value = '';
  errorHint.value = '';
  notice.value = '';
  editing.value = tool;
}

async function onSaved({ stay = false, toolId = null } = {}) {
  notice.value = t('lines.lineapi.saved');
  await load();
  if (stay && toolId) {
    // Saved from the test bench: stay on the tool so the bench can go on
    // (pull, use in diagnosis) instead of dropping back to the list.
    editing.value = tools.value.find((tool) => tool.tool_id === toolId) || null;
  } else {
    editing.value = null;
  }
}

function onUseInDiagnosis({ lineId, sourceId, sourceRange }) {
  error.value = '';
  errorHint.value = '';
  notice.value = '';
  emit('use-in-diagnosis', { lineId, sourceId, sourceRange });
}

async function toggle(tool) {
  busy.value = true;
  error.value = '';
  errorHint.value = '';
  notice.value = '';
  try {
    await api.updateLineApiTool(props.lineId, tool.tool_id, { enabled: !tool.enabled });
    notice.value = tool.enabled ? t('lines.lineapi.disabledOk') : t('lines.lineapi.enabledOk');
    await load();
  } catch (err) {
    showError(err, t('lines.lineapi.errors.action'));
  } finally {
    busy.value = false;
  }
}

async function remove(tool) {
  if (!window.confirm(t('common.confirm'))) return;
  busy.value = true;
  error.value = '';
  errorHint.value = '';
  notice.value = '';
  try {
    await api.deleteLineApiTool(props.lineId, tool.tool_id);
    notice.value = t('lines.lineapi.removed');
    await load();
  } catch (err) {
    showError(err, t('lines.lineapi.errors.remove'));
  } finally {
    busy.value = false;
  }
}

function onPulled() {
  cacheRevision.value += 1;
}

watch(() => props.lineId, load, { immediate: true });
</script>

<style scoped>
.lineapi-panel { display: flex; flex-direction: column; gap: 1rem; }
.hint { color: var(--text3); font-size: 0.82rem; margin: 0; }
.head-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
.notice { color: var(--green); font-size: 0.85rem; margin: 0; }
.error { color: var(--red); font-size: 0.85rem; margin: 0; }
.tool-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.6rem; }
.tool-card {
  display: flex; gap: 0.8rem; justify-content: space-between; align-items: flex-start;
  padding: 0.7rem 0.8rem; border-radius: 10px; border: 1px solid var(--border, #e5e7eb);
  background: var(--surface, #fff);
}
.tool-card.off { opacity: 0.72; }
.tool-main { min-width: 0; display: flex; flex-direction: column; gap: 0.25rem; }
.tool-title { margin: 0; display: flex; gap: 0.4rem; align-items: center; flex-wrap: wrap; font-size: 0.9rem; }
.tool-title code { font-size: 0.74rem; color: var(--text3); }
.tool-url { margin: 0; font-size: 0.76rem; word-break: break-all; }
.tool-meta { display: flex; gap: 0.6rem; flex-wrap: wrap; align-items: center; }
.tool-meta .ok { color: var(--green); }
.tool-meta .err { color: var(--red); }
.tool-standard { display: inline-flex; gap: 0.25rem; flex-wrap: wrap; align-items: center; }
.std-param {
  font-family: var(--font-mono); font-size: 0.72rem; padding: 0 0.35rem; border-radius: 6px;
  background: color-mix(in srgb, var(--accent) 14%, var(--surface2)); color: var(--text);
}
.std-param.req { font-weight: 700; }
.tool-actions { display: flex; gap: 0.35rem; flex-wrap: wrap; justify-content: flex-end; max-width: 46%; }
@media (max-width: 900px) {
  .tool-card { flex-direction: column; }
  .tool-actions { max-width: none; justify-content: flex-start; }
}
</style>
