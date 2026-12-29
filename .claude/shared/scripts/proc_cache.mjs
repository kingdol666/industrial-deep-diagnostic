#!/usr/bin/env node
/**
 * proc_cache.mjs — 数据处理缓存（零 LLM、确定性、内容寻址）
 * ============================================================
 * 自动入口 stats/run.py 传入实际统计输入摘要、全部实参和运行时版本。
 * 仅复用统计脚本输出。清洗、判读、历史对照和证据审计每次都执行。
 * 旧手动接口独立存储，交接结论必须双方显式选择。
 * 存储：PROC_CACHE_DIR 可覆盖（默认 data/proc_cache）—— <key>.json —— { key, parts, created_at, source_run_id, line_key,
 *        files: { "<rel path under run dir>": "<content>" }, checksum }
 * 读写均检查白名单，命中不代替下游 schema 校验。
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
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync, rmSync, renameSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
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
const VALIDATE = '02_processed/validate_report.json';
const BATCH = '02_processed/batch_integrity.json';
const DUPLICATES = '02_processed/duplicate_batch_report.csv';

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
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + '.' + process.pid + '.tmp';
  try {
    writeFileSync(tmp, content, { flag: 'wx' });
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function statsFiles(options, validate) {
  const report = JSON.parse(validate);
  const keys = options.mode === 'full' ? ['correlation', 'anti_spurious', 'batch']
    : [options.mode === 'spurious' ? 'anti_spurious' : options.mode];
  if (keys.some(key => !report[key])) throw new Error('Incomplete statistics');
  const files = [VALIDATE];
  if (keys.includes('batch')) {
    files.push(BATCH);
    if (report.batch.duplicate_batches.length) files.push(DUPLICATES);
  }
  return files;
}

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
function currentKey() {
  const fingerprint = rel => existsSync(join(runDir, rel)) ? sha256File(join(runDir, rel)) : null;
  const statsDir = join(PROJECT_ROOT, '.claude/skills/industrial-data-processor/scripts/stats');
  const scripts = readdirSync(statsDir).filter(n => n.endsWith('.py')).sort().map(n => sha256File(join(statsDir, n)));
  const configPath = join(runDir, '00_input/run_config.json');
  const config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : {};
  const parts = {
    data_sha: resolveDataSha(runDir, args.sha),
    profile: args.profile || config.run_mode || 'default',
    line_key: process.env.IDD_LINE_ID || args['line-key'] || config.line_id || null,
    ontology_fp: args['ontology-fp'] || 'auto',
    ontology_sha: fingerprint('01_ontology/ontology.json'),
    scripts_sha: digest(scripts),
    stats: statsOptions,
    manual_context: statsOptions ? null : digest([config, ...[
      '00_input/user_context.json', '02_processed/analysis_parameter_selection.json',
      '02_processed/analysis_method_plan.json',
    ].map(fingerprint)]),
  };
  const key = 'pc_' + createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 24);
  return { key, parts };
}

const cmd = process.argv[2];
const args = parseArgs(process.argv.slice(3));
const runDir = resolve(args['run-dir'] || '');
if (!cmd || (cmd !== 'drop' && (!args['run-dir'] || !existsSync(runDir)))) fail('usage: proc_cache.mjs <key|get|put|drop> --run-dir <R> [--sha S] [--profile P] [--ontology-fp F] [--source-run-id ID] [--files f1,f2] [--with-conclusion] [--before-days N]');
const storeDir = process.env.PROC_CACHE_DIR ? resolve(process.env.PROC_CACHE_DIR) : join(PROJECT_ROOT, 'data');
let statsOptions;
try {
  statsOptions = args['stats-args'] ? JSON.parse(args['stats-args']) : null;
  if (cmd === 'key') {
    const { key, parts } = currentKey();
    const hit = existsSync(cacheFile(storeDir, key));
    console.log(JSON.stringify({ key, parts, cached: hit }));
    process.exit(0);
  }
  if (cmd === 'get') {
    rmSync(join(runDir, HIT_MARKER), { force: true });
    const { key, parts } = currentKey();
    const file = cacheFile(storeDir, key);
    if (!existsSync(file)) { console.log(JSON.stringify({ hit: false, key, parts })); process.exit(2); }
    let bundle;
    try {
      bundle = JSON.parse(readFileSync(file, 'utf8'));
      const names = Object.keys(bundle.files);
      const allowed = statsOptions ? statsFiles(statsOptions, bundle.files[VALIDATE]) : [...WHITELIST, CONCLUSION];
      if (bundle.schema !== 'proc-cache/2.0' || bundle.key !== key ||
          digest(bundle.parts) !== digest(parts) || digest(bundle.files) !== bundle.checksum ||
          names.some(n => !allowed.includes(n) || typeof bundle.files[n] !== 'string') ||
          (statsOptions && names.length !== allowed.length)) throw new Error('Invalid cache');
    } catch {
      console.log(JSON.stringify({ hit: false, key, reason: 'invalid bundle' }));
      process.exit(2);
    }
    const restored = [];
    for (const [rel, content] of Object.entries(bundle.files || {})) {
      if (rel === CONCLUSION && !args['with-conclusion']) continue;
      atomicWrite(join(runDir, rel), content);
      restored.push(rel);
    }
    if (!restored.length) { console.log(JSON.stringify({ hit: false, key })); process.exit(2); }
    const marker = {
      schema: 'proc-cache-hit/1.0', key, parts, source_run_id: bundle.source_run_id || null,
      created_at: bundle.created_at, restored_at: new Date().toISOString(), restored,
      conclusion_reused: Boolean(args['with-conclusion'] && bundle.files[CONCLUSION]),
    };
    atomicWrite(join(runDir, HIT_MARKER), JSON.stringify(marker, null, 2));
    console.log(JSON.stringify({ hit: true, key, restored: restored.length, conclusion_reused: marker.conclusion_reused, source_run_id: marker.source_run_id }));
    process.exit(0);
  }
  if (cmd === 'put') {
    const { key, parts } = currentKey();
    const requested = (args.files || '').split(',').map((s) => s.trim()).filter(Boolean);
    const wanted = statsOptions ? statsFiles(statsOptions, readFileSync(join(runDir, VALIDATE), 'utf8'))
      : requested.length ? requested.filter(f => WHITELIST.includes(f)) : WHITELIST;
    const files = {};
    for (const rel of wanted) {
      const abs = join(runDir, rel);
      if (!statsOptions && !existsSync(abs)) continue;
      files[rel] = readFileSync(abs, 'utf8');
    }
    if (!Object.keys(files).length) { console.log(JSON.stringify({ stored: false, reason: 'no whitelisted artifacts found' })); process.exit(0); }
    if (!statsOptions && args['with-conclusion'] && existsSync(join(runDir, CONCLUSION))) {
      files[CONCLUSION] = readFileSync(join(runDir, CONCLUSION), 'utf8');
    }
    const bundle = { schema: 'proc-cache/2.0', key, parts, created_at: new Date().toISOString(), source_run_id: args['source-run-id'] || null, line_key: parts.line_key, files, checksum: digest(files) };
    const payload = JSON.stringify(bundle);
    atomicWrite(cacheFile(storeDir, key), payload);
    console.log(JSON.stringify({ stored: true, key, files: Object.keys(files).length, bytes: Buffer.byteLength(payload) }));
    process.exit(0);
  }
  if (cmd === 'drop') {
    const dir = join(storeDir, 'proc_cache');
    if (!existsSync(dir)) { console.log(JSON.stringify({ dropped: 0 })); process.exit(0); }
    const before = Date.now() - Number(args['before-days'] || 30) * 86400e3;
    let dropped = 0;
    for (const f of readdirSync(dir)) {
      if (!/^pc_[0-9a-f]{24}\.json$/.test(f)) continue;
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
