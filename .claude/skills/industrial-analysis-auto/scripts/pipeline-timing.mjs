#!/usr/bin/env node
// Read-only elapsed time accounting. No synthetic agent events and no inference
// that an interval without an event was time spent waiting on a model.
import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function stageOf(event) {
  const name = event.agent;
  if (name !== 'report-reviewer') return name;
  const pre = event.audit_mode === 'pre_report' || event.PRE_REPORT_AUDIT === true ||
    /pre[_-]?report|preflight|pre[_-]?audit/.test(event.step || '') ||
    (Array.isArray(event.files_written) && event.files_written.includes('05_review/optimizer_preflight.md'));
  return pre ? 'pre-report-audit' : 'final-audit';
}

export function elapsedTimes(events) {
  const active = new Map(), spans = [], stageTotals = new Map(), unclosed = [];
  let duplicates = 0, unmatched = 0, reversed = 0, first = null, last = null;
  for (const event of events) {
    const time = Date.parse(event.timestamp);
    if (!Number.isFinite(time)) continue;
    first = first === null ? time : Math.min(first, time);
    last = last === null ? time : Math.max(last, time);
    // Interrupted legacy rounds can lack a completion. Never attribute that
    // wait (or the next diagnosis) to the new reviewer's active interval.
    if (event.event === 'repair_spawn' && event.agent === 'main-agent') {
      for (const stage of ['judge','pre-report-audit']) {
        if (active.delete(stage)) unclosed.push(stage);
      }
    }
    if (!event.agent || !['agent_start','agent_complete'].includes(event.event)) continue;
    let stage = stageOf(event);
    if (event.event === 'agent_start') {
      if (active.has(stage)) duplicates++;
      else active.set(stage, time);
      continue;
    }
    if (event.agent === 'report-reviewer' && !active.has(stage) &&
        !event.audit_mode && event.step === 'audit' && active.has('pre-report-audit')) stage = 'pre-report-audit';
    if (!active.has(stage)) { unmatched++; continue; }
    const start = active.get(stage);
    if (start > time) { reversed++; continue; }
    active.delete(stage);
    spans.push([start, time]);
    const row = stageTotals.get(stage) || {stage, attempts:0, elapsed_ms:0};
    row.attempts++;
    row.elapsed_ms += time - start;
    stageTotals.set(stage, row);
  }
  let end = -Infinity, union = 0, sum = 0;
  for (const [a,b] of spans.sort((x,y) => x[0]-y[0])) {
    union += Math.max(0, b - Math.max(a,end));
    sum += b - a;
    end = Math.max(b, end);
  }
  return {
    event_span_ms: first === null ? null : last - first,
    completed_agent_union_ms: union, concurrent_agent_ms: sum - union,
    stages: [...stageTotals.values()].sort((a,b) => b.elapsed_ms - a.elapsed_ms),
    open_stages: [...active.keys()], incomplete_prior_reviews: unclosed, duplicate_starts: duplicates,
    unmatched_completions: unmatched, reversed_intervals: reversed,
    repair_spawns: events.filter(e => e.event === 'repair_spawn').length,
  };
}

export function readTiming(dir) {
  let malformed = 0;
  const events = [];
  try {
    for (const line of readFileSync(join(dir,'.pipeline_events.jsonl'),'utf8').split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        const value = JSON.parse(line);
        if (value && typeof value === 'object') events.push(value);
        else malformed++;
      } catch { malformed++; }
    }
  } catch { return {status:'unavailable'}; }
  let cache = 'no_hit_record';
  try {
    const hit = JSON.parse(readFileSync(join(dir,'02_processed/proc_cache_hit.json'),'utf8'));
    if (hit.source_run_id) cache = hit.source_run_id === basename(resolve(dir)) ? 'same_run' : 'prior_run';
  } catch { /* missing cache marker does not prove a miss */ }
  return { ...elapsedTimes(events), malformed, stats_cache:cache };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw Error('usage: node pipeline-timing.mjs RUN_DIR');
  console.log(JSON.stringify(readTiming(process.argv[2]),null,2));
}
