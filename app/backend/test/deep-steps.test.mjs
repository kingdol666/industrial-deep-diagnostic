import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, existsSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { elapsedTimes, readTiming } from '../../../.claude/skills/industrial-analysis-auto/scripts/pipeline-timing.mjs';
import { preflightPassed, runSchemaValidation } from '../../../.claude/skills/industrial-analysis-auto/scripts/stage-validation.mjs';
import { validateFiles } from '../../../.claude/shared/scripts/validate.mjs';
import { buildIntentDirective } from '../src/engine/claude-client.mjs';

const root = join(import.meta.dirname, '../../..');
const auto = join(root,'.claude/skills/industrial-analysis-auto');
const helper = join(auto,'scripts/deep-steps.mjs');
function passingJudge() {
  const schema = JSON.parse(readFileSync(join(auto,'schemas/judge_feedback_schema.json'),'utf8'));
  const criteria_scores = Object.fromEntries(schema.properties.criteria_scores.required.map(k => [k,{score:9}]));
  return {verdict:'pass', overall_score:90, criteria_scores, blocking_issues:[]};
}
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'idd-deep-step-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const save = (p, o) => {
    const file = join(dir,p);
    mkdirSync(dirname(file),{recursive:true});
    writeFileSync(file,typeof o === 'string' ? o : JSON.stringify(o));
    return file;
  };
  return {dir,save};
}
const exec = (script, args, env = {}) => spawnSync(process.execPath,[script,...args], {
  cwd:root, encoding:'utf8', windowsHide:true, timeout:30000, env:{...process.env,...env},
});

test('one CSV bundle: bind the line and workspace, no unscoped ontology or fabricated agent dispatch', t => {
  const {dir,save} = fixture(t);
  const csv = save('input/sample.csv','time,pressure\n2026-05-01 12:00:00,12\n2026-05-01 12:00:30,14\n');
  const sidecar = o => save('input/sample.manifest.json',o);
  const env = {IDD_LINE_ID:'A',IDD_WORKSPACE_DIR:join(dir,'out')};
  const prepare = () => exec(helper,['prepare','iddline_ab',''+dirname(csv),'查压力波动','auto'],env);
  sidecar({line_id:'B'});
  assert.match(prepare().stderr,/line mismatch/);
  sidecar({line_id:'A',sha256:'incorrect'});
  assert.match(prepare().stderr,/SHA-256 mismatch/);
  sidecar({line_id:'A',rows:2,columns:['time','pressure']});
  const res = prepare();
  assert.equal(res.status,0,res.stderr);
  const {run_dir:run, ontology_reused, rows} = JSON.parse(res.stdout);
  assert.equal(dirname(run),env.IDD_WORKSPACE_DIR);
  assert.equal(ontology_reused,false);
  assert.equal(rows,2);
  assert.equal(JSON.parse(readFileSync(join(run,'00_input/run_config.json'))).run_mode,'full');
  assert.doesNotMatch(readFileSync(join(run,'.pipeline_events.jsonl'),'utf8'),/agent_start|agent_complete/);
  const mismatch = exec(helper,['prepare','iddline_ab2',csv,'按产线复核','reuse',join(dir,'other/ontology.json')],
    {...env,IDD_ONTOLOGY_SOURCE:join(dir,'own/ontology.json')});
  assert.equal(mismatch.status,0,mismatch.stderr);
  const fallback = JSON.parse(mismatch.stdout);
  assert.equal(fallback.ontology_reused,false);
  assert.deepEqual(JSON.parse(readFileSync(join(fallback.run_dir,'00_input/run_config.json'))).ontology,{mode:'full',source:null});
  save('input/extra.csv','a\n1\n');
  assert.match(prepare().stderr,/Complex input/);
});

