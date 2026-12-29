<template>
  <section class="work-panel watch-panel" :aria-label="$t('lines.watch.title')">
    <header class="panel-head">
      <div>
        <p class="eyebrow">{{ $t('lines.watch.kicker') }}</p>
        <h2>{{ $t('lines.watch.title') }}</h2>
        <p class="hint">{{ $t('lines.watch.hint') }}</p>
      </div>
      <div class="head-actions">
        <button type="button" class="btn btn-sm" :disabled="busy" @click="loadAll">{{ $t('common.refresh') }}</button>
        <button v-if="canManage" type="button" class="btn btn-sm btn-primary" :disabled="busy || !draft.task_brief"
          @click="enable">{{ armed ? $t('lines.watch.disable') : $t('lines.watch.enable') }}</button>
        <button v-if="canManage" type="button" class="btn btn-sm" :disabled="busy || !armed" @click="runNow">
          {{ $t('lines.watch.runNow') }}
        </button>
      </div>
    </header>

    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>

    <!-- Watchdog health -->
    <div class="watch-health" :class="{ paused: health.paused, armed: health.armed }">
      <strong>{{ $t('lines.watch.health.title') }}</strong>
      <span class="chip">{{ health.armed ? $t('lines.watch.health.armed') : (health.paused ? $t('lines.watch.health.paused') : $t('lines.watch.health.idle')) }}</span>
      <span v-if="schedule?.next_run_at"><b>{{ $t('lines.watch.health.nextRun') }}</b> {{ formatTime(schedule.next_run_at) }}</span>
      <span v-if="schedule?.last_status"><b>{{ $t('lines.watch.health.lastStatus') }}</b> {{ schedule.last_status }}</span>
      <span v-if="schedule?.last_error" class="err"><b>{{ $t('lines.watch.health.lastError') }}</b> {{ reasonLabel(schedule.last_error) }}</span>
      <span v-if="schedule?.cadence_seconds"><b>{{ $t('lines.watch.health.cadence') }}</b> {{ Math.round(schedule.cadence_seconds / 60) }}m</span>
      <span v-if="health.dataStale" class="err" data-testid="watch-health-empty-windows">
        <b>{{ $t('lines.watch.health.emptyWindows') }}</b> {{ health.emptyWindows }}
      </span>
    </div>

    <!-- Policy form -->
    <form class="policy-form" @submit.prevent="save">
      <label class="wide">
        {{ $t('lines.watch.taskBrief') }}
        <textarea v-model="draft.task_brief" rows="5" maxlength="2000" :disabled="!canManage"
          :placeholder="$t('lines.watch.taskBriefHint')"></textarea>
        <small class="hint">{{ $t('lines.watch.taskBriefHint') }}</small>
      </label>
      <div class="var-row">
        <span>{{ $t('lines.watch.insertVar') }}</span>
        <button v-for="v in templateVars" :key="v" type="button" class="btn btn-sm" :disabled="!canManage"
          @click="insertVar(v)">{{ varLabel(v) }}</button>
      </div>
      <div class="preview">
        <b>{{ $t('lines.watch.preview') }}</b>
        <pre>{{ renderedPreview }}</pre>
        <small v-if="unknownVars.length" class="hint warn">⚠ {{ unknownLabelText }}</small>
      </div>

      <div class="field-grid">
        <label>{{ $t('lines.watch.cadence') }}
          <input v-model.number="draft.cadence_minutes" type="number" min="5" max="10080" :disabled="!canManage" />
        </label>
        <label>{{ $t('lines.watch.windowRows') }}
          <input v-model.number="draft.window_rows" type="number" min="50" max="20000" :disabled="!canManage" />
        </label>
        <label>{{ $t('lines.watch.autoResolve') }}
          <input v-model.number="draft.auto_resolve_windows" type="number" min="1" max="50" :disabled="!canManage" />
        </label>
        <label>{{ $t('lines.watch.digestBudget') }}
          <input v-model.number="draft.session_digest_max_chars" type="number" min="400" max="8000" :disabled="!canManage" />
        </label>
        <label>{{ $t('lines.watch.tailEntries') }}
          <input v-model.number="draft.session_tail_entries" type="number" min="1" max="50" :disabled="!canManage" />
        </label>
        <label>{{ $t('lines.watch.notifyChannel') }}
          <select v-model="draft.notify_channel_id" :disabled="!canManage">
            <option :value="null">—</option>
            <option v-for="c in channels" :key="c.id" :value="c.id">{{ c.url }}</option>
          </select>
        </label>
      </div>

      <div class="quiet-row">
        <label class="inline">
          <input v-model="quietEnabled" type="checkbox" :disabled="!canManage" />
          {{ $t('lines.watch.quietHours') }}
        </label>
        <template v-if="quietEnabled">
          <label class="inline">{{ $t('lines.watch.quietStart') }}
            <input v-model="quietStart" type="time" :disabled="!canManage" />
          </label>
          <label class="inline">{{ $t('lines.watch.quietEnd') }}
            <input v-model="quietEnd" type="time" :disabled="!canManage" />
          </label>
        </template>
      </div>

      <button v-if="canManage" type="submit" class="btn btn-primary" :disabled="busy || !draft.task_brief">
        {{ $t('lines.watch.save') }}
      </button>
    </form>

    <IncidentBoard :line-id="lineId" :can-manage="canManage" :refresh-key="incidentsRevision" @changed="loadAll" />

    <WatchSessionThread :line-id="lineId" :refresh-key="sessionRevision" :can-manage="canManage" @compacted="loadAll" />

    <NotifyChannelCard v-if="canManage" :line-id="lineId" :channels="channels" @changed="loadAll" />
  </section>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { parseTimestamp } from '../../utils/time.js';
