#!/usr/bin/env node
// Read only. Index the current run or extract several exact JSON Pointer
// values per tool call. No inferred fields, ranking, sampling or new evidence.
import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, relative, isAbsolute, sep } from 'node:path';

const [dir,...queries] = process.argv.slice(2);
if (!dir) {
  console.error('Usage: node evidence-read.mjs RUN_DIR [validate_report/summary anomaly_report/summary ...]');
  process.exit(2);
}
const root = realpathSync(dir);
const files = new Map(), cache = new Map();
const inside = path => {
  const rel = relative(root, realpathSync(path));
  return rel && !isAbsolute(rel) && rel.split(sep)[0] !== '..';
};
for (const folder of ['00_input','01_ontology','02_processed','03_figures','04_diagnostics','05_review']) {
  const path = join(root,folder);
  let entries;
  try {
    if (!inside(path)) continue;
    entries = readdirSync(path, {withFileTypes:true});
  } catch (err) {
    if (err.code === 'ENOENT') continue;
    throw err;
  }
  for (const e of entries) {
    if (!e.isFile() || !/^[\w.-]+\.json$/.test(e.name) || /^(?:cleaned_data.*|data)\.json$/.test(e.name)) continue;
    const file = folder + '/' + e.name;
    if (!inside(join(root,file))) continue;
    const name = e.name.slice(0,-5);
    files.set(name, files.has(name) ? null : file);
  }
}
function load(name) {
  if (!cache.has(name)) {
    const file = files.get(name);
    if (!file) throw Error(file === null ? 'ambiguous name' : 'missing evidence file');
    cache.set(name, JSON.parse(readFileSync(join(root,file),'utf8')));
  }
  return cache.get(name);
}
const result = Object.create(null);
if (!queries.length) {
  for (const [name,file] of files) {
    if (!file) {result[name] = {error:'ambiguous name'}; continue;}
    const bytes = statSync(join(root,file)).size;
    const item = result[name] = {file,bytes};
    if (bytes > 4*1024*1024) continue;
    try {
      const v = load(name);
      if (Array.isArray(v)) item.items = v.length;
      else if (v && typeof v === 'object') {
        const keys = Object.keys(v);
        if (keys.length <= 32) item.keys = keys;
        else item.key_count = keys.length;
      }
    } catch { item.error = 'unreadable JSON'; }
  }
} else {
  for (const query of queries) {
    const [name,...tokens] = query.split('/');
    try {
      let value = load(name);
      for (const token of tokens) {
        const key = token.replace(/~1/g,'/').replace(/~0/g,'~');
        if (value == null || typeof value !== 'object' || !Object.hasOwn(value,key)) throw Error('missing JSON pointer');
        value = value[key];
      }
      result[query] = {file:files.get(name), value};
    } catch (err) {
      process.exitCode = 1;
      result[query] = {error:err.message};
    }
  }
}
console.log(JSON.stringify(result));
