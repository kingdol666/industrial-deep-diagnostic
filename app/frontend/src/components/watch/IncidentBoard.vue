<template>
  <section class="incident-board" :aria-label="$t('lines.watch.incidents.title')">
    <header class="board-head">
      <h3>{{ $t('lines.watch.incidents.title') }}</h3>
      <button type="button" class="btn btn-sm" :disabled="loading" @click="load">{{ $t('common.refresh') }}</button>
    </header>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="!loading && !incidents.length" class="hint">{{ $t('lines.watch.incidents.empty') }}</p>

    <div class="lanes">
      <div v-for="lane in lanes" :key="lane.status" class="lane">
        <h4>{{ lane.label }} <span class="count">{{ byStatus(lane.status).length }}</span></h4>
        <article v-for="incident in byStatus(lane.status)" :key="incident.incident_id" class="incident-card">
          <button type="button" class="card-toggle" :aria-expanded="expanded === incident.incident_id" @click="toggle(incident)">
            <span class="sev" :class="incident.severity_peak">{{ label('severity', incident.severity_peak) }}</span>
            <strong>{{ incident.title }}</strong>
            <code>{{ incident.incident_id }}</code>
          </button>
          <div class="card-meta">
            <span>{{ $t('lines.watch.incidents.windows', { n: incident.windows_detected }) }}</span>
            <span v-if="incident.reopen_count">{{ $t('lines.watch.incidents.reopen', { n: incident.reopen_count }) }}</span>
            <span>{{ formatTime(incident.last_seen_at) }}</span>
          </div>

          <div v-if="expanded === incident.incident_id && detail" class="card-detail">
            <h5>{{ $t('lines.watch.incidents.decisions') }}</h5>
            <p v-if="!detail.decisions?.length" class="hint">{{ $t('lines.watch.incidents.noDecision') }}</p>
            <ol v-else class="chain">
              <li v-for="decision in detail.decisions" :key="decision.decision_id">
                <span class="status" :class="decision.status">{{ label('status', decision.status) }}</span>
                <b>{{ label('results.intentNames', decision.intent) }}</b>
                <small>{{ decision.reason }}</small>
                <small v-if="decision.dispatched_run_id">{{ $t('lines.watch.incidents.run') }}: <code>{{ decision.dispatched_run_id }}</code></small>
                <details>
                  <summary>{{ $t('lines.watch.incidents.why') }}</summary>
                  <ol class="trace">
                    <li v-for="(step, i) in decision.match_trace" :key="i">
                      {{ step.rule }} <span v-if="step.matched">✓</span> <span v-else>✗</span>
                      <span v-if="step.reason"> — {{ step.reason }}</span>
                    </li>
                  </ol>
                </details>
              </li>
            </ol>
            <div class="card-actions" v-if="canManage">
              <button type="button" class="btn btn-sm" :disabled="busy" @click="dispatchNow(incident)">
                {{ $t('lines.watch.incidents.dispatchNow') }}
              </button>
              <button type="button" class="btn btn-sm btn-danger" :disabled="busy" @click="close(incident)">
                {{ $t('lines.watch.incidents.close') }}
              </button>
            </div>
          </div>
        </article>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { parseTimestamp } from '../../utils/time.js';
import { api } from '../../api/index.js';

const props = defineProps({
  lineId: { type: String, required: true },
  canManage: { type: Boolean, default: false },
  refreshKey: { type: Number, default: 0 },
});
const emit = defineEmits(['changed']);
const { t, te, locale } = useI18n();

function label(namespace, value) {
  const key = namespace + '.' + String(value).toLowerCase();
  return te(key) ? t(key) : value;
}

const incidents = ref([]);
const expanded = ref(null);
const detail = ref(null);
const loading = ref(false);
const busy = ref(false);
const error = ref('');

const lanes = computed(() => [
  { status: 'open', label: t('lines.watch.incidents.open') },
  { status: 'analyzing', label: t('lines.watch.incidents.analyzing') },
  { status: 'advised', label: t('lines.watch.incidents.advised') },
  { status: 'resolved', label: t('lines.watch.incidents.resolved') },
]);

