import i18n from '../i18n/index.js';

export function normalizeRunSummary(run) {
  if (!run) return null;

  return {
    ...run,
    run_id: run.run_id || run.runId || null,
    session_id: run.session_id || run.sessionId || null,
    scene_name: run.scene_name || run.sceneName || '',
    judge_verdict: run.judge_verdict || run.verdict || null,
    report_path: run.report_path || run.reportPath || null,
    workspace_path: run.workspace_path || run.workspacePath || null,
    error_message: run.error_message || run.errorMessage || null,
    engineStatus: run.engineStatus || run.liveStatus || run.status || 'pending',
    created_at: run.created_at || run.createdAt || null,
    completed_at: run.completed_at || run.completedAt || null,
  };
}

export function getEffectiveRunStatus(run) {
  const normalized = normalizeRunSummary(run);
  return normalized?.engineStatus || normalized?.status || 'pending';
}

/**
 * Map a run status to an i18n key suffix.
 * Statuses not in the map fall back to 'unknown'.
 */
function statusKey(status) {
  const keys = ['completed', 'running', 'awaiting_input', 'pending', 'queued', 'failed', 'stopped', 'expired', 'in_progress', 'draft', 'active'];
  return keys.includes(status) ? status : 'unknown';
}

export function getRunStatusLabel(runOrStatus) {
  const status = typeof runOrStatus === 'string'
    ? runOrStatus
    : getEffectiveRunStatus(runOrStatus);
  return i18n.global.t(`status.${statusKey(status)}`);
}

export function getHarnessStatusLabel(status) {
  if (!status) return '—';
  const key = 'harness.status_' + status.toLowerCase();
  return i18n.global.te(key) ? i18n.global.t(key) : status;
}

export function getVerdictLabel(verdict) {
  const raw = String(verdict || '').trim();
  if (!raw) return '';
  const { t, te } = i18n.global;
  // Only translate the artifact conventions in intent-outcome.service.mjs.
  // Unrecognized evidence, design names and custom conclusions stay verbatim.
  const [code, detail, extra] = raw.split(' · ');
  if (extra !== undefined) return raw;
  const key = 'verdict.' + code.toLowerCase();
  const label = /^[a-z_]+$/i.test(code) && te(key) ? t(key) : code;
  if (!detail) return code === '无法评估' ? t('verdict.insufficient') : label;
  const grade = { '稳定': 'stable', '亚稳定': 'sub_stable', '波动': 'fluctuating', '不稳定': 'unstable' };
  if (/^[ABCD]$/.test(code) && Object.hasOwn(grade, detail)) {
    return code + ' · ' + t('verdict.' + grade[detail]);
  }
  const count = detail.match(/^(\d+) (alerts?|playbooks?|actions?)$/);
  if (count) {
    const key = count[2].startsWith('alert') ? 'results.alertCount'
      : count[2].startsWith('playbook') ? 'verdict.playbooks' : 'verdict.actions';
    return label + ' · ' + t(key, { n: count[1] });
  }
  const round = detail.match(/^round (\d+)$/);
  return round ? label + ' · ' + t('verdict.round', { n: round[1] }) : raw;
}

// Judge codes vary in case. Specialist verdicts carry a grade plus an original
// artifact summary (e.g. "A · rsm_ccd"). Keep unknown phases neutral.
export function getVerdictTone(verdict) {
  const raw = String(verdict || '').trim();
  if (/^(PASS|ENDORSED|ok|A|playbook_hit)\b/i.test(raw)) return 'green';
  if (/^(CONDITIONAL|NEEDS_REPAIR|warn|B|C|direction_only|fallback_generic)\b/i.test(raw)) return 'yellow';
  if (/^(FAIL|FAILED|REJECTED|alert|D|no_playbook_hit)\b/i.test(raw)) return 'red';
  return 'neutral';
}

export function getRunStatusBadgeClass(runOrStatus) {
  const status = typeof runOrStatus === 'string'
    ? runOrStatus
    : getEffectiveRunStatus(runOrStatus);

  switch (status) {
    case 'completed': return 'badge-green';
    case 'running': return 'badge-blue';
    case 'awaiting_input': return 'badge-purple';
    // pending / queued / stopped / expired are not warnings: a queued run (concurrency
    // FIFO), a deliberate stop and an orphaned never-executed run all stay
    // neutral so amber keeps its meaning (live) and red keeps failure. Before
    // this, a 100-row task list rendered twenty amber PENDING chips and the
    // accent meant nothing.
    case 'pending': return 'badge-neutral';
    case 'queued': return 'badge-neutral';
    case 'failed': return 'badge-red';
    case 'stopped': return 'badge-neutral';
    case 'expired': return 'badge-neutral';
    default: return '';
  }
}

export function getRunWorkspaceName(run) {
  const normalized = normalizeRunSummary(run);
  if (!normalized) return '';

  const reportPath = normalized.report_path || '';
  if (reportPath.includes('/')) {
    return reportPath.split('/').slice(-2, -1)[0] || '';
  }

  const workspacePath = normalized.workspace_path || '';
  if (workspacePath.includes('/')) {
    return workspacePath.split('/').pop() || '';
  }

  if (normalized.name) return normalized.name;
  return '';
}

export function isTerminalRunStatus(runOrStatus) {
  const status = typeof runOrStatus === 'string'
    ? runOrStatus
    : getEffectiveRunStatus(runOrStatus);
  return ['completed', 'failed', 'stopped'].includes(status);
}

const ERROR_DISPLAY_MAX = 140;

function tryParseJsonObject(text) {
  if (!text.startsWith('{') && !text.startsWith('[')) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Human-readable one-line rendering of a failed run's error_message. Raw
 * values often look like `Query stopped: {"error":{"message":"..."}}` — a
 * JSON blob unusable in a table cell. Extract the nested message, keep the
 * upstream HTTP status when the text carries one, then truncate for display;
 * the full text stays available to the row via the title attribute.
 */
export function formatRunErrorMessage(raw) {
  if (raw == null) return '';
  let text = String(raw).trim();
  if (!text) return '';

  // Strip a leading transport prefix, e.g. `Query stopped: {...}`.
  text = text.replace(/^Query stopped:\s*/i, '');

  // Prefer the human message nested inside a JSON error blob.
  const parsed = tryParseJsonObject(text);
  if (parsed && typeof parsed === 'object') {
    const nested = parsed.error && typeof parsed.error === 'object' ? parsed.error.message : null;
    const message = typeof nested === 'string' && nested.trim() ? nested : parsed.message;
    if (typeof message === 'string' && message.trim()) text = message.trim();
  }

  // Keep the upstream status visible when the message references it.
  const statusMatch = text.match(/upstream_status: HTTP (\d+)/);
  if (statusMatch) text = `HTTP ${statusMatch[1]}: ${text}`;

  if (text.length > ERROR_DISPLAY_MAX) {
    text = `${text.slice(0, ERROR_DISPLAY_MAX - 3)}...`;
  }
  return text;
}

export function isActiveRunStatus(runOrStatus) {
  const status = typeof runOrStatus === 'string'
    ? runOrStatus
    : getEffectiveRunStatus(runOrStatus);
  return ['running', 'awaiting_input'].includes(status);
}