test('validation diagnostics are independent across a batch, including missing CP-4 evidence', t => {
  const {dir,save} = fixture(t);
  const schema = save('schema.json',{type:'object',required:['x']});
  const bad = validateFiles(schema,save('bad.json',{}));
  assert.equal(validateFiles(schema,save('ok.json',{x:1})).valid,true);
  assert.equal(bad.errors.length,1);
  const failed = runSchemaValidation(dir,auto,{processingOnly:true}).details.filter(x=>x.critical);
  assert.ok(failed.some(x=>x.path==='02_processed/analysis_parameter_selection.json' && x.status.includes('MISSING')));
  assert.ok(!failed.some(x=>x.path.startsWith('04_diagnostics')));
});

test('batch evidence reads return exact source paths, retain zero/null and fail on gaps or traversal', t => {
  const {dir,save}=fixture(t);
  const reader=join(root,'.claude/shared/scripts/evidence-read.mjs');
  save('02_processed/validate_report.json',{summary:{'A/B':[0,null]}});
  save('03_figures/image_captions.json',{plots:['test']});
  save('02_processed/cleaned_data.json',[1]);
  const index=JSON.parse(exec(reader,[dir]).stdout);
  assert.deepEqual(index.validate_report.keys,['summary']);
  assert.ok(!index.cleaned_data);
  const res = exec(reader,[dir,'validate_report/summary/A~1B','image_captions/plots/0']);
  assert.equal(res.status,0,res.stderr);
  const values = JSON.parse(res.stdout);
  assert.deepEqual(values['validate_report/summary/A~1B'],{file:'02_processed/validate_report.json',value:[0,null]});
  assert.equal(values['image_captions/plots/0'].value,'test');
  const bad=exec(reader,[dir,'../other','validate_report/toString','validate_report/missing']);
  assert.equal(bad.status,1);
  assert.ok(Object.values(JSON.parse(bad.stdout)).every(x=>x.error));
});

test('diagnostician batches the four strict schemas and independent CP-5, failing closed', t => {
  const {dir,save}=fixture(t);
  const skill=join(auto,'../industrial-diagnostician');
  for(const name of ['diagnosis','evidence','confidence','reasoning_chain']) save('04_diagnostics/'+name+'.json',{});
  const result=exec(join(skill,'scripts/schema-validation-loop.mjs'),[dir,skill,'diagnostician','--quality']);
  assert.equal(result.status,2,result.stderr);
  const {checks}=JSON.parse(result.stdout);
  assert.equal(checks.filter(c=>c.schema.endsWith('_schema.json') && !c.valid).length,4);
  assert.equal(checks.find(c=>c.schema==='CP-5').valid,false);
});

test('parallel preflight cannot be skipped, merely mentioned or contradicted', t => {
  const {dir,save} = fixture(t);
  save('00_input/run_config.json',{run_mode:'full'});
  save('05_review/judge_feedback.json',passingJudge());
  assert.equal(preflightPassed(dir),false);
  const pre = str => save('05_review/optimizer_preflight.md',str);
  pre('## 结论: **PREFLIGHT_PASS**\nFATAL = 0');
  assert.equal(preflightPassed(dir),true);
  pre('PREFLIGHT_PASS\nPREFLIGHT_BLOCKED');
  assert.equal(preflightPassed(dir),false);
  pre('After repair use PREFLIGHT_PASS');
  assert.equal(preflightPassed(dir),false);
  for (const text of ['> PREFLIGHT_PASS','~~~md\nPREFLIGHT_PASS\n~~~',
    'PREFLIGHT_PASS required to proceed','PREFLIGHT_PASS\nPreflight verdict: PREFLIGHT_BLOCKED',
    'PREFLIGHT_PASS\n| FATAL | 2 |','PREFLIGHT_PASS\n预审结论：preflight_needs_repair']) {
    pre(text);
    assert.equal(preflightPassed(dir),false,text);
  }
  pre('## Preflight Verdict: **PREFLIGHT_PASS**\n| FATAL | 0 |');
  assert.equal(preflightPassed(dir),true);
  pre('PREFLIGHT_PASS\nFATAL = 2');
  assert.equal(exec(helper,['chapters',dir]).status,1);
  assert.ok(!existsSync(join(dir,'advisory')));
});

