// idd_line_data — authorized self-fetch: named sources for the run's line,
// per-attempt budget, staging into 00_input. URL input is structurally
// impossible (no parameter accepts one).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createLineDataModule } from '../src/tools/modules/line-data.mjs';
import { createToolRegistry } from '../src/tools/registry.mjs';

const run = (overrides = {}) => ({
  run_id: 'ld_run', harness: 'omp', scene_name: 'line_a',
  line_id: '11111111-1111-4111-8111-111111111111', ...overrides,
});
const actor = { id: 197, username: 'ld_user', role: 'user' };

function moduleWith({ lineId = '11111111-1111-4111-8111-111111111111', pulls = [], runDir = null } = {}) {
  const calls = [];
  const mod = createLineDataModule({
    run: run({ line_id: lineId }),
    actor,
    resolveRunDir: () => runDir,
    sources: () => ([
      { source_id: 'line_a_dcs', format: 'csv', default_line_id: lineId, default_intent: 'quick-screen' },
      { source_id: 'other_line', format: 'csv', default_line_id: '22222222-2222-4222-8222-222222222222' },
    ]),
    pull: async (input) => {
      calls.push(input);
      const item = pulls.shift() ?? { data_path: 'data/ingest/x.csv', validation: { rows: 10 } };
      return item;
    },
  });
  return { mod, calls };
}

test('line-data module registers the three tools; foreign sources are invisible', () => {
  const { mod } = moduleWith();
  const registry = createToolRegistry([mod]);
  assert.deepEqual(
    [...registry.fullNames].sort(),
    ['idd_linedata.fetch_window', 'idd_linedata.list_sources', 'idd_linedata.stage_to_run'],
  );
  const listSources = mod.tools.find((tool) => tool.name === 'list_sources');
  const result = listSources.handler({});
  assert.deepEqual(result.sources.map((source) => source.source_id), ['line_a_dcs'],
    'only sources bound to the run line are visible');
  assert.equal(result.sources[0].url, undefined, 'no URL leak');
});

test('fetch_window rejects a foreign source and enforces the per-attempt budget', async () => {
  const { mod, calls } = moduleWith();
  const fetch = mod.tools.find((tool) => tool.name === 'fetch_window');
  await assert.rejects(() => fetch.handler({ source_id: 'other_line' }),
    (e) => e.code === 'DATA_SOURCE_UNKNOWN');
  for (let i = 0; i < 3; i += 1) await fetch.handler({ source_id: 'line_a_dcs' });
  await assert.rejects(() => fetch.handler({ source_id: 'line_a_dcs' }),
    (e) => e.code === 'LINE_DATA_BUDGET_EXCEEDED');
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], { user: actor, sourceId: 'line_a_dcs', params: undefined });
});

test('stage_to_run copies the bundle into 00_input', async () => {
  const work = mkdtempSync(join(tmpdir(), 'idd-line-data-'));
  const runDir = join(work, 'run');
  mkdirSync(join(runDir, '00_input'), { recursive: true });
  mkdirSync(join(work, 'ingest'), { recursive: true });
  const csv = 'timestamp,temp_C\n2026-12-01T00:00:00Z,180.1\n';
  writeFileSync(join(work, 'ingest', 'w.csv'), csv);
  writeFileSync(join(work, 'ingest', 'w.report_context.json'), '{"schema_version":"1.0"}');
  const projectRoot = work;
  const mod = createLineDataModule({
    run: run(),
    actor,
    resolveRunDir: () => runDir,
    sources: () => [],
    pull: async () => ({}),
  });
  // PROJECT_ROOT is imported at module scope; emulate by writing relative paths.
  const { projectPath } = await import('node:path');
  void projectPath;
  const stage = mod.tools.find((tool) => tool.name === 'stage_to_run');
  // The handler resolves data_path against PROJECT_ROOT; place the fixture.
  const { config, PROJECT_ROOT } = await import('../../../config/loader.mjs');
  void config;
  const abs = join(PROJECT_ROOT, '.tmp-line-data-stage');
  mkdirSync(abs, { recursive: true });
  writeFileSync(join(abs, 'w.csv'), csv);
  writeFileSync(join(abs, 'w.report_context.json'), '{"schema_version":"1.0"}');
  try {
    const result = await stage.handler({ data_path: '.tmp-line-data-stage/w.csv' });
    assert.equal(result.staged_csv, '00_input/watch_window.csv');
    assert.equal(result.staged_context, '00_input/report_context.json');
  } finally {
    rmSync(abs, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  }
});

test('stage_to_run without a run dir is a structured 409', async () => {
  const { mod } = moduleWith({ runDir: null });
  const stage = mod.tools.find((tool) => tool.name === 'stage_to_run');
  assert.throws(() => stage.handler({ data_path: 'x.csv' }),
    (e) => e.code === 'LINE_DATA_RUN_DIR_UNAVAILABLE' && e.status === 409);
});
