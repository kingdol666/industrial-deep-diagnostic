// Skill-script gate contracts that used to fail legitimate runs:
//   1. VLM metadata fallback provenance (dispatched-but-failed vs never-dispatched)
//   2. dual-drive drift-channel projection in data-processor-finalize
//   3. pipeline-log-check exempting context-builder on the deterministic reuse path
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const QUALITY = join(ROOT, '.claude/skills/industrial-diagnostician/scripts/diagnostic-quality-check.mjs');
const FINALIZE = join(ROOT, '.claude/skills/industrial-data-processor/scripts/data-processor-finalize.mjs');
const LOG_CHECK = join(ROOT, '.claude/skills/industrial-analysis-auto/scripts/pipeline-log-check.mjs');

const work = mkdtempSync(join(tmpdir(), 'idd-skill-gate-'));
process.on('exit', () => { try { rmSync(work, { recursive: true, force: true }); } catch { /* windows lock */ } });

function mkRun(tag) {
  const dir = join(work, tag);
  mkdirSync(dir, { recursive: true });
  return dir;
}
function writeJson(dir, rel, obj) {
  const p = join(dir, rel);
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, JSON.stringify(obj, null, 2));
}
function runScript(script, dir) {
  try {
    const out = execFileSync(process.execPath, [script, dir], { encoding: 'utf8', timeout: 120000 });
    return out;
  } catch (e) {
    // both gates exit 1 on FAIL/partial while still printing JSON on stdout
    return String(e.stdout || '');
  }
}
const qualityIssues = (dir) => {
  const j = JSON.parse(runScript(QUALITY, dir));
  return (j.issues || []).map((i) => `${i.severity}:${i.code}`);
};
const logIssues = (dir) => {
  const j = JSON.parse(runScript(LOG_CHECK, dir));
  return j.issues || [];
};

describe('VLM metadata fallback provenance contract', () => {
  function withVisual(tag, visual) {
    const dir = mkRun(tag);
    writeJson(dir, '03_figures/visual_analysis.json', visual);
    return qualityIssues(dir);
  }
  const VLM_CODES = ['critical:VLM_METADATA_SOURCE_INVALID', 'critical:VLM_FALLBACK_REASON_MISSING', 'critical:VLM_SOURCE_NOT_PROVEN'];

  test('never dispatched → data-processor author is accepted', () => {
    const issues = withVisual('va-never', {
      observation_mode: 'metadata_backed_inference', vlm_dispatched: false,
      analysis_provenance: { source_agent: 'data-processor', stage: 'metadata_backed_inference' },
    });
    assert.deepEqual(issues.filter((i) => VLM_CODES.includes(i)), []);
  });

  test('dispatched but failed → vlm_dispatched:true + reason + vlm author is accepted', () => {
    const issues = withVisual('va-failed', {
      observation_mode: 'metadata_backed_inference', vlm_dispatched: true, vlm_failure_reason: 'VISION_API_KEY missing',
      analysis_provenance: { source_agent: 'vlm-visual-analyzer', stage: 'metadata_backed_inference' },
    });
    assert.deepEqual(issues.filter((i) => VLM_CODES.includes(i)), []);
  });

  test('metadata fallback authored by the vlm agent without the dispatched flags is still rejected', () => {
    const issues = withVisual('va-bad', {
      observation_mode: 'metadata_backed_inference',
      analysis_provenance: { source_agent: 'vlm-visual-analyzer', stage: 'metadata_backed_inference' },
    });
    assert.ok(issues.includes('critical:VLM_METADATA_SOURCE_INVALID'));
  });

  test('vlm_dispatched:true without a failure reason is rejected', () => {
    const issues = withVisual('va-noreason', {
      observation_mode: 'metadata_backed_inference', vlm_dispatched: true,
      analysis_provenance: { source_agent: 'vlm-visual-analyzer', stage: 'metadata_backed_inference' },
    });
    assert.ok(issues.includes('critical:VLM_FALLBACK_REASON_MISSING'));
  });
});

describe('dual-drive drift-channel projection (data-processor-finalize)', () => {
  const PAIR = {
    predictor: 'pressure_bar', target: 'thickness_um',
    raw_correlation: { r: 0.31, n: 200 },
    optimal_lag: { steps: -2, seconds: -120, confidence: 'high', consistent: true },
  };
  const make = (tag, withLag) => {
    const dir = mkRun(tag);
    writeJson(dir, '02_processed/anomaly_report.json', {
      dual_drive_analysis: { data_view_mode: 'process_plus_inspection', cross_domain_links: [] },
    });
    if (withLag) writeJson(dir, '02_processed/time_lag_analysis.json', { pair_analyses: [PAIR] });
    execFileSync(process.execPath, [FINALIZE, dir], { encoding: 'utf8', timeout: 120000 });
    return JSON.parse(readFileSync(join(dir, '02_processed/anomaly_report.json'), 'utf8'));
  };

  test('empty threshold channel + lag pairs → projected links (channel lag_ccf)', () => {
    const a = make('dd-with-lag', true);
    const links = a.dual_drive_analysis.cross_domain_links;
    assert.equal(links.length, 1);
    assert.equal(links[0].channel, 'lag_ccf');
    assert.equal(links[0].link, 'pressure_bar → thickness_um');
    assert.equal(links[0].statistic.r_raw, 0.31);
    assert.equal(links[0].statistic.lag_seconds, -120);
  });

  test('no lag artifact → nothing projected (no fabricated links)', () => {
    const a = make('dd-no-lag', false);
    assert.deepEqual(a.dual_drive_analysis.cross_domain_links, []);
  });
});

describe('pipeline-log-check fast-reuse exemption', () => {
  function mkLogRun(tag, withMarker) {
    const dir = mkRun(tag);
    writeJson(dir, '01_ontology/ontology.json', { scene: { name: 'reuse_scene' } });
    writeFileSync(join(dir, '.pipeline_events.jsonl'), JSON.stringify({ event: 'run_initialized' }) + '\n');
    if (withMarker) {
      writeJson(dir, '01_ontology/ontology_reuse.json', {
        contract_version: 'ontology-reuse/1.0', reused_from: 'store/x/v1/ontology.json', scene_key: 'x', version: 1,
      });
    }
    return dir;
  }

  test('without the reuse marker context-builder is still required', () => {
    const issues = logIssues(mkLogRun('lr-nomarker', false));
    assert.ok(issues.some((i) => i.code === 'AGENT_START_MISSING' && i.agent === 'context-builder'));
  });

  test('with the deterministic reuse marker context-builder is exempt', () => {
    const issues = logIssues(mkLogRun('lr-marker', true));
    assert.equal(issues.some((i) => i.agent === 'context-builder'), false,
      'no context-builder start/complete/mismatch issues when the ontology was reused');
  });
});
