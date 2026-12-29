import assert from 'node:assert/strict';
import { visualProvenanceIssue } from '../../../.claude/skills/industrial-analysis-auto/scripts/visual-provenance.mjs';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { scoreIssue, checkReviewCycle, REVIEW_POLICY } from '../../../.claude/shared/scripts/review-cycle.mjs';
import { elapsedTimes } from '../../../.claude/skills/industrial-analysis-auto/scripts/pipeline-timing.mjs';
import { checkOptimizerFile } from '../../../.claude/shared/scripts/check-optimizer.mjs';

const root = join(import.meta.dirname,'../../..');
const scripts = join(root,'.claude/skills/industrial-analysis-auto/scripts');
const judge = join(root,'.claude/skills/industrial-judge/scripts');
const append = join(root,'.claude/shared/scripts/append-pipeline-event.mjs');
const criteria = JSON.parse(readFileSync(join(judge,'../schemas/judge_feedback_schema.json'),'utf8'))
  .properties.criteria_scores.required;
const feedback = () => ({criteria_scores:Object.fromEntries(criteria.map(k=>[k,{score:9}])),
  overall_score:90, verdict:'pass', blocking_issues:[]});
function run(script, ...args) {
  return spawnSync(process.execPath,[script,...args],{cwd:root,encoding:'utf8',timeout:15000,windowsHide:true});
}
function fixture(t, mode='full') {
  const dir=mkdtempSync(join(tmpdir(),'idd-reviews-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const save = (p,value) => {
    const path=join(dir,p);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,typeof value === 'string' ? value : JSON.stringify(value));
  };
  save('00_input/run_config.json',{run_mode:mode,review_policy:REVIEW_POLICY});
  save('run_manifest.json',{steps:[{step:'diagnostician',status:'completed'},{step:'judge',status:'pending'},
    {step:'reporter',status:'pending'},{step:'audit',status:'pending'}],execution_policy:{run_mode:mode}});
  for (const key of ['diagnosis','evidence','reasoning_chain','confidence']) save('04_diagnostics/'+key+'.json',{});
  save('05_review/judge_feedback.json',feedback());
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS');
  save('.pipeline_events.jsonl',JSON.stringify({event:'run_initialized',review_policy:REVIEW_POLICY,run_mode:mode})+'\n');
  const event = (name,agent) => run(append,dir,'--event',name,'--agent',agent,
    ...(agent === 'report-reviewer'?['--step','audit','--data','{"audit_mode":"pre_report"}']:
      agent === 'main-agent'?['--step','diagnostician']:[]));
  const ok = (...args) => {const r=event(...args);assert.equal(r.status,0,r.stderr);};
  return {dir,save,event,ok};
}

test('reader brief separates observations from operating clearance and sample counts from duration',t=>{
  const {dir,save}=fixture(t);
  const issues=(impact,evidence)=>{
    save('report.md','## 1. 执行摘要\n**结论** 仍需核查。\n**影响** '+impact+
      '\n**依据** '+evidence+'\n**先做什么** 查记录。\n## 2. 附录\n旧稿写着无需停机。');
    const lint=run(join(scripts,'pre_audit_lint.mjs'),dir,'--report-only');
    assert.equal(lint.status,0,lint.stderr);
    return JSON.parse(lint.stdout).issues.filter(i=>i.rule==='L7_reader_scope');
  };
  assert.equal(issues('本窗无需停机处置。','最长连续仅 6 点（3 分钟）。').length,2);
  assert.equal(issues('无法决定是否需要停机。','连续 6 点，首末相隔 150 秒。').length,0);
});

test('an endorsed report cannot publish a stale reader brief or chart count',t=>{
  const {dir,save}=fixture(t);
  save('optimizer.md','# 审计总览\n统计核验 物理核验 数据 证据 诊断\n## 终审判定\nENDORSED\n');
  save('03_figures/plot_manifest.json',{plots:[{}]});
  save('report.md','## 1. 执行摘要\n**结论** A\n**影响** B\n**依据** C\n**先做什么** D\n');
  const reader_brief={conclusion:'A',impact:'B',evidence:'C',next_step:'D'};
  save('run_summary.json',{reader_brief,figure_count:1});
  assert.equal(checkOptimizerFile(dir).ok,true);
  save('run_summary.json',{reader_brief:{...reader_brief,impact:'old'},figure_count:2});
  const result=checkOptimizerFile(dir);
  assert.equal(result.ok,false);
  assert.match(result.reasons.join(' '),/impact, figure_count/);
  const final=run(join(scripts,'pipeline-finalize.mjs'),dir);
  const check=JSON.parse(final.stdout).steps_summary.event_archive.checks.find(c=>c.label==='Optimizer Content');
  assert.equal(check.critical,true);
  assert.equal(check.status,'INVALID: '+result.reasons.join('; '));
});

