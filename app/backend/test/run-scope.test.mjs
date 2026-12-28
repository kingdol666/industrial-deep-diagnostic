// Run scope → engine child environment.
//
// The run row's line_id is the authoritative line identity, and the in-run
// prior-case recall needs it while the run is still going. The agent creates
// the run directory itself and may rewrite what lands in it (a live OMP run
// replaced a landed report_context.json line_id with its own scene name, which
// emptied the recall), so the backend hands the fact to every engine child
// through the environment and the agent's tools inherit it.
// These tests pin the behaviour with a real child process and the wiring so a
// refactor cannot quietly drop it again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withRunScope, runChildEnv, LINE_ID_ENV, DATA_PATH_ENV } from '../src/engine/run-scope.mjs';
import { spawnResolvedCli } from '../src/engine/cli-common.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, '..', rel), 'utf8');
const LINE = 'eaae2d73-f5dd-4443-b711-491f49cf028b';

/** What a child spawned exactly the way an engine is spawned sees in its environment. */
function childSees(env = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawnResolvedCli(process.execPath,
      ['-e', `process.stdout.write(process.env.${LINE_ID_ENV}||String())`], { env, context: 'test' });
    let out = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.once('error', reject);
    proc.once('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`child exit ${code}: ${out}`))));
  });
}

test('outside a run nothing is added to the engine environment', async () => {
  assert.deepEqual(runChildEnv(), {});
  assert.equal(await childSees(), '');
  assert.equal(await childSees({ [LINE_ID_ENV]: 'leftover' }), 'leftover', 'an engine-specific value is not touched outside a run');
});

test('inside a run every engine child inherits the run row line id', async () => {
  const run = { run_id: 'd2627058', line_id: LINE };
  const seen = await withRunScope(run, async () => {
    assert.deepEqual(runChildEnv(), { [LINE_ID_ENV]: LINE });
    await new Promise((r) => setTimeout(r, 5)); // async work started inside keeps the scope
    return childSees();
  });
  assert.equal(seen, LINE);
  // the run fact is merged last: an engine-specific env never shadows it
  assert.equal(await withRunScope(run, () => childSees({ [LINE_ID_ENV]: 'engine-specific' })), LINE);
  // and the scope never leaks past the run
  assert.deepEqual(runChildEnv(), {});
});

test('the run row data path travels the same way (the in-run recall finds the landed line-API manifest through it)', async () => {
  const run = { run_id: 'e63bf559', line_id: LINE, data_path: 'data/ingest-lekai_fw3_mdo_process-u1/c_6d036fd971d541b687b5' };
  assert.deepEqual(withRunScope(run, () => runChildEnv()), {
    [LINE_ID_ENV]: LINE, [DATA_PATH_ENV]: 'data/ingest-lekai_fw3_mdo_process-u1/c_6d036fd971d541b687b5',
  });
  const seen = await withRunScope(run, () => new Promise((resolve, reject) => {
    const proc = spawnResolvedCli(process.execPath,
      ['-e', `process.stdout.write(process.env.${DATA_PATH_ENV}+String.fromCharCode(124)+process.env.${LINE_ID_ENV})`], { context: 'test' });
    let out = '';
    proc.stdout.on('data', (d) => { out += d; });
    proc.once('error', reject);
    proc.once('close', (code) => (code === 0 ? resolve(out) : reject(new Error(`child exit ${code}: ${out}`))));
  }));
  assert.equal(seen, `${run.data_path}|${LINE}`);
  // a run bound to a data set but to no line still hands over the data path alone
  assert.deepEqual(withRunScope({ run_id: 'r3', data_path: 'data/uploads/a.csv' }, () => runChildEnv()), { [DATA_PATH_ENV]: 'data/uploads/a.csv' });
});

test('a run without a bound line is a plain passthrough', () => {
  assert.equal(withRunScope({ run_id: 'r1' }, () => 'value'), 'value');
  assert.deepEqual(withRunScope(null, () => runChildEnv()), {});
  assert.throws(() => withRunScope({ line_id: 'x' }, () => { throw new Error('boom'); }), /boom/);
});

test('wiring: both engine starts run inside the scope and every spawn path merges the run env', () => {
  const service = read('src/services/diagnosis.service.mjs');
  assert.match(service, /import \{ withRunScope \} from '\.\.\/engine\/run-scope\.mjs';/);
  assert.match(service, /withRunScope\(run, \(\) => engine\.startDiagnosis\(\{/, 'a new run hands its line to the engine child');
  assert.match(service, /withRunScope\(run, \(\) => engine\.startSessionChat\(\{/, 'a resumed run hands its line to the engine child again');
  const common = read('src/engine/cli-common.mjs');
  assert.match(common, /const mergedEnv = \{ \.\.\.process\.env, \.\.\.env, \.\.\.runChildEnv\(\) \};/, 'the run env is merged last in the shared spawn path');
  const claude = read('src/engine/claude-client.mjs');
  // the SDK env option replaces the WHOLE child environment, so it is set only inside a run
  assert.equal((claude.match(/if \(Object\.keys\(childEnv\)\.length\) options\.env = \{ \.\.\.process\.env, \.\.\.childEnv \};/g) || []).length, 2,
    'startDiagnosis and startSessionChat both forward the run env to the SDK');
  const memory = read('src/services/line-memory.service.mjs');
  assert.match(memory, /case-recall line mismatch/, 'the completion hook reports an in-run recall filed under another line');
  const resolver = read('../../.claude/shared/scripts/line_memory.mjs');
  assert.match(resolver, /source = 'env:IDD_LINE_ID';/, 'the shared resolver reads the run env before any agent-written file');
});
