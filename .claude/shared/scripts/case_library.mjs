/**
 * 案例库（analysis-case/1.0）与案例回溯（case-recall/1.0）——零 LLM、确定性。
 *
 * 每个完成的分析 run 被压成一张案例卡（数据窗 / 评分结论 / Top 问题签名 / 一句话摘要），
 * 追加到本产线记忆目录下的 cases.jsonl（`data/line_memory/<line_key>/cases.jsonl`）。
 * 之后的 run 用自己的结果做回溯，回答三个问题：
 *   1. 哪些历史案例与本次相近（问题签名的加权 Jaccard：按严重度与稀有度加权）
 *   2. 本次每个问题以前在哪些时间窗出现过（时间线；重叠窗口合并为同一次事件）
 *   3. 算不算"反复出现"（孤例 isolated，再现 recurring，反复出现 chronic，无法判定 unavailable）
 *
 * 问题身份沿用产线记忆的 finding（subject + claim_type）：案例库不另起一套产物解析，
 * line_memory.mjs 的 EXTRACTORS 认得的意图这里都认得；"同一次事件"也用它的窗口重叠规则。
 * 历史案例是 L5 先验——只作对照，不替代本次数据，再现本身不是根因证明。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, basename, resolve } from 'node:path';
import { watchEvidenceIssue } from './watch_evidence.mjs';
import {
  defaultStoreDir, ensureStore, registerLine, sha256, sha256File, lineDir, PROJECT_ROOT,
  extractFindingsForRun, clusterIncidents, sameDataWindow, diagnosisConfidence, repairedSummary,
} from './line_memory.mjs';

export const CASE_CONTRACT = 'analysis-case/1.0';
export const RECALL_CONTRACT = 'case-recall/1.0';
export const CASES_FILE = 'cases.jsonl';

const MAX_PROBLEMS = 20;
const MAX_ALSO = 120;
const MAX_DETAIL = 120;
const SEVERITY_RANK = { info: 0, warn: 1, high: 2, critical: 3 };
const SEVERITY_WEIGHT = { critical: 1, high: 1, warn: 0.6, info: 0.3 };
const PRESENCE_WEIGHT = 0.4;
// 看的是一段时间窗的意图：案例之间可按"窗口是否重叠"判定同一次事件，覆盖率也有分母
export const TIME_SERIES_INTENTS = new Set(['stability-report', 'quick-screen', 'online-diagnosis', 'deep-diagnosis']);
// 越大越糟的量（趋势判定用）；score 越小越糟
const HIGHER_IS_WORSE = new Set(['per_day_relative', 'n_alerts', 'violation_episodes', 'effect', 'estimate', 'coef', 'delta', 'magnitude', 'expected_gain']);

const ARTIFACT_INTENT = [
  ['line_report/stability_report.json', 'stability-report'],
  ['sentinel/alert.json', 'quick-screen'],
  ['04_diagnostics/diagnosis.json', 'deep-diagnosis'],
  ['conclusions/doe_conclusion.json', 'doe-analysis'],
  ['doe_conclusion.json', 'doe-analysis'],
  ['effect_table.json', 'doe-analysis'],
  ['advisory/advisory_actions.json', 'improvement-advisory'],
  ['06_experience/tuning_experience.jsonl', 'experience-mining'],
  ['conclusions/recommendation.json', 'experience-mining'],
  ['01_state/optimizer_state.json', 'optimizer-campaign'],
  ['campaign_result.json', 'optimizer-campaign'],
  ['campaign_state.json', 'optimizer-campaign'],
];

// ── Utilities ────────────────────────────────────────────────────────────

function readJson(absPath) {
  try { return JSON.parse(readFileSync(absPath, 'utf-8')); } catch { return null; }
}

function readJsonl(absPath) {
  try {
    return readFileSync(absPath, 'utf-8').split('\n').map((l) => l.trim()).filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

function atomicWrite(absPath, content) {
  mkdirSync(dirname(absPath), { recursive: true });
  const tmp = absPath + '.tmp-' + process.pid;
  writeFileSync(tmp, content);
  try { renameSync(tmp, absPath); } catch { writeFileSync(absPath, content); }
}

function num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function clip(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function uniq(list) {
  return [...new Set(list.filter((v) => v !== null && v !== undefined && v !== ''))];
}

function maxSeverity(list) {
  let best = null;
  for (const p of list) {
    if (!p || !p.severity) continue;
    if (!best || (SEVERITY_RANK[p.severity] ?? -1) > (SEVERITY_RANK[best] ?? -1)) best = p.severity;
  }
  return best;
}

function familyOf(subject) {
  const head = String(subject || '').split('@')[0];
  const fam = head.replace(/\d+$/, '');
  return fam && fam.length >= 2 && fam !== head ? fam : null;
}

// ── Detection (best effort, artifact-first) ──────────────────────────────

/** 意图：显式参数 → run_manifest.json → auto_route_decision.json → 产物探测。 */
export function detectIntent(runDir, explicit = null) {
  let intent = explicit || null;
  if (!intent) {
    const manifest = readJson(join(runDir, 'run_manifest.json'));
    intent = manifest && typeof manifest.analysis_intent === 'string' ? manifest.analysis_intent : null;
  }
  if (intent === 'auto' || !intent) {
    const decision = readJson(join(runDir, 'auto_route_decision.json'));
    if (decision && typeof decision.selected_intent === 'string') intent = decision.selected_intent;
  }
  if (!intent || intent === 'auto') {
    for (const [rel, candidate] of ARTIFACT_INTENT) {
      if (existsSync(join(runDir, rel))) { intent = candidate; break; }
    }
  }
  return intent || 'auto';
}

export function detectRunId(runDir, explicit = null) {
  if (explicit) return String(explicit);
  const manifest = readJson(join(runDir, 'run_manifest.json'));
  if (manifest && manifest.run_id) return normalizeRunId(String(manifest.run_id));
  return normalizeRunId(basename(runDir));
}

/** 平台 run 目录名 / 清单里的 run_id 形如 "<时间戳>_<场景>_<8位id>"：案例卡统一用数据库的 8 位 id。 */
export function normalizeRunId(value) {
  const m = /^\d{12,}_.+[_-]([a-z0-9]{8})$/i.exec(String(value || ''));
  return m ? m[1].toLowerCase() : String(value || '');
}

/** 分析发生的时间：run 清单的完成/更新时间（稳定，重入库指纹不变）→ 当前时间。 */
export function detectObservedAt(runDir, explicit = null) {
  if (explicit) return String(explicit);
  const manifest = readJson(join(runDir, 'run_manifest.json'));
  return manifest?.completed_at || manifest?.updated_at || manifest?.created || new Date().toISOString();
}

