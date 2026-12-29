import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import express from 'express';

test('OMP cards expose only the reviewed summary after report repair, scoped to the viewer', async t => {
  const work = mkdtempSync(join(tmpdir(), 'idd-omp-summary-'));
  process.env.DATABASE_PATH = join(work, 'test.db');
  process.env.AUTH_ENABLED = '1';
  process.env.AUTH_JWT_SECRET = 'omp-summary-isolated-test-only';
  process.env.IDD_DEMO_HARNESS = '1';
  const { getOmpSummary, RUNS_DIR } = await import('../src/services/omp.service.mjs');
  const { db } = await import('../src/db/database.mjs');
  mkdirSync(RUNS_DIR, { recursive: true });
  const run = mkdtempSync(join(RUNS_DIR, '.tmp-omp-summary-'));
  const name = basename(run);
  t.after(() => {
    db.close();
    rmSync(work, { recursive: true, force: true });
    rmSync(run, { recursive: true, force: true });
  });
  const { registerUser } = await import('../src/services/auth.service.mjs');
  const [admin, alice, bob] = ['admin', 'alice', 'bob'].map(username =>
    registerUser({ username, password: 'TestOnly1234' }));
  const owner = alice.user;
  db.prepare('INSERT INTO diagnostic_runs (run_id, name, scene_name, data_path, owner_user_id) VALUES (?,?,?,?,?)')
    .run(name, name, 'test', 'data/test.csv', owner.id);
  function write(file, value) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    mkdirSync(dirname(join(run, file)), { recursive: true });
    writeFileSync(join(run, file), text);
    return createHash('sha256').update(text).digest('hex');
  }
  write('04_diagnostics/diagnosis.json', { diagnosis_type: 'COMPETING_SET', primary_finding: 'old finding' });
  write('02_processed/data_analysis_conclusion.json', { summary: 'old conclusion' });
  write('enhancement/enhanced_knowledge.json', { mechanism_chains: [{}, {}] });
  const before = getOmpSummary(name, owner);
  assert.equal(before.primary_finding, 'old finding');
  assert.equal(before.conclusion_summary, 'old conclusion');
  assert.equal(before.enhanced_mechanism_chains, 2);

  write('run_manifest.json', { pipeline: { report_repair_count: 1 } });
  const pending = getOmpSummary(name, owner);
  assert.match(pending.primary_finding, /报告已返修/);
  assert.equal(pending.conclusion_summary, pending.primary_finding);
  assert.doesNotMatch(JSON.stringify(pending), /old finding|old conclusion/);

  const events = [{ event: 'report_repair', agent: 'main-agent', step: 'reporter', repair_round: 1 }];
  function complete(agent, step, files) {
    const versions = Object.fromEntries(Object.entries(files).map(([path, data]) => [path, write(path, data)]));
    events.push({ event: 'agent_start', agent, step }, { event: 'agent_complete', agent, step, versions });
  }
  const reviewed = '复审后仍有两种可能的原因。';
  complete('reporter', 'reporter', { 'report.md': reviewed, 'run_summary.json': {} });
  complete('report-reviewer', 'audit', { 'optimizer.md': '审计总览\n统计复算\n物理机理核验\n诊断证据\n终审：ENDORSED' });
  complete('html-visualizer', 'present', {
    'diagnostic-report.html': reviewed, 'render_manifest.json': { conclusion: { plain_language: reviewed } },
    'html_selfcheck.json': {},
  });
  complete('html-reviewer', 'present', { '05_review/html_review.json': { verdict: 'pass' } });
  write('pipeline_finalize_report.json', { overall: 'PASS' });
  events.push({ event: 'run_completed', agent: 'main-agent', step: 'present', status: 'PASS',
    finalize_report: 'pipeline_finalize_report.json' });
  write('.pipeline_events.jsonl', events.map(e => JSON.stringify(e)).join('\n'));
  assert.deepEqual(getOmpSummary(name, owner), { ...before, primary_finding: reviewed, conclusion_summary: reviewed });
  assert.equal(getOmpSummary(name, bob.user), null);
  await t.test('the workbench HTTP routes preserve ownership, including demo and both HTML modes', async t => {
    const { authGuard } = await import('../src/middleware/auth.middleware.mjs');
    const { default: harness } = await import('../src/routes/harness.routes.mjs');
    const app = express();
    app.use('/api', authGuard);
    app.use('/api/harness', harness);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    write('enhancement/enhanced-analysis.html', '<p>enhanced</p>');
    const get = (session, path) => fetch(`http://127.0.0.1:${server.address().port}/api/harness/${path}`, {
      headers: { Authorization: `Bearer ${session.session_token}` },
    });
    const summary = `omp/runs/${name}/summary`;
    for (const viewer of [alice, admin]) {
      const res = await get(viewer, summary);
      assert.equal(res.status, 200);
      const { data } = await res.json();
      assert.equal(data.primary_finding, reviewed);
      assert.equal(data.conclusion_summary, reviewed);
    }
    assert.equal((await get(bob, summary)).status, 404);
    for (const engine of ['omp', 'demo']) {
      const runs = `${engine}/runs`;
      assert.deepEqual((await (await get(alice, runs)).json()).data.map(r => r.name), [name]);
      assert.deepEqual((await (await get(bob, runs)).json()).data, []);
      const paths = ['', '/artifact/report'];
      if (engine === 'omp') paths.push('/enhancement/knowledge', '/html', '/html?mode=enhanced');
      for (const suffix of paths) {
        const path = `${runs}/${name}${suffix}`;
        const own = await get(alice, path);
        assert.equal(own.status, 200, path);
        assert.ok(suffix.startsWith('/html') ? await own.text() : (await own.json()).data, path);
        assert.equal((await get(bob, path)).status, 404, path);
      }
    }
    for (const missing of ['artifact/confidence', 'enhancement/coverage']) {
      const res = await get(alice, `omp/runs/${name}/${missing}`);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).data, null);
    }
  });
  write('render_manifest.json', { conclusion: { plain_language: 'unreviewed edit' } });
  assert.deepEqual(getOmpSummary(name, owner), pending);

  await t.test('specialist cards, details and both HTML endpoints use the primary report and actual terminal status', async t => {
    const { authGuard } = await import('../src/middleware/auth.middleware.mjs');
    const { default: harness } = await import('../src/routes/harness.routes.mjs');
    const { default: omp } = await import('../src/routes/omp.routes.mjs');
    const app = express();
    app.use('/api', authGuard);
    app.use('/api/harness', harness);
    app.use('/api/omp', omp);
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const get = (path, viewer = alice) => fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, {
      headers: { Authorization: `Bearer ${viewer.session_token}` },
    });
    const root = 'harness/omp/runs';
    const html = '<img src="./chart.png"><img src="../figures/a.png">';
    const update = db.prepare('UPDATE diagnostic_runs SET analysis_intent = ?, status = ? WHERE run_id = ?');
    const detail = async () => (await (await get(`${root}/${name}`)).json()).data;
    write('run_manifest.json', { status: 'completed' });
    write('advisory/improvement_advisory.html', 'secondary chapter');
    for (const [intent, path] of [
      ['stability-report', 'line_report/line_stability_report.html'],
      ['quick-screen', 'sentinel/quick_screen_report.html'],
      ['auto', 'line_report/line_stability_report.html'],
    ]) {
      if (intent === 'auto') write('auto_route_decision.json', { selected_intent: 'stability-report' });
      write(path, html);
      update.run(intent, 'completed', name);
      const [card] = (await (await get(root)).json()).data;
      assert.equal(card.baseline_status, 'completed');
      assert.equal(card.verdict, null);
      assert.equal(card.has_html, true);
      assert.equal(card.html_path, path);
      const runDetail = await detail();
      assert.equal(runDetail.baseline.htmlPath, path);
      assert.equal(runDetail.artifacts.find(a => a.key === 'html').path, path);
      for (const prefix of [root, 'omp/runs']) {
        const url = `${prefix}/${name}/html`;
        const res = await get(url);
        assert.match(res.headers.get('content-security-policy'), /sandbox allow-scripts/);
        const base = `/api/files/workspace/asset/${name}/`;
        assert.equal(await res.text(), `<img src="${base}${dirname(path)}/chart.png"><img src="${base}figures/a.png">`);
        assert.equal(await (await get(url + '?raw=1')).text(), html);
        assert.equal((await get(url, bob)).status, 404);
      }
    }
    update.run('quick-screen', 'failed', name);
    assert.equal((await detail()).baseline.status, 'failed');
    update.run('quick-screen', 'running', name);
    assert.equal((await detail()).baseline.status, 'in_progress');
    update.run('deep-diagnosis', 'completed', name);
    write('optimizer.md', 'CONDITIONAL');
    assert.equal((await detail()).baseline.status, 'report_ready');
    assert.equal((await detail()).baseline.htmlPath, 'diagnostic-report.html');
  });
});
