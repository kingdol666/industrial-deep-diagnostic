import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkOptimizer, checkOptimizerFile } from '../../../.claude/shared/scripts/check-optimizer.mjs';

const root = join(import.meta.dirname, '../../..');
const checker = join(root, '.claude/shared/scripts/check-optimizer.mjs');
const finalizer = join(root, '.claude/skills/industrial-analysis-auto/scripts/pipeline-finalize.mjs');
const audit = '## 审计总览\n数据与诊断证据一致\n## 统计复算\n## 物理机理核验\n终审：ENDORSED';
const noPhysics = audit.replace('## 物理机理核验\n', '');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'idd-check-optimizer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function cli(dir, script = checker) {
  const result = spawnSync(process.execPath, [script, dir], { encoding: 'utf8', windowsHide: true });
  assert.ifError(result.error);
  assert.ok(result.stdout, result.stderr);
  return { code: result.status, body: JSON.parse(result.stdout) };
}

test('CP-8 preserves the four content checks and requires three distinct grounding terms', () => {
  assert.equal(checkOptimizer(audit).ok, true);
  const sections = ['Audit Overview', 'Statistical Verification', 'Physics Verification', 'Verdict'];
  const english = parts => [...parts, 'Evidence Diagnosis Ontology', 'ENDORSED'].join('\n');
  assert.equal(checkOptimizer(english(sections)).ok, true);
  for (const name of sections) {
    const result = checkOptimizer(english(sections.filter(s => s !== name)));
    assert.equal(result.endorsed, true);
    assert.equal(result.ok, false);
    assert.deepEqual(result.missingSections, [name.toLowerCase()]);
  }
  const weak = checkOptimizer(audit.replace('数据与诊断证据一致', '数据 数据 数据'));
  assert.equal(weak.hasGrounding, false);
  assert.deepEqual(weak.reasons, ['insufficient evidence grounding terms']);
  assert.equal(checkOptimizer(audit.replace('数据与诊断证据一致', '数据 诊断')).ok, true);
});

test('CP-8 checks the root audit only, without creating or changing run artifacts', t => {
  const dir = fixture(t);
  mkdirSync(join(dir, '05_review'));
  writeFileSync(join(dir, '05_review/optimizer_preflight.md'), audit);
  writeFileSync(join(dir, 'optimizer_previous.md'), audit);
  const missing = cli(dir);
  assert.equal(missing.code, 1);
  assert.equal(missing.body.ok, false);
  assert.match(missing.body.reasons[0], /optimizer\.md/);
  writeFileSync(join(dir, 'optimizer.md'), audit);
  const before = readdirSync(dir, { recursive: true });
  assert.deepEqual(cli(dir), { code: 0, body: checkOptimizerFile(dir) });
  assert.equal(readFileSync(join(dir, 'optimizer.md'), 'utf8'), audit);
  assert.deepEqual(readdirSync(dir, { recursive: true }), before);
});

test('the CLI rejects false endorsements even when all four content patterns match', t => {
  const dir = fixture(t);
  for (const verdict of ['终审：未获 ENDORSED', '> 终审：ENDORSED', '终审：ENDORSED\nVerdict: REJECTED']) {
    writeFileSync(join(dir, 'optimizer.md'), audit.replace('终审：ENDORSED', verdict));
    const { code, body } = cli(dir);
    assert.equal(code, 1);
    assert.deepEqual(body.missingSections, []);
    assert.equal(body.endorsed, false);
    assert.deepEqual(body.reasons, ['ENDORSED missing']);
  }
});

test('the early CLI and finalizer 5d report the same missing physics verification', t => {
  const dir = fixture(t);
  writeFileSync(join(dir, 'optimizer.md'), noPhysics);
  const { code, body } = cli(dir);
  assert.equal(code, 1);
  assert.equal(body.endorsed, true);
  assert.deepEqual(body.reasons, ['missing sections: physics verification']);
  const final = cli(dir, finalizer);
  assert.equal(final.code, 1);
  const check = final.body.steps_summary.event_archive.checks.find(c => c.label === 'Optimizer Content');
  assert.equal(check.critical, true);
  assert.equal(check.status, 'INVALID: ' + body.reasons[0]);
});
