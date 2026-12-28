#!/usr/bin/env node
/**
 * Backfill the case library from historical runs (REAL artifacts only).
 *
 * Every completed run of a database is compressed into a case card
 * (analysis-case/1.0) and appended to its production line's cases.jsonl, so
 * later analyses can recall it (industrial-case-recall). Deterministic, no LLM,
 * safe to re-run (a case is keyed by run id; an unchanged run is not rewritten).
 * Mock-harness runs are skipped — their results are fixtures, not evidence.
 *
 * Usage:
 *   node scripts/backfill-cases.mjs                         # data/diagnostic.db, all completed runs
 *   node scripts/backfill-cases.mjs --db <path/to/diagnostic.db>
 *   node scripts/backfill-cases.mjs --dry-run               # report only
 *   node scripts/backfill-cases.mjs --runs 218cb6b8,4331e802
 *   node scripts/backfill-cases.mjs --line <line_id>        # one production line
 *   node scripts/backfill-cases.mjs --repair-drift-direction  # also fix pre-2026-12-28 drift directions in line memory
 *   node scripts/backfill-cases.mjs --store-dir data/line_memory
 */
import { existsSync, readdirSync, statSync } from 'fs';
import { join, resolve, isAbsolute } from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';

import { defaultStoreDir, readRegistry, readConsensus, repairDriftDirection } from '../.claude/shared/scripts/line_memory.mjs';
import { readCases, recordCase } from '../.claude/shared/scripts/case_library.mjs';

const __dirname = fileURLToPath(new URL('.', import.meta.url));
const PROJECT_ROOT = resolve(__dirname, '..');
const RUNS_DIR = join(PROJECT_ROOT, 'workspace', 'diagnostic-runs');

const args = process.argv.slice(2);
const arg = (name, def = null) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : def;
};
const has = (name) => args.includes('--' + name);
const dryRun = has('dry-run');
const storeDirArg = arg('store-dir', null);
const storeDir = storeDirArg ? (isAbsolute(storeDirArg) ? storeDirArg : resolve(storeDirArg)) : defaultStoreDir();
const dbArg = arg('db', null);
const dbPath = dbArg ? (isAbsolute(dbArg) ? dbArg : resolve(dbArg)) : join(PROJECT_ROOT, 'data', 'diagnostic.db');
const runFilter = (arg('runs') || '').split(',').map((s) => s.trim()).filter(Boolean);
const lineFilter = arg('line', null);
const repairDrift = has('repair-drift-direction');

if (!existsSync(dbPath)) {
  console.error(`database not found: ${dbPath}`);
  process.exit(2);
}

const require = createRequire(join(PROJECT_ROOT, 'app', 'backend', 'package.json'));
const Database = require('better-sqlite3');
const db = new Database(dbPath, { readonly: true });
const columns = new Set(db.prepare('PRAGMA table_info(diagnostic_runs)').all().map((c) => c.name));
const selectSql = `SELECT run_id, analysis_intent, scene_name, status, completed_at, workspace_path, harness, score, judge_verdict${columns.has('data_path') ? ', data_path' : ', NULL AS data_path'}${columns.has('line_id') ? ', line_id' : ', NULL AS line_id'} FROM diagnostic_runs WHERE status = 'completed'`;
const rows = db.prepare(selectSql).all();
db.close();

const byId = new Map();
for (const row of rows) {
  // Older runs use the timestamp prefix as run_id; newer ones use 8-char ids
  // with the dir recorded in workspace_path. Index both.
  byId.set(row.run_id, row);
}

const dirs = existsSync(RUNS_DIR) ? readdirSync(RUNS_DIR).filter((n) => statSync(join(RUNS_DIR, n)).isDirectory()) : [];
const targets = [];
for (const dirName of dirs) {
  const prefix = dirName.split('_')[0];
  if (runFilter.length && !runFilter.some((f) => dirName.endsWith('_' + f) || dirName.startsWith(f) || prefix === f)) continue;
  const row = byId.get(prefix) || byId.get(dirName.slice(dirName.lastIndexOf('_') + 1))
    || rows.find((r) => r.workspace_path && r.workspace_path.replace(/\\/g, '/').endsWith('/' + dirName));
  if (!row) continue;
  if (row.harness === 'mock') continue; // test fixtures, not production evidence
  if (lineFilter && row.line_id !== lineFilter) continue;
  targets.push({ dirName, runDir: join(RUNS_DIR, dirName), row });
}

const utcIso = (value) => (value && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(value)) ? `${String(value).replace(' ', 'T')}Z` : value || null);

console.log(`backfill-cases: ${targets.length} completed real run dir(s) matched; db=${dbPath}; store=${storeDir}${dryRun ? ' [dry-run]' : ''}`);
let recorded = 0;
let replaced = 0;
let unchanged = 0;
let skipped = 0;
const touchedLines = new Set();
for (const tgt of targets) {
  const r = tgt.row;
  if (dryRun) {
    console.log('  would record', r.run_id, r.analysis_intent, r.harness || '-', tgt.dirName);
    continue;
  }
  try {
    const result = recordCase({
      storeDir,
      runDir: tgt.runDir,
      runId: r.run_id,
      intent: r.analysis_intent,
      sceneKey: r.scene_name,
      sceneName: r.scene_name,
      lineId: r.line_id ?? null,
      observedAt: utcIso(r.completed_at),
      dataPath: r.data_path ?? null,
      extra: { harness: r.harness, requested_intent: r.analysis_intent, score: r.score ?? null, grade: r.judge_verdict ?? null, source: 'backfill' },
    });
    if (!result.recorded) { skipped += 1; console.log(`  ${r.run_id} skipped (${result.reason})`); continue; }
    if (result.replaced) replaced += 1; else if (result.unchanged) unchanged += 1; else recorded += 1;
    if (result.lineKey) touchedLines.add(result.lineKey);
    console.log(`  ${r.run_id} → line=${result.lineKey} problems=${result.n_problems} intent=${result.case.intent} window=${(result.case.requested_window || result.case.window || {}).start || '-'}${result.replaced ? ' [replaced]' : result.unchanged ? ' [unchanged]' : ''}`);
  } catch (err) {
    console.log(`  ${r.run_id} FAILED: ${err.message}`);
  }
}

if (repairDrift && !dryRun) {
  for (const key of touchedLines) {
    try {
      const fixed = repairDriftDirection({ storeDir, lineKey: key });
      console.log(`  drift-direction repair ${key}: fixed=${fixed.fixed} stats=${JSON.stringify(fixed.consensus && fixed.consensus.stats)}`);
    } catch (err) {
      console.log(`  drift-direction repair ${key} FAILED: ${err.message}`);
    }
  }
}

console.log(`\ncase library: recorded ${recorded}, replaced ${replaced}, unchanged ${unchanged}, skipped ${skipped}`);
const reg = readRegistry(storeDir);
for (const [key, entry] of Object.entries(reg.lines)) {
  const cases = readCases(storeDir, key);
  if (!cases.length) continue;
  const incidents = new Set(cases.filter((c) => c.window && c.window.start).map((c) => String(c.window.start).slice(0, 13))).size;
  const c = readConsensus(storeDir, key);
  console.log(`  ${key} | ${entry.name} | cases=${cases.length} windows~${incidents} | consensus=${c ? JSON.stringify(c.stats) : 'none'}`);
}
