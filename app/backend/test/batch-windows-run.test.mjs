import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const base = fileURLToPath(new URL('../../../.claude/', import.meta.url));
const py = join(base, 'shared/scripts/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const script = join(base, 'skills/industrial-data-processor/scripts/batch_windows.py');
const opts = {skip: !existsSync(py) && 'shared venv required'};

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'idd-batch-window-'));
  t.after(() => rmSync(root,{recursive:true,force:true}));
  const data = join(root,'00_input','data');
  mkdirSync(data,{recursive:true});
  writeFileSync(join(data,'../report_context.json'), JSON.stringify({line_id:'L',
    window:{from:'2026-06-01T04:00:00Z',to:'2026-06-01T10:00:00Z'}}));
  const file = join(data,'test.csv');
  writeFileSync(file, 'start_time,end_time,code\n2026-06-01 11:50:00,2026-06-01 12:10:00,first\n2026-06-01 13:00:00,2026-06-01 17:00:00,second\n2026-06-01 16:00:00,2026-06-01 19:00:00,third\n');
  writeFileSync(join(data,'test.manifest.json'), JSON.stringify({line_id:'L',tool_id:'test',call_id:'sample',http_status:200,profile:'table'}));
  const run = (...args) => spawnSync(py, ['-B',script,root,...args],{encoding:'utf8',timeout:12000,
    env:{...process.env,PYTHONUTF8:'1',IDD_LINE_ID:'L'}});
  return {root, data, file, run};
}
test('CP-4 uses exact local endpoints, counts shared time once and rechecks raw bytes',opts,t=>{
  const {root,file,run}=fixture(t);
  assert.notEqual(run().status,0);
  const ready=run('--offset','+08:00');
  assert.equal(ready.status,0,ready.stderr);
  const [s]=JSON.parse(readFileSync(join(root,'02_processed/batch_windows.json'))).sources;
  assert.deepEqual(s.gaps,[{start:'2026-06-01T12:10:00+08:00',end:'2026-06-01T13:00:00+08:00',seconds:3000}]);
  assert.deepEqual([s.single_seconds,s.overlap_seconds,s.covered_seconds,s.window_seconds],[15000,3600,18600,21600]);
  assert.equal(run('--verify').status,0);
  appendFileSync(file,'2026-06-01 12:10:00,2026-06-01 12:50:00,new\n');
  assert.notEqual(run('--verify').status,0);
});
test('CP-4 ignores unrelated supplementary tables and refuses another line',opts,t=>{
  const {data,file,run}=fixture(t);
  writeFileSync(join(data,'test.manifest.json'), JSON.stringify({line_id:'other',tool_id:'test',http_status:200,profile:'table'}));
  assert.match(run('--offset','+08:00').stderr,/lines do not match/);
  writeFileSync(file,'product,unit\nfilm,m\n');
  assert.equal(run('--verify').status,0);
});

test('an overlap is not containment, even when the clipped intervals are nested',opts,t=>{
  const {file,run}=fixture(t);
  appendFileSync(file,'2026-06-01 16:50:00,2026-06-01 19:07:00,fourth\n');
  assert.notEqual(run('--intersections').status,0);
  assert.equal(run('--offset','+08:00').status,0);
  const [s]=JSON.parse(run('--intersections').stdout);
  assert.equal(s.pairs.length,3);
  assert.deepEqual(s.pairs.at(-1),{rows:[4,5],first_within_second:false,second_within_first:false,
    original_seconds:7800,in_window_seconds:4200});
  assert.equal(s.truncated,false);
  appendFileSync(file,'2026-06-01 17:00:00,2026-06-01 17:01:00,new\n');
  assert.notEqual(run('--intersections').status,0);
});