import { api } from '../../api/index.js';
import IncidentBoard from './IncidentBoard.vue';
import WatchSessionThread from './WatchSessionThread.vue';
import NotifyChannelCard from './NotifyChannelCard.vue';

const props = defineProps({
  lineId: { type: String, required: true },
  lineName: { type: String, default: '' },
  canManage: { type: Boolean, default: false },
});
const { t, locale } = useI18n();

const TEMPLATE_VARS = ['line_name', 'window_from', 'window_to', 'window_rows', 'session_digest', 'date'];
const templateVars = TEMPLATE_VARS;

const busy = ref(false);
const error = ref('');
const notice = ref('');
const overview = ref(null);
const channels = ref([]);
const incidentsRevision = ref(0);
const sessionRevision = ref(0);
const quietEnabled = ref(false);
const quietStart = ref('23:00');
const quietEnd = ref('06:00');

const draft = ref({
  task_brief: '', cadence_minutes: 15, window_rows: 240, auto_resolve_windows: 3,
  session_digest_max_chars: 1600, session_tail_entries: 8,
  quiet_hours: null, notify_channel_id: null,
});

const armed = computed(() => Boolean(overview.value?.policy?.enabled));
const schedule = computed(() => overview.value?.schedule ?? null);
const health = computed(() => {
  const h = overview.value?.health ?? {};
  return {
    armed: Boolean(h.armed), paused: Boolean(h.auto_paused),
    emptyWindows: Number(h.empty_windows) || 0, dataStale: Boolean(h.data_stale),
  };
});

/** A schedule's last skip/failure reason: known codes are translated, anything else shows as is. */
function reasonLabel(code) {
  const key = `lines.watch.health.reasons.${code}`;
  const label = t(key);
  return label === key ? code : label;
}

const renderedPreview = computed(() => {
  const name = props.lineName || '{{line_name}}';
  const brief = draft.value.task_brief || '';
  const sample = {
    line_name: name, window_from: '2026-12-12T08:00:00+08:00', window_to: '2026-12-12T12:00:00+08:00',
    window_rows: draft.value.window_rows ?? 240, session_digest: t('lines.watch.sampleDigest'), date: new Date().toISOString().slice(0, 10),
  };
  return brief.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g,
    (m, key) => (Object.hasOwn(sample, key) ? String(sample[key]) : m)) || t('lines.watch.previewEmpty');
});

const varLabel = (name) => `{{${name}}}`;

const unknownVars = computed(() => {
  const found = [...(draft.value.task_brief || '').matchAll(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g)]
    .map((m) => m[1]);
  return [...new Set(found)].filter((v) => !TEMPLATE_VARS.includes(v));
});
const unknownLabelText = computed(() => unknownVars.value.map((v) => varLabel(v)).join(' '));