/** 数据窗：分析所用的时间轴（用于"同一次事件"判定）。 */
export function detectWindow(runDir, findings = []) {
  for (const f of findings) {
    if (f.data_window && f.data_window.start) {
      return { start: String(f.data_window.start), end: String(f.data_window.end || f.data_window.start), source: 'findings.data_window' };
    }
  }
  const stability = readJson(join(runDir, 'line_report', 'stability_report.json'));
  if (stability && stability.period && stability.period.start) {
    return { start: String(stability.period.start), end: String(stability.period.end || stability.period.start), source: 'line_report/stability_report.json#period' };
  }
  const alert = readJson(join(runDir, 'sentinel', 'alert.json'));
  if (alert && alert.source && alert.source.window_start) {
    return { start: String(alert.source.window_start), end: String(alert.source.window_end || alert.source.window_start), source: 'sentinel/alert.json#source' };
  }
  for (const rel of ['00_input/report_context.json', '00_input/context/report_context.json']) {
    const ctx = readJson(join(runDir, rel));
    if (!ctx) continue;
    if (ctx.window && ctx.window.from) return { start: String(ctx.window.from), end: String(ctx.window.to || ctx.window.from), source: `${rel}#window` };
    if (ctx.start) return { start: String(ctx.start), end: String(ctx.end || ctx.start), source: `${rel}#start` };
    if (ctx.period && ctx.period.start) return { start: String(ctx.period.start), end: String(ctx.period.end || ctx.period.start), source: `${rel}#period` };
  }
  // Backend-landed report_context beside the data file (fast-mode deep diagnosis never copies it
  // into 00_input, and its input_manifest may omit data_profile.window).
  for (const p of landedReportContexts(runDir)) {
    const ctx = readJson(p);
    if (ctx && ctx.window && ctx.window.from) {
      return { start: String(ctx.window.from), end: String(ctx.window.to || ctx.window.from), source: 'landed report_context#window' };
    }
  }
  // deep-diagnosis run lands its data window in 00_input/input_manifest.json
  // (data_profile.window.from_utc/to_utc, written by the inspect step from the
  // loader); without it a deep case card carries window=null and can never be
  // recognised as the same incident as the stability / quick-screen cards.
  const inputManifest = readJson(join(runDir, '00_input', 'input_manifest.json'));
  const mw = inputManifest && inputManifest.data_profile && inputManifest.data_profile.window;
  if (mw && (mw.from_utc || mw.to_utc)) {
    const start = String(mw.from_utc || mw.to_utc);
    const end = String(mw.to_utc || mw.from_utc);
    return { start, end, source: '00_input/input_manifest.json#data_profile.window' };
  }
  const profile = readJson(join(runDir, '01_profile', 'data_profile.json'));
  if (profile && profile.time_range && profile.time_range.start) {
    return { start: String(profile.time_range.start), end: String(profile.time_range.end || profile.time_range.start), source: '01_profile/data_profile.json#time_range' };
  }
  return null;
}

/** 线绑定 API 落盘清单里的请求窗口：请求体 / 查询参数中的 start_time / end_time（人发起分析时填的墙钟）。 */
function requestedFromManifest(path) {
  const request = readJson(path)?.request;
  if (!request) return null;
  let body = request.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = null; } }
  let query = {};
  try { query = Object.fromEntries(new URL(String(request.url || '')).searchParams); } catch { query = {}; }
  const src = (body && typeof body === 'object') ? body : query;
  const start = src?.start_time ?? src?.begin_time ?? query.start_time ?? null;
  const end = src?.end_time ?? query.end_time ?? null;
  return start && end ? { start: String(start), end: String(end) } : null;
}

/** 数据文件（或数据文件夹）旁边的落盘清单；路径按 run_config.json 的写法解析（仓库相对或绝对）。 */
function manifestsNextToData(pointer) {
  if (!pointer || typeof pointer !== 'string' || !pointer.trim()) return [];
  const value = pointer.trim().replaceAll('\\', '/');
  const abs = /^[A-Za-z]:\//.test(value) || value.startsWith('/') ? resolve(value) : resolve(PROJECT_ROOT, value);
  const dir = existsSync(abs) && statSync(abs).isDirectory() ? abs : dirname(abs);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((name) => name.endsWith('.manifest.json')).sort().map((name) => join(dir, name));
}

// The stability preprocessor can strip the UTC suffix from a window CSV.
// The line API records validated first/last observations at the manifest
// root. Its request fields are operator wall clocks and cannot prove UTC.
function stabilityAxis(runDir, window, dataPath, lineKey) {
  if (!window || dataTime(window.start).zoned || dataTime(window.end).zoned) return window;
  const selected = readJson(join(runDir, '00_input', 'preprocessing_report.json'))?.selected_table;
  if (typeof selected?.file !== 'string' || !/\.csv$/i.test(selected.file) || !selected.time_column) return window;
  const name = basename(selected.file.replaceAll('\\', '/')).replace(/\.csv$/i, '.manifest.json');
  const landed = manifestsNextToData(dataPath || process.env.IDD_DATA_PATH).find((p) => basename(p) === name);
  const manifest = readJson(landed || join(runDir, '00_input', 'context', name));
  if (manifest?.profile !== 'window' || manifest.line_id !== lineKey || manifest.timestamp_column !== selected.time_column
    || !Number.isInteger(selected.n_rows) || manifest.rows !== selected.n_rows || !/^[a-f0-9]{64}$/i.test(manifest.sha256)) return window;
  if (!['start', 'end'].every((k) => /Z$/.test(manifest[k]) && Date.parse(manifest[k]) === dataTime(window[k]).ms)) return window;
  // A stale sidecar may describe a different export with the same endpoints.
  // Keep the original unzoned axis if the landed bytes cannot be verified.
  const csv = join(landed ? dirname(landed) : join(runDir, '00_input', 'context'),
    basename(selected.file.replaceAll('\\', '/')));
  try {
    const info = statSync(csv);
    if (!info.isFile() || info.size > 32 * 1024 * 1024 ||
        sha256File(csv) !== 'sha256:' + manifest.sha256.toLowerCase()) return window;
  } catch { return window; }
  return { start: manifest.start, end: manifest.end, source: 'line-api manifest#validated observations' };
}

/**
 * 数据文件夹里后端落盘的 report_context（含 line_id 与 UTC 数据窗）。deep-diagnosis 的快速模式
 * 不写 01_profile，input_manifest 也不一定带 data_profile.window；数据旁边这份是后端取的数，
 * 窗口与产线身份都以它为准（和 00_input/report_context.json 同一契约，但 Agent 无法改写）。
 */
