import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

// Old alerts identify a file. Only examine known artifacts inside this run,
// never an arbitrary path from agent-authored content.
function readArtifact(root, name) {
  try {
    const file = realpathSync(join(root, name));
    if (!file.startsWith(root + sep) || statSync(file).size > 32 * 1024 * 1024) return null;
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return null; }
}

export function sameWatchInput(alert, baseline) {
  if (alert?.mode !== 'watch' || alert.baseline?.mode !== 'prior') return false;
  const input = alert.source?.sha256;
  return Boolean(input && [
    alert.baseline.history_csv_sha256,
    baseline?.generated_from?.history_csv_sha256,
    baseline?.provenance?.input_sha256,
  ].includes(input));
}

export function watchEvidenceIssue(runDir) {
  const root = realpathSync(runDir);
  const alert = readArtifact(root, 'sentinel/alert.json');
  if (!alert?.source || !Array.isArray(alert.alerts) || !['prior', 'self'].includes(alert.baseline?.mode)) {
    return 'invalid_watch_alert';
  }
  if (alert.mode !== 'watch' || alert.baseline.mode !== 'prior') return null;
  const known = ['sentinel/watch_baseline.json', 'watch_baseline.json'];
  const named = String(alert.baseline.path || '').replaceAll('\\', '/');
  const matching = known.find(file => named.endsWith('/' + file) || named === file);
  if (sameWatchInput(alert, matching && readArtifact(root, matching))) return 'baseline_reuses_watch_input';
  return null;
}
