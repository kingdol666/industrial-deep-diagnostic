<template>
  <section class="session-thread" :aria-label="$t('lines.watch.session.title')">
    <header class="thread-head">
      <h3>{{ $t('lines.watch.session.title') }}</h3>
      <div class="thread-actions">
        <button type="button" class="btn btn-sm" :disabled="loading" @click="load(true)">{{ $t('common.refresh') }}</button>
        <button v-if="canManage" type="button" class="btn btn-sm" :disabled="busy" @click="compact">
          {{ $t('lines.watch.session.compact') }}
        </button>
      </div>
    </header>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="!loading && !entries.length" class="hint">{{ $t('lines.watch.session.empty') }}</p>

    <div v-if="digest?.text" class="digest">
      <b>{{ $t('lines.watch.session.digest') }}</b>
      <pre>{{ digest.text }}</pre>
    </div>

    <ol class="entries">
      <template v-for="entry in entries" :key="entry.seq">
        <li v-if="entry.kind === 'compaction'" class="compaction">
          <details>
            <summary>
              {{ $t('lines.watch.session.compaction', {
                from: entry.content?.input?.from_seq ?? '?', to: entry.content?.input?.to_seq ?? '?',
                n: entry.content?.input?.count ?? '?',
              }) }}
            </summary>
            <pre>{{ entry.text }}</pre>
            <details v-if="entry.digest_snapshot" class="snap">
              <summary>{{ $t('lines.watch.session.digestSnapshot') }}</summary>
              <pre>{{ JSON.stringify(entry.digest_snapshot.stats ?? entry.digest_snapshot, null, 2) }}</pre>
            </details>
          </details>
        </li>
        <li v-else class="entry" :class="entry.kind">
          <header>
            <span class="kind">{{ $t(`lines.watch.session.kinds.${entry.kind}`) }}</span>
            <span class="seq">#{{ entry.seq }}</span>
            <span class="at">{{ formatTime(entry.created_at) }}</span>
            <strong>{{ entry.title }}</strong>
          </header>
          <p class="body">{{ entry.text }}</p>
          <details v-if="entry.digest_snapshot" class="snap">
            <summary>{{ $t('lines.watch.session.digestSnapshot') }}</summary>
            <pre>{{ JSON.stringify(entry.digest_snapshot.stats ?? entry.digest_snapshot, null, 2) }}</pre>
          </details>
          <div v-if="hasRefs(entry)" class="refs">
            <span>{{ $t('lines.watch.session.refs') }}:</span>
            <code v-if="entry.refs?.run_id">{{ entry.refs.run_id }}</code>
            <code v-if="entry.refs?.incident_id">{{ entry.refs.incident_id }}</code>
            <code v-if="entry.refs?.decision_id">{{ entry.refs.decision_id }}</code>
            <code v-if="entry.refs?.dispatched_run_id">→ {{ entry.refs.dispatched_run_id }}</code>
          </div>
        </li>
      </template>
    </ol>

    <button v-if="hasMore" type="button" class="btn btn-sm" :disabled="loading" @click="load(false)">
      {{ $t('lines.watch.session.loadMore') }}
    </button>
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
const emit = defineEmits(['compacted']);
const { t, locale } = useI18n();

const PAGE = 30;
const entries = ref([]);
const page = ref(1);
const total = ref(0);
const loading = ref(false);
const busy = ref(false);
const error = ref('');
const digest = ref(null);
const hasMore = computed(() => entries.value.length < total.value);

function formatTime(iso) {
  if (!iso) return '—';
  const d = parseTimestamp(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(locale.value);
}

function hasRefs(entry) {
  const refs = entry.refs ?? {};
  return Boolean(refs.run_id || refs.incident_id || refs.decision_id || refs.dispatched_run_id);
}

async function load(reset) {
  loading.value = true;
  error.value = '';
  try {
    if (reset) {
      page.value = 1;
      entries.value = [];
    }
    const result = await api.getWatchSession(props.lineId, { page: page.value, page_size: PAGE });
    const items = result.items ?? [];
    entries.value = reset ? items : [...entries.value, ...items];
    total.value = result.total ?? entries.value.length;
    page.value += 1;
    digest.value = await api.getWatchDigest(props.lineId).catch(() => digest.value);
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.load');
  } finally {
    loading.value = false;
  }
}

async function compact() {
  busy.value = true;
  error.value = '';
  try {
    await api.compactWatchSession(props.lineId);
    await load(true);
    emit('compacted');
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.action');
  } finally {
    busy.value = false;
  }
}

watch(() => [props.lineId, props.refreshKey], () => load(true), { immediate: true });
</script>

<style scoped>
.session-thread { display: flex; flex-direction: column; gap: 0.5rem; }
.thread-head { display: flex; justify-content: space-between; align-items: center; }
.thread-actions { display: flex; gap: 0.4rem; }
.digest pre {
  white-space: pre-wrap; background: var(--surface2); border: 1px dashed var(--border, #d1d5db);
  border-radius: 8px; padding: 0.5rem; font-size: 0.75rem; max-height: 220px; overflow: auto;
}
.entries { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.45rem; }
.entry {
  border: 1px solid var(--border, #e5e7eb); border-left: 3px solid #6366f1;
  border-radius: 8px; padding: 0.45rem 0.6rem; background: var(--surface, #fff);
}
.entry.cycle { border-left-color: #2563eb; }
.entry.dispatch { border-left-color: #7c3aed; }
.entry.incident { border-left-color: #ea580c; }
.entry.system { border-left-color: #9ca3af; }
.entry header { display: flex; gap: 0.5rem; align-items: baseline; flex-wrap: wrap; font-size: 0.75rem; }
.entry .kind { font-weight: 600; }
.entry .seq, .entry .at { color: var(--text3); }
.entry .body { margin: 0.25rem 0 0; font-size: 0.8rem; white-space: pre-wrap; word-break: break-word; }
.entry .refs { display: flex; gap: 0.35rem; flex-wrap: wrap; margin-top: 0.3rem; font-size: 0.7rem; color: var(--text3); }
.compaction summary { cursor: pointer; font-size: 0.75rem; color: #6b7280; }
.compaction pre { white-space: pre-wrap; font-size: 0.72rem; background: #fafafa; padding: 0.4rem; border-radius: 6px; }
.hint { color: var(--text3); font-size: 0.8rem; }
.error { color: var(--red); font-size: 0.8rem; }
</style>