function landedReportContexts(runDir) {
  const ptrs = [process.env.IDD_DATA_PATH];
  const rc = readJson(join(runDir, '00_input', 'run_config.json'));
  if (rc && rc.data_path) ptrs.push(rc.data_path);
  const im = readJson(join(runDir, '00_input', 'input_manifest.json'));
  const f0 = im && Array.isArray(im.files) && im.files[0] && im.files[0].path;
  if (f0) ptrs.push(f0);
  const out = [];
  for (const ptr of ptrs) {
    const p = String(ptr || '').trim().replaceAll('\\', '/');
    if (!p) continue;
    const abs = /^[A-Za-z]:\//.test(p) || p.startsWith('/') ? resolve(p) : resolve(PROJECT_ROOT, p);
    const dir = existsSync(abs) && statSync(abs).isDirectory() ? abs : dirname(abs);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir).sort()) {
      if (name.endsWith('.report_context.json')) out.push(join(dir, name));
    }
  }
  return out;
}

/**
 * 请求窗口：人发起分析时说的墙钟时间（如"2026-05-12 00:00–06:00"），与数据时间轴可能差一个时区。
 * 只认后端落盘的取数清单（request 里的 start_time / end_time）：
 *   1. Agent 拷进 00_input/context 或 00_input/data 的清单；
 *   2. 数据文件夹里的清单——经 run 行的 data_path 找到：完成钩子 / 回填直接传入，run 进行中由后端
 *      经环境变量 IDD_DATA_PATH 交给工具进程（同 IDD_LINE_ID）；最后才看 00_input/run_config.json 的
 *      data_path（Agent 写的，可能留空）。Agent 自己写的 report_context.window 是数据时间轴（ISO 瞬时），
 *      不是请求窗口；拿它当请求窗口会让同一时段在报告里显示成两个日子。
 */
export function detectRequestedWindow(runDir, { dataPath = null } = {}) {
  const manifests = [];
  for (const rel of ['00_input/context', '00_input/data']) {
    const dir = join(runDir, rel);
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) if (name.endsWith('.manifest.json')) manifests.push(join(dir, name));
  }
  for (const path of manifests) {
    const w = requestedFromManifest(path);
    if (w) return { ...w, source: 'line-api manifest request' };
  }
  const envPath = runDir ? String(process.env.IDD_DATA_PATH || '').trim() : '';
  const pointer = dataPath || envPath || readJson(join(runDir, '00_input', 'run_config.json'))?.data_path || null;
  for (const path of manifestsNextToData(pointer)) {
    const w = requestedFromManifest(path);
    if (w) return { ...w, source: 'line-api manifest request (data folder)' };
  }
  return null;
}

/** 评分 / 结论：读各意图的结论产物；读不到就返回 null。 */
export function detectVerdict(runDir, intent = null) {
  if (intent === 'deep-diagnosis') return deepVerdict(runDir);
  const stability = readJson(join(runDir, 'line_report', 'stability_report.json'));
  if (stability && stability.conclusion) {
    const c = stability.conclusion;
    return {
      source: 'line_report/stability_report.json#conclusion',
      score: num(c.score), grade: c.grade || null, label: c.label || c.grade_key || null,
      summary: clip(c.statement, 300),
      counts: { findings: c.n_findings ?? null, parameters: c.n_parameters_assessed ?? null, ...(c.findings_by_severity || {}) },
    };
  }
  const alert = readJson(join(runDir, 'sentinel', 'alert.json'));
  if (alert) {
    const alerts = Array.isArray(alert.alerts) ? alert.alerts : [];
    const bySeverity = {};
    for (const a of alerts) bySeverity[a.severity] = (bySeverity[a.severity] || 0) + 1;
    const parts = Object.entries(bySeverity).map(([k, v]) => `${k} ${v}`).join(' / ');
    return {
      source: 'sentinel/alert.json', score: null, grade: alert.status || null, label: null,
      summary: `快筛状态 ${alert.status || '-'}，${alerts.length} 条告警${parts ? `（${parts}）` : ''}`,
      counts: { alerts: alerts.length, ...bySeverity },
    };
  }
  const deep = deepVerdict(runDir);
  if (deep) return deep;
  const doe = readJson(join(runDir, 'conclusions', 'doe_conclusion.json')) || readJson(join(runDir, 'doe_conclusion.json'));
  if (doe) {
    const findings = Array.isArray(doe.key_findings) ? doe.key_findings : [];
    return {
      source: 'doe_conclusion.json', score: null, grade: null, label: null,
      summary: clip(findings.map((f) => (typeof f === 'string' ? f : f?.finding || f?.statement || f?.title || '')).filter(Boolean).join('；') || doe.summary || doe.conclusion || '', 300),
      counts: { key_findings: findings.length },
    };
  }
  const advisory = readJson(join(runDir, 'advisory', 'advisory_actions.json'));
  if (advisory) {
    const actions = Array.isArray(advisory.actions) ? advisory.actions : [];
    const grades = {};
    for (const a of actions) grades[a.grade] = (grades[a.grade] || 0) + 1;
    const parts = Object.entries(grades).map(([k, v]) => `${k} 级 ${v}`).join(' / ');
    return {
      source: 'advisory/advisory_actions.json', score: null, grade: advisory.report_status || null, label: null,
      summary: `改善建议 ${advisory.report_status || '-'}：${actions.length} 项动作${parts ? `（${parts}）` : ''}`,
      counts: { actions: actions.length, ...grades },
    };
  }
  const recommendation = readJson(join(runDir, 'conclusions', 'recommendation.json'));
  if (recommendation) {
    return {
      source: 'conclusions/recommendation.json', score: null, grade: null, label: null,
      summary: clip(recommendation.summary || recommendation.conclusion || recommendation.primary_recommendation || '', 300), counts: {},
    };
  }
  const campaign = readJson(join(runDir, '01_state', 'optimizer_state.json')) || readJson(join(runDir, 'campaign_result.json')) || readJson(join(runDir, 'campaign_state.json'));
  if (campaign) {
    return {
      source: 'campaign state', score: null, grade: campaign.converged === true ? 'converged' : 'running', label: null,
      summary: clip(campaign.summary || campaign.status || '', 300), counts: { rounds: campaign.rounds?.length ?? campaign.n_rounds ?? null },
    };
  }
  return null;
}

function deepVerdict(runDir) {
  const diagnosis = readJson(join(runDir, '04_diagnostics', 'diagnosis.json'));
  const repaired = repairedSummary(runDir, diagnosis?.diagnosis_type);
  if (!diagnosis && !repaired) return null;
  return {
    source: repaired?.source || '04_diagnostics/diagnosis.json',
    score: diagnosisConfidence(readJson(join(runDir, '04_diagnostics', 'confidence.json'))),
    score_kind: 'diagnosis_confidence', grade: diagnosis?.diagnosis_type || null, label: null,
    summary: repaired?.summary || clip(diagnosis.primary_finding || diagnosis.conclusion || '', 300), counts: {},
  };
}

