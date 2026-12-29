import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const verifier = join(import.meta.dirname, '../../../.claude/skills/industrial-data-processor/scripts/vlm-verification-check.mjs');
const figure = 'overlay.png';
const timestamp = '2026-12-29T00:00:00Z';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'idd-visual-proof-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  mkdirSync(join(dir, '03_figures'));
  const save = (file, data) => writeFileSync(join(dir,file), JSON.stringify(data));
  save('.pipeline_events.jsonl', {event:'run_initialized'});
  save('03_figures/plot_manifest.json', {plots:[{filename:figure}]});
  save('03_figures/vlm_input_manifest.json', {vlm_images:[{filename:figure,vlm_priority:'MANDATORY'}]});
  const proof = {
    source_agent:'data-processor', stage:'metadata_backed_inference', skeleton_overwritten:false,
    context_files_read:['01_ontology/ontology.json'], grounding_sources:['02_processed/elapsed_trends.json'],
    grounding_summary:'Time trend from elapsed_trends.json', figure_inputs_attempted:[],
    figure_inputs_read_successfully:[], vlm_fallback_chain:[{timestamp,status:'not_dispatched',reason:'Vision disabled'}],
  };
  const observation = {type:'trend_morphology', description:'Fitted rise of 1 bar', parameters_involved:['pressure'],
    confidence:'low', diagnostic_implication:'Check for a shared time trend',
    ontology_context:{parameter_physical_meanings:{pressure:'inlet pressure'}}};
  const visual = {
    generated_at:timestamp, observation_mode:proof.stage, vlm_dispatched:false, vlm_chart_count:0,
    time_alignment_applicable:true, analysis_provenance:proof,
    chart_inventory:[{figure, purpose:'Inspect trends',read_status:'READ_FAILED',read_failure_reason:'Vision disabled'}],
    visual_observations:[{figure, observations:[observation]}],
    cross_parameter_temporal_alignment:{summary:'No comparison',synchronous_groups:[],independent_parameters:[]},
    synthesis:'Statistical evidence only',
  };
  function verify(data, status) {
    const file = '03_figures/visual_analysis.json';
    save(file,data);
    const result = spawnSync(process.execPath,[verifier,dir],{encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(result.status, status === 'FAIL' ? 1 : 0, result.stderr || result.stdout);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status,status);
    assert.equal(report.summary.gate_passed,status === 'PASS');
    assert.equal(report.summary.figures_read_successfully,status === 'PASS' ? 1 : 0);
    assert.equal(readFileSync(join(dir,file),'utf8'),JSON.stringify(data));
    return report;
  }
  return {visual,proof,verify,save};
}

test('documented non-dispatch exits zero without claiming a verified read', t => {
  const {visual,proof,verify} = fixture(t);
  assert.equal(verify(visual,'NOT_APPLICABLE').summary.vlm_authenticity,'not_dispatched');
  visual.vlm_attempts = proof.vlm_fallback_chain;
  delete proof.vlm_fallback_chain;
  verify(visual,'NOT_APPLICABLE');
});

test('contradictory, incomplete or dispatched evidence cannot be marked non-applicable', t => {
  const {visual,proof,verify,save} = fixture(t);
  for (const change of [
    {vlm_chart_count:1}, {vlm_dispatched:undefined}, {observation_mode:'skeleton_pre_vlm'},
    {visual_observations:[]}, {chart_inventory:[{...visual.chart_inventory[0],read_status:'READ_SUCCESS'}]},
    {vlm_dispatched:true,vlm_failure_reason:'API unavailable',analysis_provenance:{...proof,source_agent:'vlm-visual-analyzer'}},
  ]) verify({...visual,...change},'FAIL');
  for (const change of [
    {source_agent:'vlm-visual-analyzer'}, {vlm_dispatched:true}, {figure_inputs_read_successfully:[figure]},
    {vlm_fallback_chain:[]}, {vlm_fallback_chain:[{timestamp,status:'not_dispatched'}]},
    {vlm_fallback_chain:[{timestamp,status:'success',reason:'PNG read'}]}, {grounding_summary:''},
  ]) verify({...visual,analysis_provenance:{...proof,...change}},'FAIL');
  save('.pipeline_events.jsonl',{event:'agent_start',agent:'vlm-visual-analyzer'});
  verify(visual,'FAIL');
});

test('direct VLM reading still requires selected, matching successful inputs and two grounded observations', t => {
  const {visual,proof,verify,save} = fixture(t);
  Object.assign(visual,{vlm_dispatched:true,vlm_chart_count:1,observation_mode:'direct_image_reading'});
  Object.assign(proof,{source_agent:'vlm-visual-analyzer',stage:'final_vlm_output',skeleton_overwritten:true,
    figure_inputs_attempted:[figure],figure_inputs_read_successfully:[figure]});
  delete proof.vlm_fallback_chain;
  visual.chart_inventory=[{figure,read_status:'READ_SUCCESS',purpose:'Inspect trends'}];
  const observations=visual.visual_observations[0].observations;
  observations.push({...observations[0],description:'Peak at 03:00'});
  verify(visual,'PASS');
  verify({...visual,vlm_dispatched:false},'FAIL');
  verify({...visual,analysis_provenance:{...proof,figure_inputs_read_successfully:[]}},'FAIL');
  verify({...visual,analysis_provenance:{...proof,skeleton_overwritten:false}},'FAIL');
  observations[1].ontology_context={};
  verify(visual,'FAIL');
  observations[1].ontology_context=observations[0].ontology_context;
  save('03_figures/vlm_input_manifest.json',{vlm_images:[]});
  verify(visual,'FAIL');
});
