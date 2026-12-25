// Wiring guard for the line-memory loop. The write path and the completion
// snapshot were once silently disconnected (exported, never called) while the
// console API, the UI panel and the docs all kept claiming a live memory loop.
// These tests pin the wiring so a refactor cannot quietly undo it again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (relPath) => readFileSync(join(here, '..', relPath), 'utf8');

test('completion chokepoint ingests line memory after the observation projection', () => {
  const src = read('src/services/diagnosis.service.mjs');
  const observation = src.indexOf('recordRunLocalObservations(runId)');
  const ingest = src.indexOf('ingestCompletedRun(runId)');
  assert.ok(observation > 0, 'observation projection still wired');
  assert.ok(ingest > observation, 'line-memory ingest must run in the completed branch');
});

test('run start collects the line-memory brief for the completion snapshot', () => {
  const src = read('src/services/diagnosis.service.mjs');
  assert.match(src, /buildStartMemory\(run/, 'the brief must be collected so 00_input/context/line_memory.json is written');
});

test('prompt prefill stays off — history is retrieved on demand through idd_memory', () => {
  const src = read('src/engine/claude-client.mjs');
  assert.match(
    src,
    /export function buildLineMemoryDirective\(\) \{ return ''; \}/,
    're-enabling prompt prefill is a deliberate design change, not a drive-by fix',
  );
});