test('the reviewer owns scores, all ten integers must reconcile even for a non-pass',t=>{
  const {dir,save}=fixture(t);
  const fb=feedback();
  assert.equal(scoreIssue(fb),null);
  fb.criteria_scores[criteria[0]].score=8;
  fb.overall_score=93;
  assert.match(scoreIssue(fb),/89/);
  save('05_review/judge_feedback.json',fb);
  assert.equal(run(join(judge,'check-feedback.mjs'),dir).status,1);
  assert.equal(run(join(judge,'judge-gate-check.mjs'),dir,'--skip-summary').status,1);
  fb.overall_score=89;
  fb.verdict='needs_repair';
  save('05_review/judge_feedback.json',fb);
  assert.equal(run(join(judge,'check-feedback.mjs'),dir).status,0);
  assert.equal(run(join(judge,'judge-gate-check.mjs'),dir,'--skip-summary').status,1);
  fb.criteria_scores.extra={score:7};
  assert.match(scoreIssue(fb),/ten/);
});

test('paired review keeps a preflight independent and does not reuse prior-round completion',t=>{
  const {dir,event,save,ok}=fixture(t);
  save('04_diagnostics/diagnosis.json',{primary_finding:'本窗未定位原因。'});
  ok('agent_start','judge');
  ok('agent_start','report-reviewer');
  assert.match(event('agent_start','report-reviewer').stderr,/already started/);
  ok('agent_complete','judge');
  assert.match(event('repair_spawn','main-agent').stderr,/Await preflight/);
  assert.match(event('agent_start','reporter').stderr,/Await preflight/);
  ok('agent_complete','report-reviewer');
  assert.deepEqual(checkReviewCycle(dir),[]);
  const review=run(join(scripts,'deep-steps.mjs'),'review',dir);
  assert.equal(JSON.parse(review.stdout).ready,true);
  assert.equal(JSON.parse(review.stdout).primary_finding,'本窗未定位原因。');
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS\nmodified');
  assert.match(event('agent_start','reporter').stderr,/Stale preflight/);
  save('05_review/optimizer_preflight.md','PREFLIGHT_PASS');
  ok('repair_spawn','main-agent');
  assert.match(checkReviewCycle(dir).join(' '),/Await judge.*Await preflight/);
});

test('changed diagnosis requires new review records but allows identical scores and verdicts',t=>{
  const {dir,event,save,ok}=fixture(t);
  const manifest=JSON.parse(readFileSync(join(dir,'run_manifest.json')));
  manifest.steps.unshift({step:'data_processor',status:'completed'});
  save('run_manifest.json',manifest);
  for (const agent of ['judge','report-reviewer']) {
    ok('agent_start',agent);
    ok('agent_complete',agent);
  }
  ok('repair_spawn','main-agent');
  ok('agent_start','diagnostician');
  save('04_diagnostics/diagnosis.json',{primary_finding:'修正了时间范围'});
  ok('agent_complete','diagnostician');
  for (const agent of ['judge','report-reviewer']) {
    ok('agent_start',agent);
    assert.match(event('agent_complete',agent).stderr,/different diagnosis/);
    if (agent==='judge') save('05_review/judge_feedback.json',{...feedback(),summary:'已核对修订后的时间范围'});
    else save('05_review/optimizer_preflight.md','PREFLIGHT_PASS\n已核对修订后的时间范围');
    ok('agent_complete',agent);
  }
  assert.deepEqual(checkReviewCycle(dir),[]);
});

test('fast review still requires the same diagnosis on both sides of the review',t=>{
  const {dir,save,event,ok}=fixture(t,'fast');
  ok('agent_start','judge');
  save('04_diagnostics/evidence.json',{changed:true});
  assert.match(event('agent_complete','judge').stderr,/changed during/);
  save('04_diagnostics/evidence.json',{});
  ok('agent_complete','judge');
  assert.deepEqual(checkReviewCycle(dir),[]);
  save('04_diagnostics/confidence.json',{changed:true});
  assert.match(checkReviewCycle(dir).join(' '),/Stale judge/);
});