function byStatus(status) {
  if (status === 'resolved') {
    return incidents.value.filter((i) => ['resolved', 'auto_resolved', 'closed'].includes(i.status));
  }
  return incidents.value.filter((i) => i.status === status);
}

function formatTime(iso) {
  if (!iso) return '—';
  const d = parseTimestamp(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(locale.value);
}

async function load() {
  loading.value = true;
  error.value = '';
  try {
    const result = await api.listWatchIncidents(props.lineId);
    incidents.value = result.items ?? [];
    if (expanded.value && !incidents.value.some((i) => i.incident_id === expanded.value)) {
      expanded.value = null;
      detail.value = null;
    }
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.load');
  } finally {
    loading.value = false;
  }
}

async function toggle(incident) {
  if (expanded.value === incident.incident_id) {
    expanded.value = null;
    detail.value = null;
    return;
  }
  expanded.value = incident.incident_id;
  detail.value = await api.getIncident(incident.incident_id).catch(() => null);
}

async function close(incident) {
  busy.value = true;
  try {
    await api.closeIncident(incident.incident_id, null);
    await load();
    emit('changed');
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.action');
  } finally {
    busy.value = false;
  }
}

async function dispatchNow(incident) {
  busy.value = true;
  try {
    await api.dispatchIncidentNow(incident.incident_id);
    await load();
    if (expanded.value) detail.value = await api.getIncident(expanded.value).catch(() => detail.value);
    emit('changed');
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.action');
  } finally {
    busy.value = false;
  }
}

watch(() => [props.lineId, props.refreshKey], load, { immediate: true });
</script>

<style scoped>
.incident-board { display: flex; flex-direction: column; gap: 0.6rem; }
.board-head { display: flex; justify-content: space-between; align-items: center; }
.lanes { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 0.6rem; }
.lane { background: var(--surface2); border: 1px solid var(--border, #e5e7eb); border-radius: 10px; padding: 0.5rem; }
.lane h4 { margin: 0 0 0.4rem; font-size: 0.82rem; display: flex; justify-content: space-between; }
.count { color: var(--text3); }
.incident-card { background: var(--surface, #fff); border: 1px solid var(--border, #e5e7eb); border-radius: 8px; margin-bottom: 0.45rem; padding: 0.45rem; }
.card-toggle { display: flex; gap: 0.4rem; align-items: center; width: 100%; text-align: left; background: none; border: 0; cursor: pointer; font: inherit; }
.card-toggle strong { flex: 1; font-size: 0.82rem; word-break: break-all; }
.card-toggle code { font-size: 0.7rem; color: var(--text3); }
.sev { font-size: 0.65rem; padding: 0.1rem 0.35rem; border-radius: 999px; text-transform: uppercase; }
.sev.high { background: var(--red-fill); color: var(--red); }
.sev.warn { background: var(--accent-soft); color: var(--accent-bright); }
.card-meta { display: flex; gap: 0.6rem; flex-wrap: wrap; font-size: 0.72rem; color: var(--text3); }
.card-detail { margin-top: 0.4rem; border-top: 1px dashed var(--border, #e5e7eb); padding-top: 0.4rem; font-size: 0.78rem; }
.chain { margin: 0.2rem 0 0; padding-left: 1rem; display: flex; flex-direction: column; gap: 0.35rem; }
.chain li { display: flex; flex-direction: column; gap: 0.1rem; }
.status { font-size: 0.68rem; font-weight: 600; }
.status.pending { color: var(--accent-bright); }
.status.dispatched { color: var(--green); }
.status.suppressed { color: var(--accent); }
.status.failed { color: var(--red); }
.status.skipped { color: var(--text3); }
.trace { margin: 0.2rem 0; padding-left: 1rem; color: var(--text3); }
.card-actions { display: flex; gap: 0.4rem; margin-top: 0.4rem; }
.hint { color: var(--text3); font-size: 0.8rem; }
.error { color: var(--red); font-size: 0.8rem; }
</style>
