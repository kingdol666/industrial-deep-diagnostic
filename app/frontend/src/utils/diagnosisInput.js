// A plant API parses wall-clock text in its own timezone. Use UTC only to
// compare the typed fields without applying the operator's browser offset.
export function onlineTimeRange({ mode, hours, start, end }) {
  if (mode === 'hours') {
    if (hours === '') return {};
    const value = Number(hours);
    if (!Number.isFinite(value) || value < 0.1 || value > 720) {
      return { error: 'workbench.onlineSource.invalidHours' };
    }
    return { range: { hours: value } };
  }

  const duration = Date.parse(end + 'Z') - Date.parse(start + 'Z');
  if (!Number.isFinite(duration) || duration <= 0) return { error: 'workbench.onlineSource.invalidRange' };
  if (duration > 720 * 3600000) return { error: 'workbench.onlineSource.rangeLimit' };
  const wallClock = value => value.replace('T', ' ') + (value.length === 16 ? ':00' : '');
  return { range: { start: wallClock(start), end: wallClock(end) } };
}

// Windows exports use backslashes. Secondary reports may be in a subfolder.
export function reportDirectoryName(reportPath, workspacePath = '') {
  const file = String(reportPath || '').split(/[/\\]/);
  const parts = file.length > 1 ? file : String(workspacePath || '').split(/[/\\]/).filter(Boolean);
  const marker = parts.lastIndexOf('diagnostic-runs');
  if (marker >= 0) return parts[marker + 1] || '';
  return parts.at(file.length > 1 ? -2 : -1) || '';
}