test('a legacy interrupted preflight cannot inflate the next review timing',()=>{
  const events=[['agent_start','report-reviewer'],['repair_spawn','main-agent'],
      ['agent_start','report-reviewer'],['agent_complete','report-reviewer']]
    .map(([event,agent],index)=>({event,agent,step:'audit',audit_mode:'pre_report',timestamp:new Date(index*1000).toISOString()}));
  const summary=elapsedTimes(events);
  assert.deepEqual(summary.incomplete_prior_reviews,['pre-report-audit']);
  assert.equal(summary.completed_agent_union_ms,1000);
});

test('one open start per role and step, with preflight distinct from final and old records left compatible',t=>{
  const {dir,save}=fixture(t);
  const log=events=>save('.pipeline_events.jsonl',events.map(e=>JSON.stringify(e)).join('\n')+'\n');
  const init={event:'run_initialized',review_policy:REVIEW_POLICY,run_mode:'full'};
  const start={event:'agent_start',agent:'report-reviewer',step:'audit',audit_mode:'pre_report'};
  log([init,start]);
  assert.match(checkReviewCycle(dir,start).join(' '),/already started/);
  assert.deepEqual(checkReviewCycle(dir,{...start,audit_mode:'final'}),[]);
  log([init,start,{...start,event:'agent_complete'}]);
  assert.deepEqual(checkReviewCycle(dir,{...start}),[]);
  save('00_input/run_config.json',{run_mode:'full'});
  log([{event:'run_initialized'},start]);
  assert.deepEqual(checkReviewCycle(dir,start),[]);
});

test('only a valid legacy initialization permits recovery past later corrupt log lines',t=>{
  const {dir,save,event}=fixture(t);
  const log='.pipeline_events.jsonl';
  const legacy='{"event":"run_initialized"}\n';
  const paired=readFileSync(join(dir,log),'utf8');
  const start={event:'agent_start',agent:'data-processor',step:'data_processor'};
  const corrupt='broken {\n';
  save(log,paired+corrupt);
  assert.match(event('agent_start','judge').stderr,/REVIEW_CYCLE_INVALID/);
  assert.equal(readFileSync(join(dir,log),'utf8'),paired+corrupt);
  for (const contents of [paired+corrupt,paired+'null\n',legacy+paired,corrupt+paired]) {
    save(log,contents);
    assert.match(checkReviewCycle(dir,start).join(' '),/Unreadable review event stream/);
    assert.match(checkReviewCycle(dir).join(' '),/Unreadable review event stream/);
  }
  for (const contents of ['',corrupt,JSON.stringify(start),legacy,legacy+corrupt]) {
    save(log,contents);
    assert.match(checkReviewCycle(dir,start).join(' '),/Missing paired review initialization/);
  }
  rmSync(join(dir,log));
  assert.match(checkReviewCycle(dir).join(' '),/Missing paired review initialization/);
  save('00_input/run_config.json',{run_mode:'full'});
  assert.deepEqual(checkReviewCycle(dir),[]);
  save(log,legacy+corrupt+JSON.stringify(start));
  assert.deepEqual(checkReviewCycle(dir,start),[]);
  for (const contents of [corrupt+legacy,paired+corrupt]) {
    save(log,contents);
    assert.match(checkReviewCycle(dir,start).join(' '),/Unreadable review event stream/);
  }
});

test('a failed VLM dispatch cannot count attempted figures as successful reads',()=>{
  const fallback={observation_mode:'metadata_backed_inference',vlm_dispatched:true,vlm_failure_reason:'timeout',
    analysis_provenance:{source_agent:'vlm-visual-analyzer',figure_inputs_attempted:['a.png'],figure_inputs_read_successfully:[]}};
  assert.equal(visualProvenanceIssue(fallback),null);
  assert.match(visualProvenanceIssue({...fallback,vlm_chart_count:1}),/image count/);
  const partial={...fallback,vlm_chart_count:1,chart_inventory:[{figure:'a.png',read_status:'READ_SUCCESS'}],
    analysis_provenance:{...fallback.analysis_provenance,figure_inputs_read_successfully:['a.png']}};
  assert.equal(visualProvenanceIssue(partial),null);
  assert.match(visualProvenanceIssue({...partial,chart_inventory:[]}),/inventory/);
});

