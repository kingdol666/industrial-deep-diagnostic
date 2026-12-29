import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = join(import.meta.dirname,'../../..');
const append = join(root,'.claude/shared/scripts/append-pipeline-event.mjs');
const schema = JSON.parse(readFileSync(join(root,'.claude/shared/schemas/judge_feedback_schema.json')));

test('completion retries validate current files, keep the original receipt and respect terminal resets',t=>{
  const dir = mkdtempSync(join(tmpdir(),'idd-completion-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const save = (file,data)=>writeFileSync(join(dir,file),typeof data==='string'?data:JSON.stringify(data));
  const records = ()=>readFileSync(join(dir,'.pipeline_events.jsonl'),'utf8').trim().split('\n').map(l=>JSON.parse(l));
  const manifest = ()=>JSON.parse(readFileSync(join(dir,'run_manifest.json')));
  const call = (event,...args)=>spawnSync(process.execPath,[append,dir,'--event',event,...args],
    {encoding:'utf8',windowsHide:true,timeout:15000});
  const ok = (...args)=>{
    const out=call(...args);
    assert.equal(out.status,0,out.stderr);
    return JSON.parse(out.stdout);
  };
  mkdirSync(join(dir,'05_review'));
  save('run_manifest.json',{steps:[{step:'present',status:'pending'}]});
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS');
  const criteria_scores=Object.fromEntries(schema.properties.criteria_scores.required.map(k=>[k,{score:9}]));
  save('05_review/judge_feedback.json',{overall_score:90,criteria_scores,verdict:'pass',blocking_issues:[]});
  const finish=['run_completed','--step','present','--status','PASS'];
  const first=ok(...finish).event;
  ok('enhance_skipped','--step','finalize');
  assert.equal(ok('run_completed','--step','finalize').duplicate,true);
  ok('artifact_check_complete','--step','present');
  assert.deepEqual(ok(...finish).event,first);
  assert.equal(manifest().steps[0].completed_at,first.timestamp);
  assert.deepEqual(records().map(e=>e.event),['run_completed','enhance_skipped','artifact_check_complete']);
  save('05_review/optimizer_preflight.md','REJECTED');
  assert.match(call(...finish).stderr,/PREFLIGHT_PASS/);
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS');
  save('run_manifest.json','{');
  assert.equal(ok(...finish).duplicate,true);
  assert.equal(manifest().steps.find(s=>s.step==='present').completed_at,first.timestamp);
  ok('run_failed','--step','present','--status','FAIL');
  assert.equal(ok(...finish).duplicate,undefined);
  ok('repair_spawn','--step','diagnostician');
  assert.match(call(...finish).stderr,/PREFLIGHT_PASS/);
  ok('agent_complete','--agent','diagnostician');
  const preflight=['--agent','report-reviewer','--step','audit','--data','{"audit_mode":"pre_report"}'];
  ok('agent_start',...preflight);
  ok('agent_complete',...preflight);
  assert.equal(ok(...finish).duplicate,undefined);
  assert.equal(records().filter(e=>e.event==='run_completed').length,3);
});