test('reporter and completion events cannot bypass physical review or a failed Judge after repair', t => {
  const {dir,save} = fixture(t);
  save('run_manifest.json',{steps:[{step:'judge',status:'completed'},{step:'reporter',status:'pending'}],execution_policy:{run_mode:'full'}});
  save('00_input/run_config.json',{run_mode:'full'});
  save('05_review/judge_feedback.json',passingJudge());
  save('05_review/optimizer_preflight.md','PREFLIGHT_NEEDS_REPAIR');
  const append = (event,agent) => exec(join(root,'.claude/shared/scripts/append-pipeline-event.mjs'),
    [dir,'--event',event,'--agent',agent]);
  assert.match(append('agent_start','reporter').stderr,/PREFLIGHT_PASS/);
  assert.match(append('run_completed','main-agent').stderr,/PREFLIGHT_PASS/);
  assert.equal(existsSync(join(dir,'.pipeline_events.jsonl')),false);
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS');
  save('05_review/judge_repair_summary.json',{converged:false,rounds_attempted:3});
  save('05_review/judge_feedback.json',{...passingJudge(),overall_score:89,verdict:'needs_repair'});
  assert.match(append('agent_start','reporter').stderr,/JUDGE_GATE_NOT_PASSED/);
  save('05_review/judge_feedback.json',passingJudge());
  const ok=append('agent_start','reporter');
  assert.equal(ok.status,0,ok.stderr);
});

test('repair reopens dependent steps, rechecks preflight and lets both HTML roles run', t => {
  const {dir,save} = fixture(t);
  const steps=['data_processor','diagnostician','judge','reporter','audit','present']
    .map(step=>({step,status:'completed',attempts:1}));
  save('run_manifest.json',{steps,execution_policy:{run_mode:'full'}});
  save('00_input/run_config.json',{run_mode:'full'});
  save('05_review/judge_feedback.json',passingJudge());
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS');
  const append = (event,agent,...rest) => exec(join(root,'.claude/shared/scripts/append-pipeline-event.mjs'),
    [dir,'--event',event,'--agent',agent,...rest]);
  function ok(...args) {
    const result=append(...args);
    assert.equal(result.status,0,result.stderr);
  }
  const manifest=()=>JSON.parse(readFileSync(join(dir,'run_manifest.json')));
  assert.match(append('agent_start','diagnostician').stderr,/STEP_ALREADY_COMPLETED/);
  assert.equal(append('repair_spawn','diagnostician').status,1);
  assert.equal(append('repair_spawn','main-agent','--step','audit').status,1);
  assert.equal(manifest().steps.find(x=>x.step==='judge').status,'completed');
  ok('repair_spawn','main-agent','--step','diagnostician');
  assert.equal(manifest().pipeline.diag_iters_total,1);
  for (const name of ['diagnostician','judge']) {
    ok('agent_start',name);
    ok('agent_complete',name);
  }
  assert.match(append('agent_start','reporter').stderr,/PREFLIGHT_PASS/);
  const pre=['report-reviewer','--step','audit','--data','{"audit_mode":"pre_report"}'];
  ok('agent_start',...pre);
  ok('agent_complete',...pre,'--files','05_review/optimizer_preflight.md');
  assert.equal(manifest().steps.find(x=>x.step==='audit').status,'pending');
  for(const name of ['reporter','report-reviewer']) {
    ok('agent_start',name);
    ok('agent_complete',name);
  }
  for (const role of ['html-visualizer','html-reviewer']) {
    ok('agent_start',role,'--step','present');
    ok('agent_complete',role,'--step','present');
  }
  assert.equal(manifest().steps.find(x=>x.step==='present').status,'pending');
  ok('run_completed','main-agent');
  assert.equal(manifest().steps.find(x=>x.step==='present').status,'completed');
});

