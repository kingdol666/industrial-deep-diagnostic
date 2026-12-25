// Per-intent default model: config.<harness>.intent_models[intent] is validated
// against the harness catalog and applied only when the run did not choose a
// model explicitly. A weak model stalls on the long deep-diagnosis pipeline, so
// operators can pin a stronger one per intent without touching every request.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const workDir = mkdtempSync(join(tmpdir(), 'idd-intent-models-'));
process.env.DATABASE_PATH = join(workDir, 'intent-models.db');
process.env.ENGINE_CLOSE_RUN_DELAY = '0';

const { config } = await import('../../../config/loader.mjs');
const { getEngineOptions, validateEngineOption } = await import('../src/harness/engine-options.mjs');
const svc = await import('../src/services/diagnosis.service.mjs');

process.on('exit', () => {
  try { rmSync(workDir, { recursive: true, force: true }); } catch { /* windows lock */ }
});

const ALT = 'alt/strong-model';
const previousIntentModels = config.omp.intent_models;
const previousOmpModel = config.omp.model;

function withIntentModels(t, table) {
  config.omp.intent_models = table;
  t.after(() => {
    config.omp.intent_models = previousIntentModels;
    config.omp.model = previousOmpModel;
  });
}

describe('intent model defaults (omp)', () => {
  test('catalog exposes intent_models values and validation accepts them', (t) => {
    withIntentModels(t, { 'deep-diagnosis': ALT });
    const opts = getEngineOptions('omp');
    assert.ok(opts.models.some((m) => m.id === ALT), 'intent model appears in the harness catalog');
    assert.equal(validateEngineOption('omp', { model: ALT }).ok, true, 'a declared intent model validates');
    const unknown = validateEngineOption('omp', { model: 'not/declared' });
    assert.equal(unknown.ok, false, 'an undeclared model is still rejected');
  });

  test('createDiagnosisRun applies the intent default only when no explicit model is given', (t) => {
    withIntentModels(t, { 'deep-diagnosis': ALT });
    const fallback = svc.createDiagnosisRun({
      harness: 'omp', dataPath: 'data/smoke.csv', sceneName: 'im_default', analysisIntent: 'deep-diagnosis',
    });
    assert.equal(svc.getRunStatus(fallback.runId).model, ALT, 'intent default applied');

    const explicit = svc.createDiagnosisRun({
      harness: 'omp', dataPath: 'data/smoke.csv', sceneName: 'im_explicit', analysisIntent: 'deep-diagnosis',
      model: config.omp.model,
    });
    assert.equal(svc.getRunStatus(explicit.runId).model, config.omp.model, 'an explicit run-level model wins');
  });

  test('an intent without a configured model keeps the harness default (null → engine default)', (t) => {
    withIntentModels(t, { 'deep-diagnosis': ALT });
    const quick = svc.createDiagnosisRun({
      harness: 'omp', dataPath: 'data/smoke.csv', sceneName: 'im_quick', analysisIntent: 'quick-screen',
    });
    assert.equal(svc.getRunStatus(quick.runId).model ?? null, null, 'no intent model → run model stays unset');
  });
});