test('diagnostician waits for successful CP-4 completion and its own dispatch on initial and repair rounds',t=>{
  const {dir,save,event,ok}=fixture(t);
  const ready=()=>run(join(scripts,'deep-steps.mjs'),'diagnose-ready',dir);
  const steps=['context_builder','data_processor','diagnostician','judge'].map((step,i)=>({step,status:i?'pending':'completed'}));
  save('run_manifest.json',{steps,execution_policy:{run_mode:'full'}});
  save('02_processed/data_analysis_conclusion.json',{data_supported_conclusions:['demo']});
  save('03_figures/plot_manifest.json',{plots:[{}]});
  ok('agent_start','data-processor');
  const stream=()=>readFileSync(join(dir,'.pipeline_events.jsonl'),'utf8');
  const initial=stream();
  assert.match(event('agent_start','data-processor').stderr,/already started/);
  assert.match(event('agent_start','diagnostician').stderr,/PIPELINE_ORDER_VIOLATION/);
  assert.match(ready().stderr,/BLOCKED/);
  assert.equal(stream(),initial);
  ok('agent_complete','data-processor');
  assert.match(ready().stderr,/BLOCKED/);
  ok('agent_start','diagnostician');
  assert.equal(JSON.parse(ready().stdout).ready,true);
  const meta={observation_mode:'metadata_backed_inference',vlm_dispatched:false,vlm_chart_count:0,
    analysis_provenance:{source_agent:'data-processor'}};
  for (const bad of [{vlm_chart_count:1},{chart_inventory:[{read_status:'READ_SUCCESS'}]},
    {vlm_dispatched:undefined},{vlm_dispatched:true}]) {
    save('03_figures/visual_analysis.json',{...meta,...bad});
    assert.match(ready().stderr,/BLOCKED/);
  }
  save('03_figures/visual_analysis.json',meta);
  assert.equal(JSON.parse(ready().stdout).ready,true);
  ok('agent_complete','diagnostician');
  for (const agent of ['judge','report-reviewer']) {
    ok('agent_start',agent);
    ok('agent_complete',agent);
  }
  ok('repair_spawn','main-agent');
  assert.match(ready().stderr,/BLOCKED/);
  ok('agent_start','diagnostician');
  assert.equal(JSON.parse(ready().stdout).ready,true);
  save('00_input/run_config.json',{run_mode:'full'});
  save('.pipeline_events.jsonl',JSON.stringify({event:'run_initialized'})+'\n'+
    JSON.stringify({event:'step_complete',agent:'main-agent',step:'data_processor'})+'\n');
  assert.equal(JSON.parse(ready().stdout).ready,true);
});

const python = join(root,'.claude/shared/scripts/.venv',process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
test('independent raw spot checks use actual elapsed hours, preserve constants and detect wrong fitted changes',
  {skip: !existsSync(python) && 'shared venv required'},t=>{
    const {dir,save}=fixture(t);
    const rows=[0,1,3].map(h=>({time:new Date(h*3600000).toISOString(),a:2*h,b:1}));
    const raw=JSON.stringify(rows);
    const sha=data=>createHash('sha256').update(data).digest('hex');
    const gate=JSON.stringify({data_source:'raw_fallback',integrity_checks:{row_count_check:{raw_rows:3}}});
    const path='02_processed/';
    save(path+'data.json',raw);
    save(path+'cleaning_integrity.json',gate);
    save(path+'stats_inputs.json',{'data.json':sha(raw),'cleaning_integrity.json':sha(gate),time_column:'time',data_source:'raw_fallback'});
    save(path+'validate_report.json',{statistics_input:{population:'raw',sample_size:3}});
    const fit = k=>({available:true,n:3,slope_per_hour:k,span_hours:3,fitted_change:k*3,endpoint_change:k*3});
    const diff={...fit(2),operation:'from - to',from:'a',to:'b'};
    const payload={time_column:'time',full:{available:true,sample_size:3,columns:{a:fit(2),b:fit(0)},differences:[diff]}};
    const spot=()=>{
      save(path+'elapsed_trends.json',payload);
      return spawnSync(python,[join(judge,'spot-check.py'),dir,'--pair','a','b'],{cwd:root,encoding:'utf8',
        env:{...process.env,OPENBLAS_NUM_THREADS:'1',PYTHONUTF8:'1'},windowsHide:true,timeout:15000});
    };
    const r=spot();
    assert.equal(r.status,0,r.stderr);
    const result=JSON.parse(r.stdout).full;
    assert.equal(result.fits,3);
    assert.equal(result.pairs[0].pearson,null);
    assert.deepEqual(result.pairs[0].source_rows_1based,[1,2,3]);
    diff.fitted_change=4;
    const bad=spot();
    assert.equal(bad.status,1,bad.stderr);
    assert.equal(JSON.parse(bad.stdout).full.mismatches[0][1],'fitted_change');
  });
