// Knowledge writeback coverage: deterministic local observation projection used
// to cover only quick-screen + stability-report. online-diagnosis (same
// sentinel contract) and doe-analysis (script-authored effect_table) are now
// covered too; deep-diagnosis stays HITL-only (LLM-authored conclusions).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const work = mkdtempSync(join(tmpdir(), 'idd-wb-'));
process.env.DATABASE_PATH = join(work, 'wb.db');

const { db } = await import('../src/db/database.mjs');
const { createLine } = await import('../src/services/production-line.service.mjs');
const { recordRunLocalObservations } = await import('../src/services/knowledge-writeback.service.mjs');

const ROOT = join(import.meta.dirname, '..', '..', '..');
// WORKSPACE_DIR is <root>/workspace/diagnostic-runs (config.data.workspace_dir)
const WS = join(ROOT, 'workspace', 'diagnostic-runs');
const USER = { id: 700123, role: 'user', username: 'wb_operator' };
db.prepare('INSERT OR IGNORE INTO users (id,username,password_hash,role) VALUES (?,?,?,?)')
  .run(USER.id, USER.username, 'x', USER.role);
const LINE = createLine(USER, { name: 'wb coverage line' }).line_id;

const dirs = [];
function makeRun(tag, intent, write) {
  const ws = join(WS, `.tmp-wb-${process.pid}-${tag}`);
  mkdirSync(ws, { recursive: true });
  dirs.push(ws);
  write(ws);
  const runId = `wb-${process.pid}-${tag}`;
  db.prepare(`INSERT INTO diagnostic_runs
    (run_id,name,scene_name,data_path,workspace_path,status,owner_user_id,user_id,harness,line_id,
     knowledge_policy_json,dataset_refs_json,analysis_intent,completion_revision)
    VALUES (@id,@id,@id,'data/x.csv',@ws,'completed',@owner,@ownerText,'omp',@line,'{"mode":"on_demand","own_line":true}','[]',@intent,1)`)
    .run({ id: runId, ws: ws.replace(/\\/g, '/'), owner: USER.id, ownerText: String(USER.id), line: LINE, intent });
  return runId;
}
const obsCount = (runId) => db.prepare('SELECT COUNT(*) n FROM knowledge_observations WHERE run_id=?').get(runId).n;

process.on('exit', () => {
  try { for (const d of dirs) rmSync(d, { recursive: true, force: true }); } catch { /* windows lock */ }
  try { rmSync(work, { recursive: true, force: true }); } catch { /* windows lock */ }
});

const alert = (ws) => {
  mkdirSync(join(ws, 'sentinel'), { recursive: true });
  writeFileSync(join(ws, 'sentinel', 'alert.json'), JSON.stringify({
    contract_version: 'sentinel-alert/1.0', status: 'alert',
    alerts: [{ alert_id: 'A1', check_type: 'spc', rule_name: 'NELSON_R1', parameter: 'temp_C', severity: 'high' }],
  }));
};
const effectTable = (ws) => {
  mkdirSync(join(ws, '02_analysis'), { recursive: true });
  writeFileSync(join(ws, '02_analysis', 'effect_table.json'), JSON.stringify({
    effects: [{ factor: 'A', effect: 1.23, p_value: 0.01, significant: true }],
  }));
};

describe('deterministic observation writeback coverage', () => {
  test('online-diagnosis writes observations from its sentinel alert', () => {
    const runId = makeRun('online', 'online-diagnosis', alert);
    const n = recordRunLocalObservations(runId);
    assert.ok(n > 0, 'online-diagnosis findings projected');
    assert.ok(obsCount(runId) > 0);
  });

  test('doe-analysis writes L3 factor_effect observations from effect_table.json', () => {
    const runId = makeRun('doe', 'doe-analysis', effectTable);
    const n = recordRunLocalObservations(runId);
    assert.ok(n > 0, 'doe findings projected');
    const row = db.prepare('SELECT subject FROM knowledge_observations WHERE run_id=?').get(runId);
    assert.equal(String(row.subject).toLowerCase(), 'a');
  });

  test('deep-diagnosis stays out of automatic writeback (LLM-authored → HITL only)', () => {
    const runId = makeRun('deep', 'deep-diagnosis', alert);
    const n = recordRunLocalObservations(runId);
    assert.equal(n, 0);
    assert.equal(obsCount(runId), 0);
  });
});