function detectProfile(runDir, intent) {
  const stability = readJson(join(runDir, 'line_report', 'stability_report.json'));
  if (stability && Array.isArray(stability.parameters) && stability.parameters.length) {
    return { rows: num(stability.parameters[0].n), parameters: stability.parameters.length, cols: num(stability.data?.parameter_cols?.length), source: 'line_report/stability_report.json' };
  }
  const alert = readJson(join(runDir, 'sentinel', 'alert.json'));
  if (alert && alert.source) {
    return { rows: num(alert.source.n_rows ?? alert.source.rows), parameters: null, cols: null, source: 'sentinel/alert.json' };
  }
  const profile = readJson(join(runDir, '01_profile', 'data_profile.json'));
  if (profile) return { rows: num(profile.rows), parameters: num(profile.parameter_cols?.length ?? profile.n_parameter_cols), cols: num(profile.n_cols ?? profile.cols), source: '01_profile/data_profile.json' };
  return null;
}

/** 参数的中文含义与评分（稳定性报告里有；其他意图没有就用标签 ID）。 */
function parameterInfo(runDir) {
  const info = new Map();
  const stability = readJson(join(runDir, 'line_report', 'stability_report.json'));
  if (stability && Array.isArray(stability.parameters)) {
    for (const p of stability.parameters) {
      // 本体里的含义常带 "（xlsx_label=14#；急冷定型段）" 这类溯源括注，报告里只留名称与工段
      const meaning = clip(p.condition?.physical_meaning || '', 60).replace(/xlsx_label=[^；）)]*[；)]?/g, '').replace(/（\s*）/, '');
      info.set(p.name, { label: clip(meaning, 40) || null, score: num(p.score) });
    }
  }
  return info;
}

// ── Case card ────────────────────────────────────────────────────────────

function metricOf(payload) {
  if (!payload || typeof payload !== 'object') return {};
  for (const key of ['per_day_relative', 'effect', 'gain', 'setpoint', 'estimate', 'coef', 'delta', 'magnitude', 'expected_gain', 'n_alerts', 'r']) {
    const n = num(payload[key]);
    if (n != null) return { metric: key, magnitude: n };
  }
  if (Array.isArray(payload.evidence)) {
    const first = payload.evidence.find((e) => num(e?.value) != null);
    if (first) return { metric: first.metric || null, magnitude: num(first.value) };
  }
  if (num(payload.score) != null) return { metric: 'score', magnitude: num(payload.score) };
  return {};
}

/**
 * findings → 问题签名（Top N，带属性）+ 其余出现（仅签名，保证时间线不漏计）。
 * 排序：严重度 → 参数评分（越低越糟）→ 量级（越大越糟）。
 */
export function toProblems(findings, paramInfo = new Map()) {
  const rows = [];
  for (const f of findings) {
    if (!f || !f.subject || f.subject === '__line__') continue;
    const { metric, magnitude } = metricOf(f.payload);
    const info = paramInfo.get(f.subject) || {};
    rows.push({
      sig: `${f.subject}::${f.claim_type}`,
      subject: f.subject,
      label: info.label || null,
      claim_type: f.claim_type,
      direction: f.direction || null,
      severity: f.severity || null,
      confidence: num(f.confidence),
      evidence_level: f.evidence_level || null,
      detail: clip(f.detail, MAX_DETAIL),
      metric: metric || null,
      magnitude: magnitude ?? null,
      score: num(f.payload?.score) ?? info.score ?? null,
    });
  }
  const rank = (s) => SEVERITY_RANK[s] ?? -1;
  rows.sort((a, b) => (rank(b.severity) - rank(a.severity))
    || ((a.score ?? 999) - (b.score ?? 999))
    || (Math.abs(b.magnitude ?? 0) - Math.abs(a.magnitude ?? 0)));
  const problems = rows.slice(0, MAX_PROBLEMS);
  const kept = new Set(problems.map((p) => p.sig));
  const alsoSeen = uniq(rows.filter((p) => !kept.has(p.sig)).map((p) => p.sig)).sort().slice(0, MAX_ALSO);
  return { problems, alsoSeen };
}

function topLine(problems) {
  return problems.slice(0, 3).map((p) => {
    const what = p.label || p.subject;
    if (p.metric === 'score') return `${what} 评分 ${p.score}`;
    if (p.magnitude != null && p.metric) return `${what} ${p.metric} ${p.magnitude}`;
    return `${what} ${p.claim_type}`;
  }).join('、');
}

/**
 * 把一个 run 目录压成一张案例卡（不落盘）。
 * @param {object} opts
 * @param {string} opts.runDir
 * @param {object} [opts.extra] 数据库里的事实：{ harness, requested_intent, score, grade, source }
 */
export function buildCase({ storeDir = defaultStoreDir(), runDir, runId = null, intent = null, sceneKey = null, sceneName = null, lineId = null, observedAt = null, dataPath = null, extra = {} } = {}) {
  if (!runDir || !existsSync(runDir)) return null;
  const effectiveIntent = detectIntent(runDir, intent);
  const id = detectRunId(runDir, runId);
  const observed = detectObservedAt(runDir, observedAt);
  const extracted = extractFindingsForRun({ storeDir, runDir, runId: id, intent: effectiveIntent, sceneKey, sceneName, lineId, observedAt: observed });
  const findings = extracted.findings || [];
  const observedWindow = detectWindow(runDir, findings);
  const window = effectiveIntent === 'stability-report'
    ? stabilityAxis(runDir, observedWindow, dataPath, extracted.lineKey) : observedWindow;
  const requested = detectRequestedWindow(runDir, { dataPath });
  const verdict = detectVerdict(runDir, effectiveIntent);
  const paramInfo = parameterInfo(runDir);
  const { problems, alsoSeen } = toProblems(findings, paramInfo);
  // Deep run rows contain the Judge's quality score and verdict, never a root-cause confidence.
  const fallback = effectiveIntent === 'deep-diagnosis' || verdict?.score_kind === 'diagnosis_confidence' ? {} : extra;
  const resolved = verdict
    ? { ...verdict, score: verdict.score ?? num(fallback.score), grade: verdict.grade || fallback.grade || null }
    : (problems.length ? { source: 'findings', score: num(fallback.score), grade: fallback.grade || null, label: null, summary: '', counts: {} } : null);
  if (resolved && !resolved.summary) resolved.summary = clip(topLine(problems), 300);
  if (resolved) {
    resolved.counts = { ...(resolved.counts || {}), problems: problems.length, subjects: new Set(problems.map((p) => p.subject)).size };
  }
  const families = {};
  for (const p of problems) {
    const fam = familyOf(p.subject);
    if (fam) families[fam] = (families[fam] || 0) + 1;
  }
  return {
    schema: CASE_CONTRACT,
    case_id: id,
    line_key: extracted.lineKey,
    line_name: extracted.lineName || null,
    line_id: lineId ? String(lineId) : null,
    intent: effectiveIntent,
    requested_intent: extra.requested_intent || intent || null,
    harness: extra.harness || null,
    scene_name: sceneName || null,
    observed_at: observed,
    window,
    requested_window: requested,
    profile: detectProfile(runDir, effectiveIntent),
    verdict: resolved,
    problems,
    also_seen: alsoSeen,
    tags: uniq([...Object.entries(families).sort((a, b) => b[1] - a[1]).map(([f]) => f).slice(0, 6), effectiveIntent]),
    summary: resolved ? resolved.summary : '',
    sources: uniq(findings.flatMap((f) => (f.sources || []).map((s) => s.path))).slice(0, 12),
    recorded_at: new Date().toISOString(),
    recorded_by: extra.source || 'skill',
  };
}

