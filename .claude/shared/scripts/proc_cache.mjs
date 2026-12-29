#!/usr/bin/env node
/**
 * proc_cache.mjs — 数据处理缓存（零 LLM、确定性、内容寻址）
 * ============================================================
 * 同一份原始数据（sha256 相同）+ 同一预处理 profile + 同一本体列角色指纹
 * → 02_processed 的脚本产物（统计/清洗/校验/时间窗分析…）与数据交接结论逐字节相同，
 *   重复分析无需重跑。这是"同窗重复分析不白算"的确定性层，与案例回溯（结论层）互补。
 *
 * 缓存键：sha256(raw_data) + profile + ontology_fp（任一不同即 miss）。
 * 存储：PROC_CACHE_DIR 可覆盖（默认 data/proc_cache）—— <key>.json —— { key, parts, created_at, source_run_id, line_key,
 *        files: { "<rel path under run dir>": "<content>" }, conclusion_reused: bool }
 * 内容全部来自已通过 schema 校验的产物；put 侧只接受白名单内的脚本产物路径。
 *
 * CLI：
 *   node proc_cache.mjs key   --run-dir <R> [--sha S] [--profile P] [--ontology-fp F]
 *   node proc_cache.mjs get   --run-dir <R> --sha S --profile P --ontology-fp F [--with-conclusion]
 *   node proc_cache.mjs put   --run-dir <R> --sha S --profile P --ontology-fp F --source-run-id ID
 *                             [--files f1,f2,…]     （缺省 = 白名单内实际存在的全部脚本产物）
 *   node proc_cache.mjs drop  --before-days N
 *
 * 退出码：get 命中 0（stdout 一行 JSON：restored/summary），未命中 2；put 成功 0；用法错误 3。
 * 永不抛错到宿主：任何异常返回非 0 退出码 + stderr 一行原因。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, rmSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const WHITELIST = [
  // 00_input：预处理器产物（data-processor 直接消费）
  '00_input/preprocessed_data.csv', '00_input/preprocessed_data.json', '00_input/preprocessing_report.json',
  '00_input/inspect_output.json', '00_input/batch_windows.json',
  // 02_processed：data-processor 脚本产物（模型手写的 data_analysis_conclusion / analysis_plan 不在默认白名单）
  '02_processed/scenario_classification.json', '02_processed/data_quality_report.json',
  '02_processed/cleaning_integrity.json', '02_processed/anomaly_report.json',
  '02_processed/channel_scan.json', '02_processed/production_regime_filter.json',
  '02_processed/time_alignment.json', '02_processed/batch_integrity.json',
  '02_processed/batch_window_analysis.json', '02_processed/time_lag_analysis.json',
  '02_processed/validate_report.json', '02_processed/validate_report_flat.json',
  '02_processed/duplicate_batch_report.csv', '02_processed/feature_summary.json',
  '02_processed/physics_check.json', '02_processed/causal_evidence_map.json',
  '02_processed/evidence_pack.json', '02_processed/torque_window_table.json',
  '02_processed/stage_digest.json', '02_processed/analysis_method_plan.json',
  '02_processed/analysis_parameter_selection.json',
  // 大体积派生数据文件（同数据 → 逐字节相同的确定性变换）
  '02_processed/cleaned_data.csv', '02_processed/cleaned_data.json',
  '02_processed/cleaned_data_steady_only.csv', '02_processed/data.json',
];
const CONCLUSION = '02_processed/data_analysis_conclusion.json';
const HIT_MARKER = '02_processed/proc_cache_hit.json';

const fail = (msg, code = 3) => { console.error(msg); process.exit(code); };
const parseArgs = (argv) => {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      if (key === 'with-conclusion') args[key] = true;
      else { args[key] = argv[i + 1]; i += 1; }
    }
  }
  return args;
};
const sha256File = (path) => {
  const buf = readFileSync(path);
  return createHash('sha256').update(buf).digest('hex');
};
const PROJECT_ROOT = fileURLToPath(new URL('../../..', import.meta.url));

function resolveDataSha(runDir, explicit) {
  if (explicit) return String(explicit);
  // 优先：线绑定 API 落盘清单里的原始数据 sha256；否则对流式主输入做 sha
  const inputDir = join(runDir, '00_input');
  if (existsSync(inputDir)) {
    for (const name of readdirSync(inputDir)) {
      if (!name.endsWith('.manifest.json')) continue;
      try {
        const m = JSON.parse(readFileSync(join(inputDir, name), 'utf8'));
        if (m.sha256) return String(m.sha256);
      } catch { /* skip broken manifest */ }
    }
  }
  const rcPath = join(inputDir, 'report_context.json');
  if (existsSync(rcPath)) {
    const ctx = JSON.parse(readFileSync(rcPath, 'utf8')).source || {};
    if (ctx.sha256) return String(ctx.sha256);
  }
  // 兜底：对 00_input 下最大的 CSV 流式取 sha
  const csvs = readdirSync(inputDir).filter((f) => f.endsWith('.csv')).map((f) => ({ f, s: statSync(join(inputDir, f)).size })).sort((a, b) => b.s - a.s);
  if (!csvs.length) fail('proc-cache: no data sha source found (no manifest, no CSV)');
  return sha256File(join(inputDir, csvs[0].f));
}

