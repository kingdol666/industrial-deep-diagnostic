#!/usr/bin/env node
// node vlm-verification-check.mjs <RUN_DIR>
// Only PASS certifies image reading. NOT_APPLICABLE records a verified absence
// of VLM dispatch. Both exit 0. Contradictory or missing evidence exits 1.
import fs from 'node:fs';
import { join } from 'node:path';
import { validateFiles } from '../../../../.claude/shared/scripts/validate.mjs';

const runDir = process.argv[2];
if (!runDir) {
  console.error('Usage: node vlm-verification-check.mjs <RUN_DIR>');
  process.exit(1);
}

function readJson(relPath) {
  try { return JSON.parse(fs.readFileSync(join(runDir, relPath), 'utf8')); }
  catch { return null; }
}

const file = '03_figures/visual_analysis.json';
const va = readJson(file);
const pm = readJson('03_figures/plot_manifest.json');
const prov = va?.analysis_provenance || {};
const mode = va?.observation_mode;
const metadata = mode === 'metadata_backed_inference';
const checks = [];
function check(name, ok, detail) {
  checks.push({name, status: ok ? 'pass' : 'fail', detail});
}
const text = s => typeof s === 'string' && s.trim().length > 0;
const strings = a => Array.isArray(a) && a.length > 0 && a.every(text);
const list = a => Array.isArray(a) ? a : [];
const attempted = prov.figure_inputs_attempted;
const successful = prov.figure_inputs_read_successfully;
const inventory = list(va?.chart_inventory);
const plots = list(pm?.plots);
const figures = new Set(plots.map(p => p?.filename || p?.file || p?.path?.split(/[\\/]/).pop() ||
  (p?.name && p.name + '.png')).filter(text));
const reads = inventory.filter(c => c?.read_status === 'READ_SUCCESS').map(c => c.figure);
const observations = list(va?.visual_observations);

// Use CP-4's schema, including nested observations and chart_inventory.figure.
try {
  const schema = join(import.meta.dirname, '../../industrial-analysis-auto/schemas/visual_analysis_schema.json');
  const result = validateFiles(schema, join(runDir, file));
  check('visual_analysis_schema', result.valid, result.valid ? 'CP-4' :
    result.errors.slice(0, 4).map(e => e.path + ' ' + e.message).join(' | '));
} catch (err) { check('visual_analysis_schema', false, err.message); }
check('observation_mode', metadata || mode === 'direct_image_reading', mode || 'missing');
check('provenance_completeness', strings(prov.context_files_read) && strings(prov.grounding_sources)
  && text(prov.grounding_summary) && Array.isArray(attempted) && Array.isArray(successful),
  'Require context, grounding summary and sources, attempted and successful figure lists.');
check('chart_inventory_integrity', inventory.length > 0 && inventory.every(c => figures.has(c?.figure))
  && new Set(inventory.map(c => c?.figure)).size === inventory.length,
  'Inventory must name distinct figures in plot_manifest.json.');

if (metadata) {
  // A failed VLM call is still a dispatch. Its failure record cannot serve as
  // proof that no VLM ran, nor can it certify that a PNG was read.
  check('source_agent', prov.source_agent === 'data-processor' && prov.stage === mode
    && va.vlm_dispatched === false && (prov.vlm_dispatched === undefined || prov.vlm_dispatched === false),
    'Require data-processor, metadata_backed_inference stage and top-level vlm_dispatched=false.');
  const chains = [va.vlm_attempts, prov.vlm_fallback_chain].filter(a => a !== undefined);
  check('metadata_backed_repair_proof', chains.length > 0 && chains.every(chain =>
    Array.isArray(chain) && chain.length > 0 && chain.every(a =>
      a?.status === 'not_dispatched' && text(a.timestamp) && Number.isFinite(Date.parse(a.timestamp)) && text(a.reason))),
    'Document timestamp, status=not_dispatched and reason in vlm_attempts or analysis_provenance.vlm_fallback_chain.');
  check('no_image_reads', prov.skeleton_overwritten === false && attempted?.length === 0
    && successful?.length === 0 && reads.length === 0 && (va.vlm_chart_count ?? 0) === 0,
    'No valid image evidence on this route. Require skeleton_overwritten=false, empty input lists, no READ_SUCCESS and vlm_chart_count=0.');
  const log = join(runDir, '.pipeline_events.jsonl');
  if (fs.existsSync(log)) {
    try {
      const events = fs.readFileSync(log, 'utf8').split(/\r?\n/).filter(text).map(JSON.parse);
      check('no_vlm_dispatch', events.length > 0 && events.every(e => text(e?.event) &&
        !(e.agent === 'vlm-visual-analyzer' && ['agent_start', 'agent_complete'].includes(e.event))),
        'An empty, invalid or contradictory lifecycle log cannot support non-dispatch.');
    } catch { check('no_vlm_dispatch', false, 'Unreadable pipeline event log.'); }
  }
} else {
  check('source_agent', prov.source_agent === 'vlm-visual-analyzer' && prov.stage === 'final_vlm_output'
    && va?.vlm_dispatched !== false && prov.vlm_dispatched !== false,
    'Direct reading requires vlm-visual-analyzer and final_vlm_output.');
  check('skeleton_overwritten', prov.skeleton_overwritten === true, 'The VLM must replace the skeleton.');
  const selected = new Set(list(readJson('03_figures/vlm_input_manifest.json')?.vlm_images)
    .filter(p => ['MANDATORY','SUPPLEMENTARY'].includes(p?.vlm_priority)).map(p => p.filename));
  check('figure_inputs_attempted', strings(attempted) && attempted.every(f => selected.has(f))
    && inventory.every(c => selected.has(c?.figure)), 'Only attempt images selected by vlm_input_manifest.json.');
  check('successful_reads', inventory.length >= Math.min(2, plots.length || 1) && reads.length > 0
    && strings(successful) && successful.length === reads.length
    && reads.every(f => successful.includes(f) && list(attempted).includes(f))
    && (va?.vlm_chart_count ?? reads.length) === reads.length,
    'READ_SUCCESS must match the successful figure list, attempted inputs and reported read count.');
  const grounded = observations.flatMap(o => list(o?.observations)).filter(o => {
    const ctx = o?.ontology_context;
    return text(ctx?.process_stage) || Object.values(ctx?.parameter_physical_meanings || {}).some(text);
  });
  check('ontology_context_coverage', grounded.length >= 2,
    'Require two observations with ontology grounding inside visual_observations[].observations[].');
}

const passed = checks.filter(c => c.status === 'pass').length;
const status = passed !== checks.length ? 'FAIL' : metadata ? 'NOT_APPLICABLE' : 'PASS';
console.log(JSON.stringify({
  status,
  checks_passed: passed,
  checks_total: checks.length,
  checks,
  summary: {
    observation_mode: mode,
    vlm_authenticity: status === 'PASS' ? 'genuine' : status === 'NOT_APPLICABLE' ? 'not_dispatched' : 'UNVERIFIED',
    figures_read_successfully: status === 'PASS' ? reads.length : 0,
    figures_attempted: list(attempted).length,
    visual_observations: observations.length,
    gate_passed: status === 'PASS'
  }
}, null, 2));
process.exitCode = status === 'FAIL' ? 1 : 0;