// ── Store ────────────────────────────────────────────────────────────────

function casesPath(storeDir, lineKey) {
  return join(lineDir(storeDir, lineKey), CASES_FILE);
}

/** 读一条产线的案例卡（同一 case_id 只留最新一张），按分析时间升序。 */
function storedCases(storeDir, lineKey) {
  if (!lineKey) return [];
  const latest = new Map();
  for (const c of readJsonl(casesPath(storeDir, lineKey))) if (c && c.case_id) latest.set(c.case_id, c);
  return [...latest.values()].sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)));
}

// Old cards could hold a Judge score in the confidence slot. Without a source
// marker there is no reliable way to tell, so suppress it in read views only.
function caseView(card) {
  const v = card.verdict;
  if (!v || card.intent !== 'deep-diagnosis' || v.score_kind === 'diagnosis_confidence') return card;
  const grade = ['DETERMINED', 'COMPETING_SET', 'NEEDS_DATA'].includes(v.grade) ? v.grade : null;
  return { ...card, verdict: { ...v, score: null, grade } };
}

export function readCases(storeDir = defaultStoreDir(), lineKey) {
  return storedCases(storeDir, lineKey).filter(c => !c.recall_exclusion).map(caseView);
}

export function writeCases(storeDir, lineKey, cases) {
  atomicWrite(casesPath(storeDir, lineKey), cases.map((c) => JSON.stringify(c)).join('\n') + (cases.length ? '\n' : ''));
}

/** 案例卡指纹：内容相同的 run 重复入库不会改写已有记录。 */
export function caseFingerprint(record) {
  const { recorded_at, recorded_by, fingerprint, ...body } = record;
  return sha256(JSON.stringify(body)).slice(7, 23);
}

/**
 * 入库：压缩 + 注册产线 + 按 case_id 幂等覆盖。mock 引擎的 run 不入库（结果是假的）。
 * @returns {{recorded:boolean, reason?:string, replaced?:boolean, lineKey?:string, case?:object}}
 */
export function recordCase(opts = {}) {
  const extra = opts.extra || {};
  if (extra.harness === 'mock' && !opts.allowMock) return { recorded: false, reason: 'mock' };
  const record = buildCase(opts);
  if (!record) return { recorded: false, reason: 'run_dir_missing' };
  // A re-index must retire a proven self-comparison from recall without
  // deleting its audit trail. Legacy cards without provenance remain readable.
  if (['quick-screen', 'online-diagnosis'].includes(record.intent)
      && watchEvidenceIssue(opts.runDir) === 'baseline_reuses_watch_input') {
    record.recall_exclusion = 'baseline_reuses_watch_input';
  }
  // 既没有可识别的问题、也没有结论产物：这不是一次可入库的分析
  if (!record.verdict && !record.problems.length) return { recorded: false, reason: 'no_artifacts', lineKey: record.line_key, case: record };
  const storeDir = opts.storeDir || defaultStoreDir();
  ensureStore(storeDir);
  registerLine(storeDir, { lineKey: record.line_key, name: record.line_name || undefined, aliases: [] });
  const cases = storedCases(storeDir, record.line_key);
  const previous = cases.find((c) => c.case_id === record.case_id);
  if (previous && previous.fingerprint === caseFingerprint(record)) {
    return { recorded: true, replaced: false, unchanged: true, lineKey: record.line_key, case: previous, n_problems: previous.problems.length };
  }
  record.fingerprint = caseFingerprint(record);
  const next = [...cases.filter((c) => c.case_id !== record.case_id), record]
    .sort((a, b) => String(a.observed_at).localeCompare(String(b.observed_at)));
  writeCases(storeDir, record.line_key, next);
  return { recorded: true, replaced: Boolean(previous), unchanged: false, lineKey: record.line_key, case: record, n_problems: record.problems.length };
}

// ── Recall ───────────────────────────────────────────────────────────────

// H1 / CS1 are local to one diagnosis. Compare complete hypothesis descriptions,
// keeping the original identifiers in the case card and the cited evidence.
function matchKey(p, record) {
  if (p.claim_type === 'hypothesis' && p.detail && !p.detail.endsWith('…')) {
    return JSON.stringify(['hypothesis', p.detail.trim().replace(/\s+/g, ' ')]);
  }
  if (p.claim_type === 'hypothesis' || p.claim_type === 'competing_set') {
    return JSON.stringify([record.case_id, p.sig]);
  }
  return p.sig;
}

function sigMapOf(record) {
  const map = new Map();
  for (const p of record.problems || []) {
    const key = matchKey(p, record);
    if (!map.has(key)) map.set(key, p);
  }
  for (const sig of record.also_seen || []) {
    const split = sig.lastIndexOf('::');
    const p = { sig, subject: sig.slice(0, split), claim_type: sig.slice(split + 2), severity: null, presence_only: true };
    const key = matchKey(p, record);
    if (!map.has(key)) map.set(key, p);
  }
  return map;
}

// Compare ISO instants in UTC. Treat an unzoned data-axis clock as a wall
// clock, never as the timezone of the computer running this replay.
function dataTime(value) {
  const s = String(value || '').trim();
  const zoned = /(?:Z|[+-]\d\d:?\d\d)$/i.test(s);
  return { zoned, ms: Date.parse(zoned || !s.includes(':') ? s : s.replace(' ', 'T') + 'Z') };
}

function dataInterval(card) {
  const start = dataTime(card.window?.start);
  const end = dataTime(card.window?.end);
  return start.zoned === end.zoned && end.ms > start.ms ? end : null;
}

// Requested times belong to the operator's clock. A complete, comparable
// request can rule out independence, but cannot establish a verified data axis.
function requestKey(card) {
  const window = card.requested_window;
  if (!window) return null;
  const end = dataInterval({ window });
  return end ? [end.zoned, dataTime(window.start).ms, end.ms].join(':') : null;
}

function cutoffIssue(window, cutoff, crossAxis = false) {
  if (!window || !cutoff) return null;
  // A missing or malformed end must not hide a known later start.
  for (const value of [window.end, window.start]) {
    const point = dataTime(value);
    if (!Number.isFinite(point.ms)) continue;
    const delta = point.ms - cutoff.ms;
    // A wall clock and an instant can differ by up to 14 hours. Two
    // unzoned clocks from different axes can have two unknown offsets.
    const hours = point.zoned !== cutoff.zoned ? 14 : crossAxis && !point.zoned ? 28 : 0;
    if (hours && Math.abs(delta) <= hours * 3600_000) return 'uncertain';
    if (delta > 0) return 'future';
  }
  return null;
}