function reportFixture(t) {
  const {dir,save} = fixture(t);
  const load = file => JSON.parse(readFileSync(join(dir,file)));
  const manifest = () => load('run_manifest.json');
  const append = (event,agent,...rest) => exec(join(root,'.claude/shared/scripts/append-pipeline-event.mjs'),
    [dir,'--event',event,'--agent',agent,...rest]);
  function ok(...args) {
    const result=append(...args);
    assert.equal(result.status,0,result.stderr);
  }
  function blocked(pattern,...args) {
    const result=append(...args);
    assert.equal(result.status,1,result.stdout);
    assert.match(result.stderr,pattern);
  }
  const repair=['report_repair','main-agent','--step','reporter','--data','{"reason":"chapter mismatch"}'];
  const finish=['run_completed','main-agent','--step','present'];
  const html=(role)=>[role,'--step','present'];
  const diagnosticFiles=['diagnosis','evidence','confidence','reasoning_chain'].map(name => '04_diagnostics/' + name + '.json');
  for (const file of diagnosticFiles) save(file,{id:1,finding:'same'});
  save('run_manifest.json',{steps:['data_processor','diagnostician','judge','reporter','audit','present']
    .map(step=>({step,status:step==='data_processor'?'completed':'pending'})),execution_policy:{run_mode:'full'}});
  save('00_input/run_config.json',{run_mode:'full'});
  save('05_review/judge_feedback.json',passingJudge());
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS');
  save('report.md','original');
  save('run_summary.json',{});
  save('optimizer.md','ENDORSED\nold');
  save('diagnostic-report.html','old');
  save('05_review/html_review.json',{verdict:'pass'});
  ok('run_initialized','main-agent','--step','setup');
  for (const name of ['diagnostician','judge']) {
    ok('agent_start',name);
    ok('agent_complete',name);
  }
  return {dir,save,load,manifest,ok,blocked,repair,finish,html,diagnosticFiles};
}

