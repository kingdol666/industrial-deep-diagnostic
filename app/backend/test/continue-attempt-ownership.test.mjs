import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import express from 'express';

const temp = mkdtempSync(join(tmpdir(), 'idd-attempt-'));
process.env.DATABASE_PATH = join(temp, 'attempt.db');
process.env.ENGINE_CLOSE_RUN_DELAY = '0.001';
const svc = await import('../src/services/diagnosis.service.mjs');
const engine = await import('../src/engine/diagnosis-engine.mjs');
const { db } = await import('../src/db/database.mjs');
const { default: router } = await import('../src/routes/diagnosis.routes.mjs');

async function until(condition) {
  const deadline = Date.now() + 5000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail('attempt did not reach expected state');
    await wait(5);
  }
}

test('an in-flight memory proposal cannot outlive the attempt loading its tools', async () => {
  const { createKnowledgeHandlers } = await import('../src/services/knowledge-runtime.service.mjs');
  let active = true;
  const tools = createKnowledgeHandlers({ run_id: 'old' }, { id: -1 }, () => active);
  const pending = tools.propose({});
  active = false;
  await assert.rejects(pending, { code: 'KNOWLEDGE_ITEM_NOT_FOUND' });
});

test('HTTP Continue owns the slot, child, prompts and stream after late results or errors', async t => {
  const app = express().use(express.json()).use('/api/diagnosis',router);
  const server = app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const attempts = [];
  // Deliberately delay the old process exiting until the next one is registered.
  t.mock.method(svc.resolveEngine('mock'),'startDiagnosis',({hil})=>{
    const i = attempts.length;
    const gate = Promise.withResolvers();
    const query = (async function* () {
      await gate.promise;
      if (i===1) throw Error('obsolete crash');
      yield {type:'assistant',message:{content:[{type:'text',text:'attempt '+i}]}};
      yield {type:'result',subtype:'error_during_execution',stop_reason:'attempt '+i};
    })();
    attempts.push({query,hil,finish:gate.resolve});
    return {query};
  });
  const {runId} = svc.createDiagnosisRun({harness:'mock',dataPath:'data/smoke.csv',
    sceneName:'attempt_ownership',userQuestion:'attempt isolation',analysisIntent:'stability-report'});
  const status = ()=>db.prepare('SELECT status FROM diagnostic_runs WHERE run_id=?').get(runId).status;
  const executing = ()=>svc.getConcurrencySnapshot().executing.includes(runId);
  t.after(async ()=>{
    attempts.forEach(a=>a.finish());
    server.close();
    await until(()=>!executing());
    db.close();
    rmSync(temp,{recursive:true,force:true});
  });
  svc.triggerDiagnosis(runId);
  await until(()=>attempts.length===1);
  for (let i=0;i<2;i++) {
    const pending = i===1 ? attempts[i].hil.request({kind:'question',payload:{questions:[{question:'old'}]}}) : null;
    if (pending) assert.equal(status(),'awaiting_input');
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/diagnosis/continue/'+runId,{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({followUpMessage:'retry '+i}),
    });
    const body=await response.json();
    assert.equal(body.success,true,JSON.stringify(body));
    await until(()=>attempts.length===i+2);
    if (pending) assert.equal((await pending).status,'cancelled');
    assert.equal(svc.getRunRealtimeSnapshot(runId,{eventsLimit:2000}).currentQuestion,null);
    attempts[i].finish();
    await wait(60);
    assert.equal(status(),'running');
    assert.equal(executing(),true);
    assert.equal(engine.getChild(runId),attempts[i+1].query);
    assert.equal((await attempts[i].hil.request({kind:'question'})).status,'cancelled');
    assert.equal(svc.getRunPendingHil(runId),null);
  }
  attempts[2].finish();
  await until(()=>!executing());
  const events=svc.getRunEventStream(runId);
  assert.deepEqual(events.filter(e=>e.type==='message').map(e=>e.data.content),['attempt 2']);
  assert.equal(events.filter(e=>e.type==='complete').length,1);
  assert.equal(status(),'failed'); // Only the current attempt's real failure is visible.
  t.mock.method(svc.resolveEngine('mock'),'startSessionChat',({hil})=>({
    query:(async function* () {
      void hil.request({kind:'question',payload:{questions:[{question:'unfinished chat'}]}});
      throw Error('interrupted chat');
    })(),
  }));
  db.prepare('UPDATE diagnostic_runs SET session_id=? WHERE run_id=?').run('mock:run:'+runId,runId);
  await svc.sendChatMessage(runId,'follow up');
  await until(()=>!engine.getChild(runId));
  assert.equal(svc.getRunPendingHil(runId),null);
  assert.equal(svc.getRunRealtimeSnapshot(runId,{eventsLimit:2000}).currentQuestion,null);
  assert.ok(svc.getRunEventStream(runId).some(e=>e.type==='hil_result' && e.data.status==='cancelled'));
});