function incidentKey(incident) {
  const t = dataTime(incident.start).ms;
  if (Number.isFinite(t)) return t;
  const o = Date.parse(incident.observed_at || '');
  return Number.isFinite(o) ? o : Number.MAX_SAFE_INTEGER;
}

/**
 * 把出现记录聚成"事件"（同一事件的多 run 归一簇），按时间升序。
 * 传入 current 时，它所在的簇标 current=true；不传则只对历史记录聚类。
 * 先归并相同的请求窗口，再按数据时间窗重叠判定。无数据窗的记录仍标 windowless，
 * 没有可比请求时间的独立试验按分析日期入时间线。
 */
function incidentsOf(prior, current = null) {
  const groups = new Map();
  for (const obs of current ? [...prior, current] : prior) {
    const key = requestKey(obs) ?? obs;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(obs);
  }
  // Keep all run ids and their actual windows, never substitute a request
  // timestamp for a measurement or turn an advisory into a time-series case.
  const anchors = [...groups.values()].map(rows => rows.find(r => r.data_window?.start) || rows[0]);
  const clusters = clusterIncidents(anchors, { separateWindowless: true })
    .map(cluster => cluster.flatMap(row => groups.get(requestKey(row) ?? row)));
  return clusters
    .map((members) => {
      const withWindow = members.filter((m) => m.data_window && m.data_window.start);
      const pick = withWindow.length ? withWindow : members;
      // 代表：同一事件的多次分析里优先带参数评分的（稳定性报告），其次问题最严重、最近的一次
      const rep = [...pick].sort((a, b) => ((b.score != null) - (a.score != null))
        || (SEVERITY_RANK[b.severity] ?? -1) - (SEVERITY_RANK[a.severity] ?? -1)
        || String(b.observed_at).localeCompare(String(a.observed_at)))[0];
      return {
        current: Boolean(current && members.some((m) => m === current)),
        windowless: !withWindow.length,
        // no data window → the analysis date keeps the timeline ordered and readable
        start: rep.data_window?.start || String(rep.observed_at || '').slice(0, 10) || null,
        end: rep.data_window?.end || null,
        requested: rep.requested_window || null,
        observed_at: rep.observed_at,
        case_ids: members.map((m) => m.case_id),
        claim_types: uniq(members.flatMap((m) => m.claim_types || [])),
        intent: rep.intent || null,
        severity: maxSeverity(members),
        direction: rep.direction ?? null,
        magnitude: rep.magnitude ?? null,
        metric: rep.metric ?? null,
        score: rep.score ?? null,
        detail: rep.detail || null,
        verdict: rep.verdict || null,
        runs: members.length,
      };
    })
    .sort((a, b) => {
      const ka = incidentKey(a); const kb = incidentKey(b);
      return ka === kb ? String(a.observed_at).localeCompare(String(b.observed_at)) : ka - kb;
    });
}

function trendOf(incidents, current) {
  const metric = current.metric;
  if (!metric || current.magnitude == null) return 'n/a';
  const priorValues = incidents.filter((i) => !i.current && i.metric === metric && i.magnitude != null).map((i) => i.magnitude);
  if (!priorValues.length) return 'n/a';
  const median = [...priorValues].sort((x, y) => x - y)[Math.floor(priorValues.length / 2)];
  if (!median) return 'n/a';
  const cur = current.magnitude;
  const worse = metric === 'score' ? (median / cur) : (cur / Math.abs(median));
  if (!Number.isFinite(worse)) return 'n/a';
  if (worse >= 1.5) return 'escalating';
  if (worse <= 1 / 1.5) return 'improving';
  return 'stable';
}

/**
 * 案例回溯：用本次结果在案例库里找相近案例与每个问题的再现时间线。
 * @returns {object} case-recall/1.0
 */
