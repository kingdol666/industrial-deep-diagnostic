#!/usr/bin/env node
// Auto-router decision gate — schema validation + selected skill existence.
//   node quality_gate.mjs <RUN_DIR>/auto_route_decision.json
// Exit 0 PASS, 1 FAIL.
import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const schema = join(here, '../schemas/auto_route_decision.schema.json');
const target = process.argv[2];
if (!target) {
  console.error('usage: node quality_gate.mjs <auto_route_decision.json>');
  process.exit(1);
}
if (!existsSync(target)) {
  console.error(`FAIL  decision missing: ${target}`);
  process.exit(1);
}
let doc;
try { doc = JSON.parse(readFileSync(target, 'utf8')); } catch (err) {
  console.error(`FAIL  decision is not JSON: ${err.message}`);
  process.exit(1);
}

const validator = join(repo, '.claude/shared/scripts/validate.mjs');
const res = spawnSync(process.execPath, [validator, schema, target], { encoding: 'utf8' });
const schemaOk = res.status === 0;
console.log(`${schemaOk ? 'PASS' : 'FAIL'}  S1 schema`);
if (!schemaOk) console.log(String(res.stdout || res.stderr || '').slice(0, 1200));

let skillOk = false;
if (doc?.selected_skill_path) {
  const skillAbs = join(repo, doc.selected_skill_path);
  skillOk = existsSync(skillAbs);
  console.log(`${skillOk ? 'PASS' : 'FAIL'}  S2 selected skill exists (${doc.selected_skill_path})`);
} else {
  console.log('FAIL  S2 selected_skill_path missing');
}
const notAuto = doc?.selected_intent && doc.selected_intent !== 'auto';
console.log(`${notAuto ? 'PASS' : 'FAIL'}  S3 selected_intent is a specialist intent`);
const reasonsOk = Array.isArray(doc?.reasons) && doc.reasons.length > 0 && doc.reasons.every((r) => typeof r === 'string' && r.trim());
console.log(`${reasonsOk ? 'PASS' : 'FAIL'}  S4 routing reasons present`);
const pass = schemaOk && skillOk && notAuto && reasonsOk;
console.log(`[auto-router-gate] ${pass ? 'PASS' : 'FAIL'}`);
process.exit(pass ? 0 : 1);
