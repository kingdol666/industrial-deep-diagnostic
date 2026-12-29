import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { test } from 'node:test';
import { validateFiles } from '../../../.claude/shared/scripts/validate.mjs';

const root = join(import.meta.dirname, '../../..');
const python = join(root, '.claude/shared/scripts/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const scripts = join(root, '.claude/skills/industrial-data-processor/scripts');
const options = {skip: !existsSync(python) && 'shared venv required'};
const map = 'fig6_causal_evidence_map.png';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'idd-causal-plot-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const data = join(dir,'02_processed');
  const figures = join(dir,'03_figures');
  mkdirSync(data);
  const manifest = join(figures,'plot_manifest.json');
  const save = (name, obj) => {
    const raw = JSON.stringify(obj);
    writeFileSync(join(data,name),raw);
    return createHash('sha256').update(raw).digest('hex');
  };
  const rows = Array.from({length:24}, (_,i) => ({time:i,pressure:i+1,rate:50-2*(i+1)}));
  writeFileSync(join(data,'cleaned_data.csv'),['time,pressure,rate', ...rows.map(r => Object.values(r).join(','))].join('\n'));
  const sha = save('data.json',rows);
  const gate = save('cleaning_integrity.json',{data_source:'raw_fallback',integrity_checks:{row_count_check:{raw_rows:24}}});
  save('stats_inputs.json',{'data.json':sha,'cleaning_integrity.json':gate,data_source:'raw_fallback'});
  save('feature_summary.json',{});
  save('anomaly_report.json',{});
  const edge = {from:'pressure',to:'rate',method:'pearson',r:-1,p_value:0};
  const report = {statistics_input:{population:'raw',sample_size:24,input_sha256:sha},
    correlation:{target_analysis:{rate:{pearson_correlations:{pressure:{r:-1,p:0,n:24}}}}}};
  save('validate_report.json',report);
  const run = (script,...args) => {
    const result = spawnSync(python, ['-B',join(scripts,script),...args],{cwd:dir,encoding:'utf8',windowsHide:true,
      timeout:30000,env:{...process.env,PYTHONUTF8:'1',OPENBLAS_NUM_THREADS:'1',OMP_NUM_THREADS:'1',MPLCONFIGDIR:join(dir,'mpl')}});
    assert.equal(result.status,0,result.stderr+result.stdout);
    return result.stdout;
  };
  function visualize() {
    return run('dp_toolkit.py','visualize',join(data,'data.json'),join(data,'feature_summary.json'),
      join(data,'anomaly_report.json'),figures+sep,'--key-params','pressure','--target-cols','rate');
  }
  function verify() {
    const pm = JSON.parse(readFileSync(manifest));
    const schema = validateFiles(join(root,'.claude/shared/schemas/plot_manifest_schema.json'),manifest);
    assert.equal(schema.valid,true,JSON.stringify(schema.errors));
    assert.equal(pm.metadata.total_plots,pm.plots.length);
    for (const plot of pm.plots) assert.equal(plot.path,'03_figures/'+plot.filename);
    assert.match(run('plot_verification.py',dir),/PLOT_VERIFICATION_PASSED/);
    return pm;
  }
  return {dir,figures,manifest,edge,report,save,run,visualize,verify};
}

test('causal plot requires current measured target tests and cannot reappear as a stale discovered PNG', options, t => {
  const {dir,figures,edge,report,save,run,visualize,verify} = fixture(t);
  const source = edges => save('causal_evidence_map.json',{edges,colinear_groups:[],root_cause_candidates:[]});
  source([]);
  assert.match(visualize(),/SKIPPED .*No tested edges/);
  assert.equal(existsSync(join(figures,map)),false);
  assert.equal(verify().skipped_plots[0].filename,map);
  source([edge]);
  visualize();
  const chart = verify().plots.find(p => p.filename === map);
  assert.equal(chart.plot_type,'top_correlation_bar');
  assert.deepEqual(chart.params,['pressure','rate']);
  source([{...edge,r:0.1},{...edge,p_value:0.1},{...edge,method:'spearman'},{...edge,p_value:null}]);
  assert.match(visualize(),/SKIPPED .*match current target tests/);
  run('generate_vlm_manifest.py',dir);
  assert.equal(verify().plots.some(p => p.filename === map),false);
  source([edge]);
  report.statistics_input.input_sha256='outdated';
  save('validate_report.json',report);
  assert.match(visualize(),/SKIPPED .*statistics do not match/);
  assert.equal(verify().plots.some(p => p.filename === map),false);
});

test('adaptive charts and VLM discovery retain usable paths and schema metadata', options, t => {
  const {dir,manifest,run,verify} = fixture(t);
  run('adaptive_charts.py',dir,'--time-col','time');
  const initial = JSON.parse(readFileSync(manifest));
  assert.equal(initial.metadata,undefined);
  for (const p of initial.plots) assert.equal(p.path,'03_figures/'+p.filename);
  assert.match(run('plot_verification.py',dir),/PLOT_VERIFICATION_PASSED/);
  run('generate_vlm_manifest.py',dir);
  const pm = verify();
  assert.ok(pm.plots.length >= 2);
  const count = pm.plots.length;
  pm.plots.pop();
  delete pm.plots[0].path;
  writeFileSync(manifest,JSON.stringify(pm));
  run('generate_vlm_manifest.py',dir);
  assert.equal(verify().plots.length,count);
});