export function recallCases({
  storeDir = defaultStoreDir(), runDir, runId = null, intent = null, sceneKey = null, sceneName = null, lineId = null,
  observedAt = null, current: prebuilt = null, top = 8, minSimilarity = 0.1,
} = {}) {
  const current = prebuilt ? caseView(prebuilt) : buildCase({ storeDir, runDir, runId, intent, sceneKey, sceneName, lineId, observedAt });
  if (!current) return null;
  const asOf = Date.parse(current.observed_at);
  const cutoff = dataInterval(current);
  const requestCutoff = dataInterval({ window: current.requested_window });
  let future = 0;
  let uncertain = 0;
  // A previously filed report may cover later data. Filter before computing
  // even the IDF weights, and exclude windows that only partly cross the cutoff.
  const library = current.line_key ? readCases(storeDir, current.line_key).filter((c) => {
    if (c.line_key !== current.line_key || c.case_id === current.case_id || c.harness === 'mock'
      || Date.parse(c.observed_at) > asOf) return false;
    const measured = dataInterval(c);
    let issue = cutoffIssue(c.window, cutoff);
    const requestIssue = cutoffIssue(c.requested_window, requestCutoff);
    // A clearly later request rules out the card. An ambiguous request alone
    // must not erase a reference already ordered by verified measurements.
    if (requestIssue === 'future') issue = 'future';
    if (!issue && !(measured && cutoff)) issue = requestIssue;
    if (!issue && !measured && !requestCutoff) issue = cutoffIssue(c.requested_window, cutoff, true);
    // An earlier request is not proof that the response contained earlier
    // data. Check measured timestamps even when both requests are present.
    if (!issue && !cutoff) issue = cutoffIssue(c.window, requestCutoff, true);
    if (issue === 'uncertain') { uncertain += 1; return false; }
    if (issue === 'future') { future += 1; return false; }
    return true;
  }) : [];
  const now = new Date().toISOString();

  // ── 1. 相近案例：问题签名的加权 Jaccard ──
  const df = new Map();
  const sigs = new Map();
  for (const c of library) {
    const map = sigMapOf(c);
    sigs.set(c.case_id, map);
    for (const sig of map.keys()) df.set(sig, (df.get(sig) || 0) + 1);
  }
  const weightOf = (p, key) => (p.severity ? (SEVERITY_WEIGHT[p.severity] ?? 0.5) : PRESENCE_WEIGHT)
    * Math.log(1 + library.length / (1 + (df.get(key) || 0)));
  const curSigs = sigMapOf(current);
  const wCurrent = [...curSigs].reduce((sum, [key, p]) => sum + weightOf(p, key), 0);
  const similar = [];
  for (const c of library) {
    const map = sigs.get(c.case_id);
    const shared = [...curSigs.keys()].filter((sig) => map.has(sig));
    if (!shared.length) continue;
    // Weighted Jaccard uses min(left, right) for the intersection.
    const wShared = shared.reduce((sum, sig) => sum + Math.min(weightOf(curSigs.get(sig), sig), weightOf(map.get(sig), sig)), 0);
    const wPrior = [...map].reduce((sum, [key, p]) => sum + weightOf(p, key), 0);
    const similarity = (wCurrent + wPrior - wShared) > 0 ? wShared / (wCurrent + wPrior - wShared) : 0;
    if (similarity < minSimilarity && !shared.some((sig) => (SEVERITY_RANK[curSigs.get(sig).severity] ?? -1) >= 2)) continue;
    const sharedRows = [];
    const seenSubject = new Set();
    for (const sig of shared) {
      const p = curSigs.get(sig);
      if (seenSubject.has(p.subject)) continue;
      seenSubject.add(p.subject);
      sharedRows.push({ sig: p.sig, subject: p.subject, prior_subject: map.get(sig).subject, claim_type: p.claim_type, label: p.label || null, severity: p.severity });
    }
    similar.push({
      case_id: c.case_id,
      case_ids: [c.case_id],
      similarity: Number(similarity.toFixed(3)),
      match_current: wCurrent ? Number((wShared / wCurrent).toFixed(3)) : 0,
      match_prior: wPrior ? Number((wShared / wPrior).toFixed(3)) : 0,
      observed_at: c.observed_at,
      window: c.window,
      requested_window: c.requested_window || null,
      intent: c.intent,
      harness: c.harness,
      verdict: c.verdict ? { score: c.verdict.score ?? null, score_kind: c.verdict.score_kind, grade: c.verdict.grade, label: c.verdict.label, summary: c.verdict.summary } : null,
      n_shared: seenSubject.size,
      shared: sharedRows.slice(0, 8),
    });
  }
  similar.sort((a, b) => (b.similarity - a.similarity) || String(b.observed_at).localeCompare(String(a.observed_at)));
  // counted before the collapse below re-uses the row objects (their case_ids grow)
  const similarCases = similar.length;
  // 同一数据窗的多次分析（不同 run / 不同意图）合并成一行，避免同窗案例刷屏
  const collapsed = [];
  for (const c of similar) {
    const key = requestKey(c);
    const hit = collapsed.find((prior) => sameDataWindow(prior.window, c.window) || (key && key === requestKey(prior)));
    if (hit) { hit.case_ids.push(...c.case_ids); continue; }
    if (collapsed.length < top) collapsed.push(c);
  }
  const topSimilar = collapsed.slice(0, top);

  // ── 2. 可比的历史窗口（看时间窗的意图），覆盖率的分母 ──
  const currentEligible = !TIME_SERIES_INTENTS.has(current.intent) || Boolean(cutoff);
  const eligible = library.filter((c) => !TIME_SERIES_INTENTS.has(c.intent) || dataInterval(c));
  const comparable = eligible.filter((c) => TIME_SERIES_INTENTS.has(c.intent));
  const comparableIncidents = incidentsOf(comparable.map((c) => ({
    run_id: c.case_id, case_id: c.case_id, observed_at: c.observed_at, data_window: c.window, requested_window: c.requested_window,
    intent: c.intent, claim_types: [], severity: null, verdict: c.verdict,
  })));
  const incidentByCase = new Map();
  comparableIncidents.forEach((i, index) => i.case_ids.forEach((id) => incidentByCase.set(id, index)));
  // Same-window reports remain available even when the agents disagree on every hypothesis.
  const sameWindow = current.intent === 'deep-diagnosis' && currentEligible
    ? comparable.filter((c) => c.intent === current.intent && sameDataWindow(c.window, current.window))
      .reverse().slice(0, 3).map((c) => ({ case_id: c.case_id, window: c.window, requested_window: c.requested_window, verdict: c.verdict }))
    : [];

  // Different questions can have no shared signature. Compare the latest
  // result per other intent only for the same pair of verified instants.
  const otherIntents = new Map();
  if (TIME_SERIES_INTENTS.has(current.intent) && cutoff?.zoned) {
    for (const c of comparable) {
      if (c.intent !== current.intent && dataInterval(c)?.zoned && sameDataWindow(c.window, current.window)) {
        otherIntents.set(c.intent, { case_id: c.case_id, intent: c.intent, window: c.window,
          requested_window: c.requested_window, verdict: c.verdict });
      }
    }
  }

  // ── 3. 每个本次问题的再现时间线 ──
  const bySubject = new Map();
  for (const p of current.problems) {
    if (!bySubject.has(p.subject)) bySubject.set(p.subject, []);
    bySubject.get(p.subject).push(p);
  }
  const subjects = [];
  for (const [subject, probs] of bySubject) {
    const lead = [...probs].sort((a, b) => (SEVERITY_RANK[b.severity] ?? -1) - (SEVERITY_RANK[a.severity] ?? -1)
      || ((a.score ?? 999) - (b.score ?? 999)) || (Math.abs(b.magnitude ?? 0) - Math.abs(a.magnitude ?? 0)))[0];
    const currentOcc = {
      run_id: current.case_id, case_id: current.case_id, observed_at: current.observed_at, data_window: current.window, requested_window: current.requested_window,
      intent: current.intent, claim_types: probs.map((p) => p.claim_type), severity: maxSeverity(probs), direction: lead.direction,
      magnitude: lead.magnitude, metric: lead.metric, score: lead.score, detail: probs.map((p) => p.detail).filter(Boolean).join('；'), verdict: current.verdict,
    };
    const prior = [];
    for (const c of currentEligible ? eligible : []) {
      const map = sigs.get(c.case_id);
      const candidates = current.intent === 'deep-diagnosis'
        ? probs.map((p) => map.get(matchKey(p, current))).filter(Boolean)
        : [...map.values()].filter((p) => p.subject === subject && p.claim_type !== 'hypothesis' && p.claim_type !== 'competing_set');
      const hits = candidates.filter((p) => !p.presence_only);
      const presence = candidates.filter((p) => p.presence_only).map((p) => p.claim_type);
      if (!hits.length && !presence.length) continue;
      const head = hits[0] || null;
      prior.push({
        run_id: c.case_id, case_id: c.case_id, observed_at: c.observed_at, data_window: c.window, requested_window: c.requested_window || null,
        intent: c.intent, harness: c.harness, claim_types: uniq([...hits.map((h) => h.claim_type), ...presence]),
        severity: hits.length ? maxSeverity(hits) : null, direction: head?.direction ?? null, magnitude: head?.magnitude ?? null,
        metric: head?.metric ?? null, score: head?.score ?? null, detail: head?.detail || null, verdict: c.verdict, presence_only: !hits.length,
      });
    }
    const incidents = incidentsOf(prior, currentOcc);
    const nIncidents = incidents.length;
    const priorIncidents = incidents.filter((i) => !i.current);
    const covered = new Set(priorIncidents.flatMap((i) => i.case_ids).filter((id) => incidentByCase.has(id)).map((id) => incidentByCase.get(id)));
    const curTypes = new Set(probs.map((p) => p.claim_type));
    const exact = priorIncidents.filter((i) => i.claim_types.some((t) => curTypes.has(t))).length;
    // Deep cards list surviving hypotheses, not all hypotheses tested. They
    // support exact positive matches, but never provide a coverage denominator.
    const deepClaim = current.intent === 'deep-diagnosis' && (curTypes.has('hypothesis') || curTypes.has('competing_set'));
    const unavailable = deepClaim && !priorIncidents.length;
    subjects.push({
      subject,
      label: lead.label || null,
      current: { claim_types: [...curTypes], severity: maxSeverity(probs), direction: lead.direction, metric: lead.metric, magnitude: lead.magnitude, score: lead.score, detail: clip(currentOcc.detail, MAX_DETAIL) },
      incidents: nIncidents,
      prior_incidents: priorIncidents.length,
      // 本次窗口此前已被分析过的次数（同一事件的其他 run，不增加"发生次数"）
      same_incident_runs: Math.max(0, (incidents.find((i) => i.current)?.runs || 1) - 1),
      exact_incidents: exact,
      recurrence: unavailable ? 'unavailable' : nIncidents >= 3 ? 'chronic' : nIncidents === 2 ? 'recurring' : 'isolated',
      first_seen: priorIncidents[0]?.start || null,
      last_seen: priorIncidents[priorIncidents.length - 1]?.start || null,
      trend: trendOf(incidents, currentOcc),
      coverage: !deepClaim && currentEligible && comparableIncidents.length ? { comparable: comparableIncidents.length, with: covered.size } : null,
      history: priorIncidents.map((i) => ({ ...i, verdict: i.verdict ? { score: i.verdict.score ?? null, score_kind: i.verdict.score_kind, grade: i.verdict.grade || null } : null })),
    });
  }
  const order = { chronic: 0, recurring: 1, isolated: 2, unavailable: 3 };
  subjects.sort((a, b) => (order[a.recurrence] - order[b.recurrence]) || (b.prior_incidents - a.prior_incidents)
    || ((a.current.score ?? 999) - (b.current.score ?? 999)) || (Math.abs(b.current.magnitude ?? 0) - Math.abs(a.current.magnitude ?? 0)));

  // ── 4. 历史反复出现、本次没现的问题 ──
  const currentSubjects = new Set([...curSigs.values()].map((p) => p.subject));
  const historyCount = new Map();
  for (const c of currentEligible ? comparable : []) {
    for (const { subject, claim_type } of sigs.get(c.case_id).values()) {
      if (claim_type === 'hypothesis' || claim_type === 'competing_set') continue;
      if (currentSubjects.has(subject)) continue;
      const entry = historyCount.get(subject) || { subject, cases: new Set(), claim_types: new Set(), last: null };
      entry.cases.add(incidentByCase.get(c.case_id));
      entry.claim_types.add(claim_type);
      if (!entry.last || dataTime(c.window.start).ms > dataTime(entry.last).ms) entry.last = c.window.start;
      historyCount.set(subject, entry);
    }
  }
  const historyOnly = [...historyCount.values()].map((e) => ({ subject: e.subject, cases: e.cases.size, claim_types: [...e.claim_types], last_window: e.last }))
    .sort((a, b) => (b.cases - a.cases) || String(a.last_window).localeCompare(String(b.last_window))).slice(0, 8);

  const windows = comparable.map((c) => c.window.start).sort((a, b) => dataTime(a).ms - dataTime(b).ms);
  const stats = {
    library_cases: library.length,
    library_incidents: comparableIncidents.length,
    compared: library.length,
    similar: topSimilar.length,
    similar_cases: similarCases,
    subjects: subjects.length,
    chronic: subjects.filter((s) => s.recurrence === 'chronic').length,
    recurring: subjects.filter((s) => s.recurrence === 'recurring').length,
    isolated: subjects.filter((s) => s.recurrence === 'isolated').length,
    unavailable: subjects.filter((s) => s.recurrence === 'unavailable').length,
    first_window: windows[0] || null,
    last_window: windows[windows.length - 1] || null,
  };
  const notes = [];
  if (future) notes.push(`已排除数据窗或请求窗晚于本次截止时刻的 ${future} 份分析，避免将后续观测当作历史先验。`);
  if (uncertain) notes.push(`另有 ${uncertain} 份分析因时区或时间轴不同，先后无法确认，已排除。`);
  if (current.intent === 'deep-diagnosis') notes.push('假设编号和竞争集编号仅在单次诊断内有效。案例卡只记录保留的假设，无法确定哪些窗口评估过同一假设。只统计独立窗口中完整表述相同的假设，未命中不能推断未发生。');
  if (!currentEligible) notes.push('本次缺少有效的数据时间窗，无法判断是否复发。相似案例仅供对照，无法确认历史观测是否独立。');
  if (cutoff && eligible.some((c) => !TIME_SERIES_INTENTS.has(c.intent) && !dataInterval(c))) {
    notes.push('部分非时序分析没有有效数据窗，只能确认分析日期，无法确认其数据采集先后，不计入可比窗口。');
  }
  if (eligible.length < library.length) notes.push(`历史中有 ${library.length - eligible.length} 份时序分析缺少有效的数据时间窗，仅供相似性对照，不计入复发次数或可比窗口。`);
  if (!library.length) notes.push(future || uncertain ? '截至本次数据窗，没有时间顺序可确认的历史案例。' : '案例库为空：这是本产线第一张可对照的案例，本次没有历史可比；本次分析入库后，之后的分析就能与它对照。');
  if (subjects.some((s) => (s.history || []).some((h) => h.windowless))) {
    notes.push('没有数据时间窗的分析按请求窗口对照，相同请求窗口只计一次。缺少请求窗口的独立分析按分析日期显示并带 *。');
  }
  if (stats.isolated && comparableIncidents.length && comparableIncidents.length < 3) notes.push(`可比的历史窗口只有 ${comparableIncidents.length} 个，"孤例"不等于"从未发生"——样本增多后判定可能改变。`);
  notes.push('同一数据窗的多次分析（含不同意图）合并为一次事件；历史案例是 L5 先验，仅作对照，结论以本次数据为准；反复出现是问题线索，不是根因证明。');

  return {
    schema: RECALL_CONTRACT,
    generated_at: now,
    run_id: current.case_id,
    intent: current.intent,
    line_key: current.line_key,
    line_name: current.line_name,
    current: { case_id: current.case_id, observed_at: current.observed_at, window: current.window, requested_window: current.requested_window, verdict: current.verdict, n_problems: current.problems.length },
    library: { cases: library.length, incidents: comparableIncidents.length, first_window: stats.first_window, last_window: stats.last_window },
    similar: topSimilar,
    same_window: sameWindow,
    same_window_other_intents: [...otherIntents.values()],
    subjects,
    history_only: historyOnly,
    stats,
    notes,
  };
}
