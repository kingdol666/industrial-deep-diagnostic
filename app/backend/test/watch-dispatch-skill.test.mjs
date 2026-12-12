// PR8: the industrial-watch-dispatch thin-contract skill — contract presence,
// schema shape, harness mirrors and prompt wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { PROJECT_ROOT } from '../../../config/loader.mjs';
import { buildWatchQuestion, WATCH_NO_ASK_DISCIPLINE } from '../src/services/watch-prompt.mjs';
import { buildDispatchQuestion } from '../src/services/dispatch-executor.service.mjs';

const SKILL_DIR = join(PROJECT_ROOT, '.claude', 'skills', 'industrial-watch-dispatch');

test('skill contract: protocols W/D, no-ask discipline, output contract', () => {
  const md = readFileSync(join(SKILL_DIR, 'SKILL.md'), 'utf-8');
  assert.match(md, /^---\nname: industrial-watch-dispatch\n/m);
  for (const marker of [
    'Protocol W', 'Protocol D', 'No Ask', 'AskUserQuestion',
    'memory_search', 'memory_propose', 'incident_context.json', 'verbatim',
    'watch-conclusion/1.0', 'needs_more_data',
  ]) {
    assert.ok(md.includes(marker), `SKILL.md mentions ${marker}`);
  }
  assert.ok(existsSync(join(SKILL_DIR, 'references', 'protocols', 'watch.md')));
  assert.ok(existsSync(join(SKILL_DIR, 'references', 'protocols', 'dispatch.md')));
});

test('conclusion schema parses and enforces protocol D incident presence', () => {
  const schema = JSON.parse(readFileSync(join(SKILL_DIR, 'schemas', 'watch_conclusion.schema.json'), 'utf-8'));
  assert.equal(schema.$schema, 'http://json-schema.org/draft-07/schema#');
  assert.deepEqual(schema.required.sort(), [
    'alerts_summary', 'assumptions', 'conclusion', 'confidence', 'contract_version', 'prior_experience', 'protocol', 'run_id',
  ]);
  assert.equal(schema.properties.contract_version.const, 'watch-conclusion/1.0');
  assert.deepEqual(schema.properties.protocol.enum, ['W', 'D']);
  const dRule = schema.allOf.find((rule) => rule.if?.properties?.protocol?.const === 'D');
  assert.ok(dRule?.then?.required?.includes('incident'));
});

test('harness mirrors are byte-identical to the single source', () => {
  const source = readFileSync(join(SKILL_DIR, 'SKILL.md'));
  for (const mirror of ['.agents', '.hermes']) {
    const target = join(PROJECT_ROOT, mirror, 'skills', 'industrial-watch-dispatch', 'SKILL.md');
    assert.ok(existsSync(target), `${mirror} mirror exists`);
    assert.ok(source.equals(readFileSync(target)), `${mirror} mirror is byte-identical`);
  }
});

test('watch and dispatch prompts point at the skill protocol', () => {
  const watch = buildWatchQuestion({ taskBrief: 'brief', lineName: 'L', window: { from: 'a', to: 'b', rows: 1 } });
  assert.ok(watch.includes('.claude/skills/industrial-watch-dispatch/SKILL.md'));
  assert.ok(watch.includes(WATCH_NO_ASK_DISCIPLINE));
  const dispatch = buildDispatchQuestion({
    incident: { incident_id: 'INC-1', title: 't', severity_peak: 'high', status: 'open', first_seen_at: 'a', last_seen_at: 'b', windows_detected: 1 },
    decision: { intent: 'deep-diagnosis', reason: 'R1' },
    watchRun: { data_path: 'data/x.csv' },
  });
  assert.ok(dispatch.includes('协议 D'));
});