test('report-only repairs preserve CP-6, require fresh review and HTML, replay and cap at two', t => {
  const {dir,save,manifest,ok,blocked,repair,finish,html,diagnosticFiles}=reportFixture(t);
  blocked(/completed diagnosis/,...repair);
  ok('agent_start','reporter');
  ok('agent_complete','reporter','--files','report.md,run_summary.json');
  blocked(/nonempty reason/,'report_repair','reporter','--step','reporter','--data','{"reason":"wrong actor"}');
  blocked(/nonempty reason/,'report_repair','main-agent','--step','audit','--data','{"reason":"wrong step"}');
  blocked(/nonempty reason/,'report_repair','main-agent','--data','{"reason":"no step"}');
  blocked(/nonempty reason/,'report_repair','main-agent','--step','reporter','--data','{"reason":"  "}');
  ok('agent_start','report-reviewer');
  blocked(/active/,...repair);
  ok('agent_complete','report-reviewer','--files','optimizer.md');
  ok('agent_start',...html('html-visualizer'));
  blocked(/active/,...repair);
  ok('agent_complete',...html('html-visualizer'));
  save('05_review/optimizer_preflight.md','PREFLIGHT_BLOCKED');
  blocked(/CP-6/,...repair);
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS');
  save('05_review/judge_feedback.json',{...passingJudge(),overall_score:89});
  blocked(/CP-6/,...repair);
  save('05_review/judge_feedback.json',passingJudge());
  ok(...repair);
  assert.equal(readFileSync(join(dir,'05_review/report_repair_1/report.md'),'utf8'),'original');
  const after = manifest();
  assert.equal(after.pipeline.report_repair_count,1);
  assert.equal(after.pipeline.diag_iters_total,0);
  assert.deepEqual(after.steps.slice(1).map(s=>s.status),['completed','completed','pending','pending','pending']);
  for (const file of diagnosticFiles) {
    save(file,{id:1,finding:'changed'});
    blocked(/Diagnostic input changed/,'agent_start','reporter');
    save(file,JSON.stringify({finding:'same',id:1},null,2));
  }
  blocked(/approval chain/,...finish);
  blocked(/approval chain/,'run_completed','report-reviewer','--step','audit','--data','{"audit_mode":"pre_report"}');
  blocked(/Missing new agent_start/,'agent_complete','reporter');
  blocked(/assigned roles/,'step_complete','main-agent','--step','reporter');
  blocked(/approval chain/,'artifact_finalize_complete','main-agent','--step','present');
  const finalized=exec(join(auto,'scripts/pipeline-finalize.mjs'),[dir,auto]);
  assert.equal(finalized.status,1,finalized.stderr);
  assert.ok(JSON.parse(finalized.stdout).steps_summary.event_archive.checks.some(c=>c.label==='Finalize Event' && c.critical));
  for (const round of [1,2]) {
    ok('agent_start','reporter');
    blocked(/unchanged output/,'agent_complete','reporter');
    save('report.md','report ' + round);
    ok('agent_complete','reporter','--files','report.md,run_summary.json');
    blocked(/approval chain/,...finish);
    blocked(/Missing new agent_start/,'agent_complete','report-reviewer');
    ok('agent_start','report-reviewer');
    blocked(/unchanged output/,'agent_complete','report-reviewer');
    save('optimizer.md',round===1?'CONDITIONAL\nchapter mismatch':'ENDORSED\nreviewed 2');
    ok('agent_complete','report-reviewer','--files','optimizer.md');
    if (round===1) {
      blocked(/ENDORSED/,...finish);
      save('05_review/optimizer_preflight.md','PREFLIGHT_PASS\nrevised findings');
      blocked(/Diagnostic input changed/,...repair);
      save('05_review/optimizer_preflight.md','PREFLIGHT_PASS\r\n');
      ok(...repair);
      save('run_manifest.json','{');
    }
  }
  const rebuilt=manifest();
  assert.equal(rebuilt.rebuilt_from_events,true);
  assert.equal(rebuilt.pipeline.report_repair_count,2);
  assert.equal(rebuilt.pipeline.repair_spawn_count,0);
  for (const name of ['reporter','audit']) assert.equal(rebuilt.steps.find(s=>s.step===name).attempts,3);
  blocked(/Maximum two/,...repair);
  blocked(/html-visualizer/,...finish);
  save('00_input/html_opt_out','late');
  blocked(/html-visualizer/,...finish);
  rmSync(join(dir,'00_input/html_opt_out'));
  ok('step_start','main-agent','--step','present');
  ok('agent_start',...html('html-visualizer'));
  save('diagnostic-report.html','revised');
  save('render_manifest.json',{});
  save('html_selfcheck.json',{});
  ok('agent_complete',...html('html-visualizer'));
  blocked(/html-reviewer/,...finish);
  ok('agent_start',...html('html-reviewer'));
  blocked(/already running: html-reviewer/,'agent_start',...html('html-visualizer'));
  blocked(/unchanged output/,'agent_complete',...html('html-reviewer'));
  save('05_review/html_review.json',{verdict:'pass',round:2});
  ok('agent_complete',...html('html-reviewer'));
  ok('agent_start',...html('html-visualizer'));
  save('diagnostic-report.html','revised after self-check');
  ok('agent_complete',...html('html-visualizer'));
  blocked(/html-reviewer/,...finish);
  blocked(/html-reviewer/,'step_complete','main-agent','--step','present');
  blocked(/Missing new agent_start/,'agent_complete',...html('html-reviewer'));
  ok('agent_start',...html('html-reviewer'));
  save('05_review/html_review.json',{verdict:'pass',round:2,revision:2});
  ok('agent_complete',...html('html-reviewer'));
  save('report.md','modified after signing');
  blocked(/approval chain: reporter/,...finish);
  save('report.md','report 2');
  save('optimizer.md','ENDORSED\nold');
  blocked(/approval chain: report-reviewer/,...finish);
  save('optimizer.md','ENDORSED\nreviewed 2');
  save('05_review/judge_feedback.json',{...passingJudge(),summary:'later revision'});
  blocked(/Diagnostic input changed/,...finish);
  save('05_review/judge_feedback.json',passingJudge());
  ok(...finish);
  assert.equal(manifest().status,'completed');
  assert.equal(readFileSync(join(dir,'05_review/report_repair_2/report.md'),'utf8'),'report 1');
});

