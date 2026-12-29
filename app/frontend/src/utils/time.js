import i18n from '../i18n/index.js';

// SQLite datetime('now') returns UTC without a zone. Preserve explicit ISO offsets.
export function parseTimestamp(ts) {
  const sqlite = typeof ts === 'string' && /^\d{4}-\d{2}-\d{2} \d\d:\d\d:\d\d(?:\.\d+)?$/.test(ts);
  return new Date(sqlite ? ts.replace(' ', 'T') + 'Z' : ts);
}

export function formatTime(ts) {
  if (ts == null || ts === '') return '';
  const d = parseTimestamp(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  const diff = Date.now() - d;
  const { t, locale } = i18n.global;
  if (diff < 0) return d.toLocaleString(locale.value);
  if (diff < 60000) return t('common.justNow');
  if (diff < 3600000) return t('common.minutesAgo', { n: Math.floor(diff / 60000) });
  if (diff < 86400000) return t('common.hoursAgo', { n: Math.floor(diff / 3600000) });
  return d.toLocaleDateString(locale.value);
}