function formatTime(iso) {
  if (!iso) return '—';
  const d = parseTimestamp(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(locale.value);
}

function applyPolicy(policy) {
  if (!policy) return;
  draft.value = {
    task_brief: policy.task_brief ?? '',
    cadence_minutes: policy.cadence_minutes ?? 15,
    window_rows: policy.window_rows ?? 240,
    auto_resolve_windows: policy.auto_resolve_windows ?? 3,
    session_digest_max_chars: policy.session_digest_max_chars ?? 1600,
    session_tail_entries: policy.session_tail_entries ?? 8,
    quiet_hours: policy.quiet_hours ?? null,
    notify_channel_id: policy.notify_channel_id ?? null,
  };
  quietEnabled.value = Boolean(policy.quiet_hours);
  if (policy.quiet_hours) {
    quietStart.value = policy.quiet_hours.start;
    quietEnd.value = policy.quiet_hours.end;
  }
}

async function loadAll() {
  busy.value = true;
  error.value = '';
  try {
    const data = await api.getWatchOverview(props.lineId);
    overview.value = data;
    applyPolicy(data.policy);
    const list = await api.listNotifyChannels(props.lineId);
    channels.value = list.items ?? [];
    incidentsRevision.value += 1;
    sessionRevision.value += 1;
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.load');
  } finally {
    busy.value = false;
  }
}

function insertVar(name) {
  draft.value.task_brief = `${draft.value.task_brief}${draft.value.task_brief ? ' ' : ''}{{${name}}}`;
}

async function save() {
  if (!draft.value.task_brief?.trim()) {
    error.value = t('lines.watch.errors.taskBriefRequired');
    return;
  }
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    const body = {
      ...draft.value,
      quiet_hours: quietEnabled.value ? { start: quietStart.value, end: quietEnd.value } : null,
    };
    const result = await api.saveWatchPolicy(props.lineId, body);
    applyPolicy(result.policy);
    notice.value = t('lines.watch.saved');
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.save');
  } finally {
    busy.value = false;
  }
}

async function enable() {
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    if (armed.value) {
      await api.disableWatch(props.lineId);
      notice.value = t('lines.watch.disarmed');
    } else {
      await api.enableWatch(props.lineId);
      notice.value = t('lines.watch.armed');
    }
    await loadAll();
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.enable');
  } finally {
    busy.value = false;
  }
}

async function runNow() {
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    const result = await api.runWatchNow(props.lineId);
    notice.value = t('lines.watch.runStarted', { run: result.run_id ?? result.status });
    sessionRevision.value += 1;
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.action');
  } finally {
    busy.value = false;
  }
}

watch(() => props.lineId, () => {
  overview.value = null;
  loadAll();
}, { immediate: true });
</script>

<style scoped>
.watch-panel { display: flex; flex-direction: column; gap: 1rem; }
.hint { color: var(--text3); font-size: 0.82rem; }
.hint.warn { color: var(--accent-bright); }
.head-actions { display: flex; gap: 0.5rem; flex-wrap: wrap; }
.watch-health {
  display: flex; gap: 0.9rem; align-items: center; flex-wrap: wrap;
  padding: 0.6rem 0.8rem; border-radius: 10px; border: 1px solid var(--border, #e5e7eb);
  background: var(--surface2); font-size: 0.85rem;
}
.watch-health.armed { border-color: var(--green-border); background: var(--green-soft); }
.watch-health.paused { border-color: var(--red-border); background: var(--red-soft); }
.watch-health .chip { font-weight: 600; }
.watch-health .err { color: var(--red); }
.policy-form { display: flex; flex-direction: column; gap: 0.7rem; }
.policy-form label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.85rem; font-weight: 600; }
.policy-form textarea, .policy-form input, .policy-form select {
  font: inherit; font-weight: 400; padding: 0.45rem 0.55rem; border-radius: 8px;
  border: 1px solid var(--border, #d1d5db); background: var(--surface, #fff);
}
.field-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 0.6rem; }
.var-row { display: flex; gap: 0.35rem; align-items: center; flex-wrap: wrap; font-size: 0.8rem; }
.preview pre {
  white-space: pre-wrap; word-break: break-word; background: var(--surface2);
  border: 1px dashed var(--border, #d1d5db); border-radius: 8px; padding: 0.6rem; font-size: 0.8rem;
}
.quiet-row { display: flex; gap: 1rem; align-items: center; flex-wrap: wrap; font-size: 0.85rem; }
.quiet-row .inline { flex-direction: row; align-items: center; gap: 0.4rem; display: inline-flex; }
.notice { color: var(--green); font-size: 0.85rem; }
.error { color: var(--red); font-size: 0.85rem; }
</style>
