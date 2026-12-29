#!/usr/bin/env node
// Validate the reviewer's submission, including a legitimate failing verdict.
// This is not the downstream admission check (judge-gate-check.mjs).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateFiles } from '../../../../.claude/shared/scripts/validate.mjs';
import { scoreIssue } from '../../../../.claude/shared/scripts/review-cycle.mjs';

const run = process.argv[2];
if (!run) throw Error('Usage: node check-feedback.mjs RUN_DIR');
const file = join(run, '05_review/judge_feedback.json');
const schema = join(import.meta.dirname, '../schemas/judge_feedback_schema.json');
const {errors} = validateFiles(schema, file);
const issues = errors.map(e => e.path + ' ' + e.message);
if (!issues.length) {
  const judge = JSON.parse(readFileSync(file, 'utf8'));
  const mismatch = scoreIssue(judge);
  if (mismatch) issues.push(mismatch);
  if (judge.verdict === 'pass' && (judge.overall_score < 90 || judge.blocking_issues.length ||
      judge.reasoning_chain_audit?.blocking_issues?.length || Number(judge.criteria_scores.no_over_claiming.blocking_issues?.length ??
        judge.criteria_scores.no_over_claiming.blocking_issues) > 0)) {
    issues.push('Pass requires score ≥90 and no blockers. Record the factual non-pass verdict and targeted repairs.');
  }
}
console.log(JSON.stringify({valid_submission: !issues.length, issues: issues.slice(0,10)}));
process.exitCode = issues.length ? 1 : 0;
