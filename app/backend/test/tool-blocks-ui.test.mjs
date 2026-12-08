// Frontend tool-block presentation utilities (pure JS, no Vue).
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseToolPayload, resolveToolMeta, structureToolResult,
} from '../../frontend/src/utils/toolBlocks.js';

test('canonical and legacy harness names resolve to the same module/tool', () => {
  const expected = { moduleId: 'idd_ontology', toolId: 'ontology_lookup', full: 'idd_ontology.ontology_lookup' };
  for (const name of [
    'idd_ontology.ontology_lookup',
    'mcp__idd_ontology__ontology_lookup',
    'mcp__idd_ontology_ontology_lookup',
    'idd_ontology_ontology_lookup',
  ]) {
    const meta = resolveToolMeta({ name });
    assert.equal(meta.moduleId, expected.moduleId, name);
    assert.equal(meta.toolId, expected.toolId, name);
    assert.equal(meta.full, expected.full, name);
    assert.equal(meta.tone, 'ontology', name);
    assert.equal(meta.titleKey, 'messageStream.toolOntology_lookup', name);
  }
  assert.equal(resolveToolMeta({ name: 'mcp__idd_memory_memory_search' }).tone, 'memory');
  assert.equal(resolveToolMeta({ name: 'memory_get' }).full, 'idd_memory.memory_get');
  assert.equal(resolveToolMeta({ name: 'Bash' }).full, 'Bash');
  assert.equal(resolveToolMeta({ name: 'Bash' }).tone, 'default');
});

test('ontology lookup renders node rows with units and meaning', () => {
  const view = structureToolResult('idd_ontology.ontology_lookup', {
    available: true,
    nodes: [
      { id: 'temp', unit: '°C', role: 'predictor', physical_meaning: 'oven temperature' },
      { id: 'thickness', unit: 'µm', role: 'target', physical_meaning: null },
    ],
  });
  assert.equal(view.rows.length, 2);
  assert.equal(view.rows[0].primary, 'temp');
  assert.equal(view.rows[0].secondary, '[°C] · predictor · oven temperature');
  assert.equal(view.rows[1].secondary, '[µm] · target');
  assert.equal(view.json, null);

  const empty = structureToolResult('idd_ontology.ontology_lookup', { available: true, nodes: [] });
  assert.equal(empty.rows.length, 0);
  assert.equal(empty.noteKey, 'resultNoMatch');

  // Exact payload observed from the live OMP run (fresh scene, no store asset).
  const live = structureToolResult('idd_ontology.ontology_overview', {
    available: false,
    reason: 'no_ontology_asset',
    hint: 'Run the ontology stage first, or continue with declared units only.',
  });
  assert.equal(live.rows.length, 0);
  assert.equal(live.noteKey, 'resultNoOntology');
});

test('impact and overview results become depth-ordered rows', () => {
  const impact = structureToolResult('idd_ontology.ontology_impact', {
    available: true,
    levels: [
      { depth: 1, nodes: [{ id: 'thickness', via: 'temp→thickness', type: 'causal' }] },
      { depth: 2, nodes: [{ id: 'yield', via: 'thickness→yield', type: 'causal' }] },
    ],
  });
  assert.deepEqual(impact.rows.map((row) => row.primary), ['thickness', 'yield']);
  assert.equal(impact.rows[0].secondary, 'd1 · temp→thickness');
  assert.equal(impact.rows[0].badge, 'causal');

  const overview = structureToolResult('idd_ontology.ontology_overview', {
    available: true,
    buckets: { process_parameters: 3, inspection_signals: 2, events: 0 },
  });
  assert.deepEqual(overview.rows, [
    { primary: 'process_parameters', secondary: '3' },
    { primary: 'inspection_signals', secondary: '2' },
  ]);
});

test('memory results render title, excerpt and evidence/source badges', () => {
  const view = structureToolResult('idd_memory.memory_search', {
    items: [{
      ref_id: 'ref-1', title: '本线人工确认', excerpt: '偏高 3°C 时厚度下降',
      source_kind: 'local_review', evidence_level: 'L5',
    }],
  });
  assert.equal(view.rows.length, 1);
  assert.equal(view.rows[0].primary, '本线人工确认');
  assert.equal(view.rows[0].badgeKey, 'messageStream.memoryEvidence');
  assert.equal(view.rows[0].sourceKey, 'messageStream.memorySource_human');

  const empty = structureToolResult('idd_memory.memory_search', { items: [] });
  assert.equal(empty.noteKey, 'resultEmptyMemory');
});

test('unknown payloads fall back to bounded JSON, never to a broken card', () => {
  const view = structureToolResult('idd_demo.demo_echo', { text: 'hi', nested: { a: 1 } });
  assert.equal(view.rows.length, 0);
  assert.match(view.json, /"nested"/);

  assert.deepEqual(parseToolPayload('{"a":1}'), { a: 1 });
  assert.equal(parseToolPayload('plain text'), null);
  assert.equal(parseToolPayload('{"a":1}'.padEnd(30, ' '), 10), null);
});
