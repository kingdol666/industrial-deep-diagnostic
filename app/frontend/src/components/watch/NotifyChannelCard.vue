<template>
  <section class="notify-card" :aria-label="$t('lines.watch.notify.title')">
    <header class="notify-head">
      <h3>{{ $t('lines.watch.notify.title') }}</h3>
      <button type="button" class="btn btn-sm" :disabled="busy" @click="showForm = !showForm">
        {{ $t('lines.watch.notify.add') }}
      </button>
    </header>
    <p v-if="error" class="error" role="alert">{{ error }}</p>
    <p v-if="notice" class="notice" role="status">{{ notice }}</p>
    <p v-if="!channels.length" class="hint">{{ $t('lines.watch.notify.empty') }}</p>

    <ul class="channel-list">
      <li v-for="channel in channels" :key="channel.id">
        <code>{{ channel.url }}</code>
        <span class="events">{{ channel.events.join(', ') }}</span>
        <span class="enabled" :class="{ off: !channel.enabled }">{{ $t('lines.watch.notify.enabled') }}</span>
        <button type="button" class="btn btn-sm" :disabled="busy" @click="test(channel)">
          {{ $t('lines.watch.notify.test') }}
        </button>
        <button type="button" class="btn btn-sm btn-danger" :disabled="busy" @click="remove(channel)">
          {{ $t('lines.watch.notify.remove') }}
        </button>
      </li>
    </ul>

    <form v-if="showForm" class="notify-form" @submit.prevent="create">
      <label>{{ $t('lines.watch.notify.url') }}
        <input v-model.trim="form.url" type="url" required placeholder="https://…" />
      </label>
      <label>{{ $t('lines.watch.notify.secret') }}
        <input v-model.trim="form.secret" type="password" required minlength="8" />
      </label>
      <fieldset>
        <legend>{{ $t('lines.watch.notify.events') }}</legend>
        <label v-for="event in events" :key="event" class="inline">
          <input v-model="form.events" type="checkbox" :value="event" /> {{ event }}
        </label>
      </fieldset>
      <button type="submit" class="btn btn-primary" :disabled="busy || !form.url || form.secret.length < 8">
        {{ $t('lines.watch.notify.add') }}
      </button>
    </form>
  </section>
</template>

<script setup>
import { reactive, ref } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../../api/index.js';

const props = defineProps({
  lineId: { type: String, required: true },
  channels: { type: Array, default: () => [] },
});
const emit = defineEmits(['changed']);
const { t } = useI18n();

const events = ['incident_update', 'dispatch_update', 'watch_cycle', 'watch_health'];
const showForm = ref(false);
const busy = ref(false);
const error = ref('');
const notice = ref('');
const form = reactive({ url: '', secret: '', events: ['incident_update', 'dispatch_update'] });

async function create() {
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    await api.createNotifyChannel(props.lineId, { ...form });
    form.url = '';
    form.secret = '';
    showForm.value = false;
    emit('changed');
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.action');
  } finally {
    busy.value = false;
  }
}

async function test(channel) {
  busy.value = true;
  error.value = '';
  notice.value = '';
  try {
    const result = await api.testNotifyChannel(props.lineId, channel.id);
    notice.value = result.delivered
      ? t('lines.watch.notify.delivered', { attempts: result.attempts })
      : `${t('lines.watch.notify.failed')}: ${result.error ?? ''}`;
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.action');
  } finally {
    busy.value = false;
  }
}

async function remove(channel) {
  busy.value = true;
  error.value = '';
  try {
    await api.deleteNotifyChannel(props.lineId, channel.id);
    emit('changed');
  } catch (err) {
    error.value = err.message || t('lines.watch.errors.action');
  } finally {
    busy.value = false;
  }
}
</script>

<style scoped>
.notify-card { display: flex; flex-direction: column; gap: 0.5rem; }
.notify-head { display: flex; justify-content: space-between; align-items: center; }
.channel-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.35rem; }
.channel-list li { display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; font-size: 0.78rem; }
.channel-list code { word-break: break-all; }
.events { color: var(--muted, #6b7280); font-size: 0.7rem; }
.enabled { color: #15803d; font-size: 0.7rem; }
.enabled.off { color: #9ca3af; }
.notify-form { display: flex; flex-direction: column; gap: 0.5rem; }
.notify-form label { display: flex; flex-direction: column; gap: 0.2rem; font-size: 0.8rem; font-weight: 600; }
.notify-form input { font: inherit; font-weight: 400; padding: 0.4rem 0.5rem; border-radius: 8px; border: 1px solid var(--border, #d1d5db); }
.notify-form fieldset { border: 1px solid var(--border, #e5e7eb); border-radius: 8px; display: flex; gap: 0.8rem; flex-wrap: wrap; }
.notify-form .inline { flex-direction: row; align-items: center; display: inline-flex; gap: 0.3rem; font-weight: 400; }
.hint { color: var(--muted, #6b7280); font-size: 0.8rem; }
.notice { color: #15803d; font-size: 0.8rem; }
.error { color: #b91c1c; font-size: 0.8rem; }
</style>