function cacheFile(storeDir, key) { return join(storeDir, 'proc_cache', `${key}.json`); }
function currentKey(storeDir, { 'run-dir': runDir, sha, profile, 'ontology-fp': ontologyFp }) {
  const dataSha = resolveDataSha(runDir, sha);
  const parts = { data_sha: dataSha, profile: String(profile || 'default'), ontology_fp: String(ontologyFp || 'none') };
  const key = 'pc_' + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
  return { key, parts };
}

const cmd = process.argv[2];
const args = parseArgs(process.argv.slice(3));
const runDir = resolve(args['run-dir'] || '');
if (!cmd || !args['run-dir'] || !existsSync(runDir)) fail('usage: proc_cache.mjs <key|get|put|drop> --run-dir <R> [--sha S] [--profile P] [--ontology-fp F] [--source-run-id ID] [--files f1,f2] [--with-conclusion] [--before-days N]');
const storeDir = process.env.PROC_CACHE_DIR ? resolve(process.env.PROC_CACHE_DIR) : join(PROJECT_ROOT, 'data');
try {
  if (cmd === 'key') {
    const { key, parts } = currentKey(storeDir, args);
    const hit = existsSync(cacheFile(storeDir, key));
    console.log(JSON.stringify({ key, parts, cached: hit }));
    process.exit(0);
  }
  if (cmd === 'get') {
    const { key, parts } = currentKey(storeDir, args);
    const file = cacheFile(storeDir, key);
    if (!existsSync(file)) { console.log(JSON.stringify({ hit: false, key, parts })); process.exit(2); }
    const bundle = JSON.parse(readFileSync(file, 'utf8'));
    const restored = [];
    for (const [rel, content] of Object.entries(bundle.files || {})) {
      const abs = join(runDir, rel);
      mkdirSync(dirname(abs), { recursive: true });
      writeFileSync(abs, content);
      restored.push(rel);
    }
    const marker = {
      schema: 'proc-cache-hit/1.0', key, parts, source_run_id: bundle.source_run_id || null,
      created_at: bundle.created_at, restored_at: new Date().toISOString(), restored,
      conclusion_reused: Boolean(args['with-conclusion'] && bundle.files[CONCLUSION]),
    };
    writeFileSync(join(runDir, HIT_MARKER), JSON.stringify(marker, null, 2));
    console.log(JSON.stringify({ hit: true, key, restored: restored.length, conclusion_reused: marker.conclusion_reused, source_run_id: marker.source_run_id }));
    process.exit(0);
  }
  if (cmd === 'put') {
    const { key, parts } = currentKey(storeDir, args);
    const requested = (args.files || '').split(',').map((s) => s.trim()).filter(Boolean);
    const wanted = requested.length ? requested.filter((f) => WHITELIST.includes(f) || f === CONCLUSION) : WHITELIST;
    const files = {};
    for (const rel of wanted) {
      const abs = join(runDir, rel);
      if (!existsSync(abs)) continue;
      files[rel] = readFileSync(abs, 'utf8');
    }
    if (!Object.keys(files).length) { console.log(JSON.stringify({ stored: false, reason: 'no whitelisted artifacts found' })); process.exit(0); }
    if (args['with-conclusion'] && !files[CONCLUSION] && existsSync(join(runDir, CONCLUSION))) {
      files[CONCLUSION] = readFileSync(join(runDir, CONCLUSION), 'utf8');
    }
    const bundle = { schema: 'proc-cache/1.0', key, parts, created_at: new Date().toISOString(), source_run_id: args['source-run-id'] || null, line_key: args['line-key'] || null, files };
    mkdirSync(dirname(cacheFile(storeDir, key)), { recursive: true });
    writeFileSync(cacheFile(storeDir, key), JSON.stringify(bundle));
    console.log(JSON.stringify({ stored: true, key, files: Object.keys(files).length, bytes: JSON.stringify(bundle).length }));
    process.exit(0);
  }
  if (cmd === 'drop') {
    const dir = join(storeDir, 'proc_cache');
    if (!existsSync(dir)) { console.log(JSON.stringify({ dropped: 0 })); process.exit(0); }
    const before = Date.now() - Number(args['before-days'] || 30) * 86400e3;
    let dropped = 0;
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).mtimeMs < before) { rmSync(p); dropped += 1; }
    }
    console.log(JSON.stringify({ dropped }));
    process.exit(0);
  }
  fail(`unknown command: ${cmd}`);
} catch (err) {
  fail(`proc-cache error: ${err && err.stack ? err.stack : err}`, 1);
}