test('completed presentation reopens only after a proven failed finalization and requires new approvals', t => {
  const {dir,save,load,manifest,ok,blocked,repair,finish,html}=reportFixture(t);
  const present=['main-agent','--step','present'];
  const file='pipeline_finalize_report.json';
  const log='.pipeline_events.jsonl';
  ok('agent_start','reporter');
  ok('agent_complete','reporter');
  ok(...repair);
  for (const round of [1,2]) {
    blocked(/approval chain: reporter/,...finish);
    ok('agent_start','reporter');
    save('report.md','corrected '+round);
    ok('agent_complete','reporter');
    blocked(/approval chain: report-reviewer/,...finish);
    ok('agent_start','report-reviewer');
    save('optimizer.md','ENDORSED\nrevision '+round);
    ok('agent_complete','report-reviewer');
    ok('step_start',...present);
    blocked(/approval chain: html-visualizer/,...finish);
    ok('agent_start',...html('html-visualizer'));
    save('diagnostic-report.html','revised '+round);
    save('render_manifest.json',{round});
    save('html_selfcheck.json',{round});
    ok('agent_complete',...html('html-visualizer'));
    blocked(/approval chain: html-reviewer/,...finish);
    ok('agent_start',...html('html-reviewer'));
    save('05_review/html_review.json',{verdict:'pass',round});
    ok('agent_complete',...html('html-reviewer'));
    ok('step_complete',...present);
    if (round===2) break;
    blocked(/without verified/,...repair);
    const finalized=exec(join(auto,'scripts/pipeline-finalize.mjs'),[dir,auto]);
    assert.equal(finalized.status,1,finalized.stderr);
    const failed=load(file);
    const history=readFileSync(join(dir,log),'utf8');
    assert.equal(failed.overall,'FAIL');
    assert.equal(manifest().status,'failed');
    rmSync(join(dir,file));
    blocked(/without verified/,...repair);
    save(file,{...failed,overall:'PASS'});
    blocked(/without verified/,...repair);
    save(file,{...failed,verified_at:'2020-01-01T00:00:00Z'});
    blocked(/without verified/,...repair);
    save(file,failed);
    save(log,history.split('\n').slice(0,-2).join('\n')+'\n');
    blocked(/without verified/,...repair);
    save(log,'{"event":"run_completed"}\n'+history);
    blocked(/already delivered/,...repair);
    save(log,'{"event":"artifact_finalize_start"}\n'+history);
    blocked(/active/,...repair);
    save(log,history);
    const before=manifest();
    save('run_manifest.json',{...before,status:'running'});
    blocked(/without verified/,...repair);
    save('run_manifest.json',before);
    ok(...repair);
    assert.equal(manifest().pipeline.report_repair_count,2);
    assert.equal(manifest().pipeline.repair_spawn_count,0);
    assert.deepEqual(load('05_review/report_repair_2/'+file),failed);
    assert.ok(readFileSync(join(dir,log),'utf8').startsWith(history));
  }
  ok(...finish);
  assert.equal(manifest().status,'completed');
  blocked(/Maximum two/,...repair);
});

