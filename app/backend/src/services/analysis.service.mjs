import { readFile, realpath, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { WORKSPACE_DIR } from '../engine/claude-client.mjs';
import { canViewWorkspaceRun } from './files.service.mjs';
import { INTERNAL } from './tenancy.mjs';
import { watchEvidenceIssue } from '../../../../.claude/shared/scripts/watch_evidence.mjs';

// Reading the chart tab must not load raw time series, evidence, or every
// artifact in the run. Reject a linked file outside its authorised run.
async function artifact(root, file) {
  try {
    const path = await realpath(join(root, file));
    if (!path.startsWith(root + sep)) return null;
    const info = await stat(path);
    if (!info.isFile() || info.size > 16 * 1024 * 1024) return null;
    return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  } catch {
    return null; // incomplete, old or still being written
  }
}

function score(value) {
  return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
}

function heatmap(matrix, meta) {
  if (!matrix || typeof matrix !== 'object' || Array.isArray(matrix)) return null;
  const variables = Object.keys(matrix);
  // Skip malformed/oversized input rather than displaying a truncated matrix.
  if (!variables.length || variables.length > 256) return null;
  const data = [];
  for (const [x, key] of variables.entries()) {
    const row = matrix[key];
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    for (const [y, name] of variables.entries()) {
      const value = row[name];
      // Constant signals and untestable pairs are absent. Measured zero is valid.
      if (Number.isFinite(value) && Math.abs(value) <= 1) data.push({ x, y, value });
    }
  }
  return data.length ? { type: 'correlation', variables, data, xLabels: variables, yLabels: variables, ...meta } : null;
}

export async function readRunCharts(root) {
  const [validation, conf, summary, judge] = await Promise.all([
    '02_processed/validate_report.json', '04_diagnostics/confidence.json',
    'run_summary.json', '05_review/judge_feedback.json',
  ].map(name => artifact(root, name)));
  const charts = {};
  if (await stat(join(root, 'sentinel/alert.json')).then(s => s.isFile(), () => false)
      && watchEvidenceIssue(root) === 'baseline_reuses_watch_input') {
    charts.watchBaselineConflict = true;
  }
  const source = validation?.statistics_input;
  const primary = heatmap(validation?.correlation?.correlation_matrices?.pearson, {
    method: 'pearson',
    population: source?.population ?? null,
    sampleSize: source?.sample_size ?? validation?.correlation?.data_summary?.total_rows ?? null,
  });
  const matrix = primary ?? heatmap((await artifact(root, '02_processed/feature_summary.json'))?.correlations);
  if (matrix) charts.heatmap = matrix;

  const legacy = conf ? null : (await artifact(root, '04_diagnostics/diagnosis.json'))?.confidence;
  const overall = score(conf?.overall_confidence?.score) ?? score(conf?.overall_confidence)
    ?? score(legacy?.overall) ?? score(summary?.confidence_score);
  if (overall !== null) {
    const dimensions = [];
    for (const [name, entry] of Object.entries(conf?.confidence_breakdown ?? legacy ?? {})) {
      if (name === 'overall') continue;
      const value = score(entry?.confidence_score ?? entry?.score ?? entry);
      if (value !== null) dimensions.push({ name, value });
    }
    charts.confidence = { type: 'gauge', overall, dimensions };
  }

  const reviewScore = score(judge?.overall_score) ?? score(summary?.score);
  const verdict = judge?.verdict ?? summary?.judge_verdict ?? summary?.verdict;
  if (reviewScore !== null || typeof verdict === 'string') {
    charts.runSummary = { score: reviewScore, verdict: typeof verdict === 'string' ? verdict : null };
  }
  return Object.keys(charts).length ? charts : null;
}

export async function getRunChartData(runDirName, viewer = INTERNAL) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(runDirName) || !canViewWorkspaceRun(viewer, runDirName)) return null;
  const root = await realpath(join(WORKSPACE_DIR, runDirName)).catch(() => null);
  return root ? readRunCharts(root) : null;
}
