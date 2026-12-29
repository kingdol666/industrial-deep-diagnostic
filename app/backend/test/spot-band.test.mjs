import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '../../..');
const python = join(root, '.claude/shared/scripts/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const spot = join(root, '.claude/skills/industrial-judge/scripts/spot-check.py');
const options = {skip: !existsSync(python) && 'shared venv required'};

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'idd-band-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const out = join(dir, '02_processed');
  mkdirSync(out);
  const save = (name, value) => {
    const bytes = typeof value === 'string' ? value : JSON.stringify(value);
    writeFileSync(join(out,name), bytes);
    return createHash('sha256').update(bytes).digest('hex');
  };
  const raw = [0,2,3,4,null,7,8,1,2,3,1,0].map((x,i) => ({
    time:new Date(i*60000).toISOString(), x, spike:i === 11 ? 13 : 1, constant:'0.1',
    single:i === 0 ? '5' : null, excluded:i === 2 ? '9' : null, empty:i % 2 ? 'NaN' : null,
  }));
  // Prepared inputs deliberately differ. The band check must use pre-cleaning values.
  const clean = raw.map(r => Object.fromEntries(Object.entries({...r,x:0}).map(([k,v]) => [k, String(v ?? 0)])));
  const cols = Object.keys(clean[0]);
  const csv = rows => [cols.join(','), ...rows.map(r => Object.values(r).join(',')), ''].join('\n');
  const pick = clean.map((_,i) => i).filter(i => i !== 2);
  const regime = {steady_row_indices:pick,total_rows:raw.length,sufficient_steady_data:true,
    per_row_labels:raw.map((_,i) => i === 2 ? 'transition' : 'steady')};
  const gate = {data_source:'cleaned',integrity_checks:{row_count_check:{cleaned_rows:raw.length}}};
  save('cleaned_data_steady_only.csv',csv(pick.map(i => clean[i])));
  save('stats_inputs.json',{data_source:'cleaned',time_column:'time',source_columns:cols,
    'data.json':save('data.json',raw), 'cleaned_data.json':save('cleaned_data.json',clean),
    'cleaned_data.csv':save('cleaned_data.csv',csv(clean)), 'cleaning_integrity.json':save('cleaning_integrity.json',gate),
    'production_regime_filter.json':save('production_regime_filter.json',regime)});
  save('validate_report.json',{statistics_input:{population:'steady',sample_size:pick.length}});
  const section = n => ({available:true,sample_size:n,columns:{constant:{
    available:true,n,span_hours:11/60,slope_per_hour:0,fitted_change:0,endpoint_change:0,
  }}});
  save('elapsed_trends.json',{time_column:'time',full:section(raw.length),steady:section(pick.length)});
  return (...bands) => spawnSync(python,['-B',spot,dir,...bands.flatMap(b => ['--band',...b])],{
    encoding:'utf8', windowsHide:true, timeout:15000,
    env:{...process.env,PYTHONUTF8:'1',OPENBLAS_NUM_THREADS:'1',MKL_NUM_THREADS:'1',OMP_NUM_THREADS:'1'},
  });
}

test('spot bands use closed bounds on raw data and break at missing and non-steady rows', options, t => {
  const result = fixture(t)(['x','0','1'],['spike','1','13'],['constant','0.1','1'],['single','0','1']);
  assert.equal(result.status,0,result.stderr);
  const {full,steady} = JSON.parse(result.stdout);
  const [x,spike,constant,single] = full.bands;
  assert.deepEqual([x.n,x.missing,x.minimum,x.maximum],[11,1,0,8]);
  assert.deepEqual(x.reference,{lower:0,upper:1,outside_count:7,longest_run:3,longest_rows_1based:[2,4]});
  assert.deepEqual(steady.bands[0].reference,{lower:0,upper:1,outside_count:6,longest_run:2,longest_rows_1based:[6,7]});
  assert.equal(spike.reference.outside_count,0);
  assert.equal(spike.sample_3sigma.outside_count,1);
  assert.equal(spike.sample_3sigma.mean,2);
  assert.ok(Math.abs(spike.sample_3sigma.upper - (2 + 3*Math.sqrt(12))) < 1e-12);
  assert.ok(Math.abs(spike.sample_3sigma.lower - (2 - 3*Math.sqrt(12))) < 1e-12);
  assert.notEqual(spike.sample_3sigma.mean,steady.bands[1].sample_3sigma.mean);
  assert.equal(constant.sample_3sigma.status,'constant');
  assert.equal(constant.sample_3sigma.outside_count,0);
  assert.equal(single.reference.outside_count,1);
  assert.equal(single.sample_3sigma.status,'insufficient_sample');
  assert.equal(single.sample_3sigma.outside_count,null);
  assert.equal(single.sample_3sigma.upper,null);
  assert.equal(x.values,undefined);
  assert.equal(x.source_rows_1based,undefined);
});

test('invalid bounds, absent channels and no usable raw observations fail the entire check', options, t => {
  const run = fixture(t);
  for (const band of [['x','2','2'],['x','2','1'],['x','bad','3'],['x','NaN','1'],['x','0','inf'],
    ['missing','0','1'],['empty','0','1'],['excluded','0','1']]) {
    const result = run(['spike','0','1'],band);
    assert.equal(result.status,2,result.stderr);
    assert.equal(result.stdout,'');
    assert.match(result.stderr,/finite LOWER|convert string to float|Missing raw column|no finite raw values/);
  }
});