test('CP-6 rejects placeholders, invalid scores and nested blockers before generating chapters', t => {
  const {dir,save} = fixture(t);
  save('00_input/run_config.json',{run_mode:'full'});
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS');
  for (const score of [undefined, 11, 9.5, '9', null]) {
    const judge = passingJudge();
    judge.criteria_scores.completeness = {score};
    save('05_review/judge_feedback.json',judge);
    assert.match(exec(helper,['chapters',dir]).stderr,/judge schema/);
  }
  save('05_review/judge_feedback.json',{...passingJudge(),reasoning_chain_audit:{blocking_issues:['review']}});
  assert.equal(exec(helper,['chapters',dir]).status,1);
  assert.ok(!existsSync(join(dir,'advisory')));
});

test('disclose opted-out steps on repair and retire previous chapter files', t => {
  const {dir,save} = fixture(t);
  save('00_input/run_config.json',{run_mode:'full'});
  save('05_review/judge_feedback.json',passingJudge());
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS');
  for (const step of ['case_recall','advisory']) {
    save(step + '/step_status.json',{status:'completed'});
    save(step + '/chapter.md','previous iteration');
    save('00_input/' + step + '_opt_out','');
  }
  const result=exec(helper,['chapters',dir]);
  assert.equal(result.status,0,result.stderr);
  assert.deepEqual(JSON.parse(result.stdout),{case_recall:'skipped',advisory:'skipped'});
  for (const step of ['case_recall','advisory']) assert.equal(existsSync(join(dir,step,'chapter.md')),false);
});

test('timing excludes overlapping wall time and repeated events, keeps distinct attempts', t => {
  const {dir, save} = fixture(t);
  const events=[
    [0,'judge'],[1,'report-reviewer'],[2,'judge'],[5,'judge',true],[6,'judge',true],
    [7,'report-reviewer',true],[8,'judge'],[9,'judge',true],[10,'reporter'],
  ].map(([second,agent,done]) => ({agent,step:agent==='report-reviewer'?'pre_report_audit':agent,
    timestamp:new Date(second*1000).toISOString(),event:done?'agent_complete':'agent_start'}));
  const summary=elapsedTimes(events);
  assert.equal(summary.completed_agent_union_ms,8000);
  assert.equal(summary.concurrent_agent_ms,4000);
  assert.equal(summary.duplicate_starts,1);
  assert.equal(summary.unmatched_completions,1);
  assert.equal(summary.stages.find(s=>s.stage==='judge').attempts,2);
  assert.deepEqual(summary.open_stages,['reporter']);
  save('.pipeline_events.jsonl',events.map(e=>JSON.stringify(e)).join('\n')+'\n{');
  save('02_processed/proc_cache_hit.json',{source_run_id:'previous'});
  assert.equal(readTiming(dir).malformed,1);
  assert.equal(readTiming(dir).stats_cache,'prior_run');
});

test('projection never assigns an assumed p-value or confidence', t => {
  const {dir,save}=fixture(t);
  save('02_processed/validate_report.json',{correlation:{pairwise:[
    {parameter:'unverified',target:'q',r:0.98},
    {parameter:'verified',target:'q',r:0.81,p_value:0.013},
  ]}});
  save('04_diagnostics/diagnosis.json',{hypotheses:{surviving:[{id:'H1'}]}});
  const check=exec(join(root,'.claude/shared/scripts/schema_conformance.mjs'),[dir]);
  assert.equal(check.status,0,check.stderr);
  const map=JSON.parse(readFileSync(join(dir,'02_processed/causal_evidence_map.json')));
  assert.deepEqual(map.edges.map(e=>[e.from,e.p_value]),[['verified',0.013]]);
  assert.deepEqual(map.root_cause_candidates,[]);
});

test('auto routing permits full deep diagnosis and the non-deep directive stays specialized', () => {
  const directive=buildIntentDirective('auto','line');
  assert.doesNotMatch(directive,/does NOT execute the default/);
  assert.match(directive,/--mode full/);
  assert.match(buildIntentDirective('stability-report','line'),/--mode fast/);
});
