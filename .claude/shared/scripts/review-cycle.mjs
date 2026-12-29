// CP-6 is a pair of independent reviews of the same diagnosis. The decision
// belongs to the reviewers. This module only checks their records.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

export const REVIEW_POLICY = 'paired-sum/1';
const criteria = JSON.parse(readFileSync(join(import.meta.dirname, '../schemas/judge_feedback_schema.json'), 'utf8'))
  .properties.criteria_scores.required;

export function scoreIssue(judge) {
  const scores = criteria.map(key => judge?.criteria_scores?.[key]?.score);
  if (Object.keys(judge?.criteria_scores ?? {}).length !== criteria.length ||
      !scores.every(n => Number.isInteger(n) && n >= 0 && n <= 10)) {
    return 'Expected exactly ten named criteria with integer scores 0–10.';
  }
  const total = scores.reduce((a, b) => a + b, 0);
  if (judge.overall_score !== total) {
    return 'Judge overall_score must equal the ten scores added together (' + total + '). Return to judge. Do not change component scores to reach the gate.';
  }
  return null;
}

const outputs = { judge: '05_review/judge_feedback.json', preflight: '05_review/optimizer_preflight.md' };
function reviewer(e) {
  if (e?.agent === 'judge' && e.step === 'judge') return 'judge';
  if (e?.agent === 'report-reviewer' && e.step === 'audit' &&
      (e.audit_mode === 'pre_report' || e.PRE_REPORT_AUDIT === true)) return 'preflight';
}

function digest(dir, files) {
  const hash = createHash('sha256');
  for (const file of files) hash.update(createHash('sha256').update(readFileSync(join(dir, file))).digest());
  return hash.digest('hex');
}

// The sole writer calls this with the actual lifecycle event before appending
// it. Other callers inspect the current round without writing or scoring.
export function checkReviewCycle(run, incoming = null) {
  const role = reviewer(incoming);
  const start = incoming?.event === 'agent_start';
  let stream = '';
  try {
    stream = readFileSync(join(run, '.pipeline_events.jsonl'), 'utf8');
  } catch (err) {
    if (err.code !== 'ENOENT') return ['Unreadable review event stream'];
  }
  const events = stream.split(/\r?\n/).filter(s => s.trim()).map(line => {
    try {
      const record = JSON.parse(line);
      return typeof record?.event === 'string' && record.event.trim() ? record : null;
    } catch { return null; }
  });
  const inits = events.filter(e => e?.event === 'run_initialized');
  const [init] = inits;
  if (!inits.some(e => e.review_policy === REVIEW_POLICY)) {
    // Setup writes the policy twice. A lost or replaced init must not downgrade
    // a paired run to legacy recovery, including when the log itself is gone.
    try {
      const config = JSON.parse(readFileSync(join(run, '00_input/run_config.json'), 'utf8'));
      if (config?.review_policy === REVIEW_POLICY) return ['Missing paired review initialization'];
    } catch (err) {
      if (err.code !== 'ENOENT') return ['Unreadable review configuration'];
    }
    // Only an intact legacy header permits recovery past damaged later lines.
    if (events.includes(null) && (!init || events[0] !== init)) return ['Unreadable review event stream'];
    return []; // legacy archives and offline artifact-only checks
  }
  if (events.includes(null) || inits.length !== 1 || events[0] !== init) return ['Unreadable review event stream'];
  if (incoming && !start && incoming.event !== 'repair_spawn' && !(role && incoming.event === 'agent_complete')) return [];
  if (start) {
    // Check the whole stream: a new dispatch must never adopt an unclosed
    // earlier task. The two report-reviewer roles share the step name audit.
    const previous = events.findLast(e => e.agent === incoming.agent && e.step === incoming.step &&
      reviewer(e) === role && ['agent_start', 'agent_complete'].includes(e.event));
    if (previous?.event === 'agent_start') {
      return [(role || incoming.agent) + ' already started. Resume the outstanding task. Do not dispatch a duplicate.'];
    }
    if (!role) return [];
  }
  const required = init.run_mode === 'fast' ? ['judge'] : ['judge', 'preflight'];
  const round = events.slice(events.findLastIndex(e => e.event === 'repair_spawn') + 1);
  if (incoming?.event === 'repair_spawn' && events.filter(e => e.event === 'repair_spawn').length >= 5) {
    return ['Global re-diagnosis cap reached'];
  }
  const latest = name => round.findLast(e => reviewer(e) === name &&
    ['agent_start', 'agent_complete'].includes(e.event));
  const issues = [];
  try {
    const input = digest(run, ['diagnosis','confidence','evidence','reasoning_chain'].map(file => '04_diagnostics/' + file + '.json'));
    if (role) {
      const prev = latest(role);
      if (start) {
        incoming.review_input = input;
      } else {
        if (prev?.event !== 'agent_start') return ['Missing current agent_start for ' + role];
        if (incoming.errors) return [];
        if (prev.review_input !== input) return ['Diagnosis changed during ' + role + ' review'];
        if (role === 'judge') {
          const issue = scoreIssue(JSON.parse(readFileSync(join(run, outputs.judge), 'utf8')));
          if (issue) return [issue];
        }
        incoming.review_input = input;
        incoming.review_output = digest(run, [outputs[role]]);
        // Only bind a new completion. Historical checks never reopen closed rounds.
        const prior = events.findLast(e => reviewer(e) === role && e.event === 'agent_complete' &&
          !e.errors && e.review_input && e.review_output === incoming.review_output);
        if (prior && prior.review_input !== input) {
          return [role + ' output belongs to a different diagnosis. Have the reviewer document the revised evidence in ' +
            outputs[role] + ' before completing. Scores and verdict may remain unchanged.'];
        }
      }
      return [];
    }
    for (const name of required) {
      const done = latest(name);
      if (done?.event !== 'agent_complete' || done.errors) {
        issues.push('Await ' + name + ' agent_complete for this round');
      } else if (done.review_input !== input || done.review_output !== digest(run, [outputs[name]])) {
        issues.push('Stale ' + name + ' review. Recheck changed artifacts independently.');
      }
    }
    if (!issues.length) {
      const issue = scoreIssue(JSON.parse(readFileSync(join(run, outputs.judge), 'utf8')));
      if (issue) issues.push(issue);
    }
  } catch (err) { issues.push('Review artifacts unavailable: ' + err.message); }
  return issues;
}
