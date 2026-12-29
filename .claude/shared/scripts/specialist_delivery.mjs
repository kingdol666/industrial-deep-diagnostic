#!/usr/bin/env node
// Join an already authored specialist report to its generated case chapter.
// The service calls the read-only checks; only an explicit CLI --append writes.
import { readFileSync, realpathSync, statSync, existsSync, appendFileSync } from 'node:fs';
import { join, sep, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { watchEvidenceIssue, watchNarrativeIssues } from './watch_evidence.mjs';

function read(root, relative) {
  const path = realpathSync(join(root, relative));
  const stat = statSync(path);
  if (!path.startsWith(root + sep) || !stat.isFile() || stat.size > 32 * 1024 * 1024) {
    throw new Error('invalid_report_input: ' + relative);
  }
  return readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
}

function chapter(root) {
  if (!existsSync(join(root, 'case_recall/chapter.md'))) return '';
  return read(root, 'case_recall/chapter.md');
}

// Only check unambiguous current-window claims. An absent p-value can mean
// that the materiality prefilter skipped MK, not a non-significant p-value.
function stabilityIssues(data, text) {
  if (!data?.conclusion && data?.status !== 'not_assessable') return ['invalid_stability_report'];
  const issues = new Set();
  const params = data.parameters ?? [];
  const plain = text.normalize('NFKC').replace(/[*\x60]/g, '').replaceAll('−', '-');
  const noTest = params.length && params.every(p => p.drift?.mk_skipped && p.drift.mk_p == null);
  if (noTest && /(?:Mann[-– ]?Kendall|MK|显著漂移)[^。\n]{0,35}\bp\s*(?:≥|>=|=|>)\s*0\.\d/i.test(plain)) {
    issues.add('stability_mk_not_performed');
  }
  const byName = new Map();
  for (const p of params) {
    if (!p?.name) continue;
    for (const key of new Set([p.name, p.name.split('@')[0]])) {
      byName.set(key, byName.has(key) ? null : p.drift);
    }
  }
  // per_day_relative is a magnitude (ratio), slope_per_second supplies direction.
  // A rounded figure is acceptable to half a unit of the last displayed place.
  const rate = /(?<![\w@.:-])([\w@.:-]{1,160})\s+(?:相对漂移\s*)?([+-]?\d+(?:\.\d+)?)\s*%\s*\/\s*(?:天|日|day\b)/gi;
  for (const [, tag, value] of plain.matchAll(rate)) {
    const drift = byName.get(tag);
    if (!Number.isFinite(drift?.per_day_relative)) continue;
    const digits = value.split('.')[1]?.length ?? 0;
    const magnitude = drift.per_day_relative * 100;
    const wrongSign = /^[+-]/.test(value) && Number(value) * drift.slope_per_second < 0;
    if (wrongSign || Math.abs(Math.abs(Number(value)) - magnitude) > .5 * 10 ** -digits + 1e-8) {
      issues.add('stability_drift_rate_mismatch');
    }
  }
  return [...issues];
}

export function specialistDeliveryIssues(runDir, intent) {
  const screen = ['quick-screen', 'online-diagnosis'].includes(intent);
  if (!screen && intent !== 'stability-report') return [];
  try {
    const root = realpathSync(runDir);
    if (screen) return [watchEvidenceIssue(root), ...watchNarrativeIssues(root)].filter(Boolean);
    const report = read(root, 'report.md');
    const expected = chapter(root);
    if (!report) return ['empty_report'];
    const data = JSON.parse(read(root, 'line_report/stability_report.json'));
    const parts = expected ? report.split(expected) : [report];
    const errors = stabilityIssues(data, parts.join('\n') + '\n' + (data.interpretation?.text ?? ''));
    if (!parts.some(part => part.trim())) errors.push('stability_narrative_empty');
    if (expected && parts.length !== 2) errors.push('stability_case_chapter_mismatch: expected=1 found=' + (parts.length - 1));
    return errors;
  } catch { return ['specialist_report_unreadable']; }
}

export function appendChapter(runDir) {
  const root = realpathSync(runDir);
  const report = read(root, 'report.md');
  if (!report) throw new Error('author report.md first');
  const text = chapter(root);
  if (!text || report.includes(text)) return false;
  if (report.includes(text.split('\n')[0])) throw new Error('replace altered case chapter before appending');
  const target = join(root, 'report.md');
  if (statSync(target).nlink > 1 || realpathSync(target) !== target) throw new Error('unexpected report link');
  appendFileSync(target, '\n\n' + text + '\n', 'utf8');
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, intent, flag] = process.argv.slice(2);
  if (!dir || !['quick-screen', 'online-diagnosis', 'stability-report'].includes(intent)
      || (flag && flag !== '--append')) {
    console.error('usage: node specialist_delivery.mjs <run-dir> <quick-screen|online-diagnosis|stability-report> [--append]');
    process.exitCode = 2;
  } else {
    const appended = flag === '--append' && appendChapter(dir);
    const errors = specialistDeliveryIssues(dir, intent);
    console.log(JSON.stringify({ ok: errors.length === 0, appended, errors }));
    process.exitCode = errors.length ? 1 : 0;
  }
}
