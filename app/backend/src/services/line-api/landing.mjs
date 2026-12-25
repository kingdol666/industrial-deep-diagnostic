// Landing — where a pulled dataset becomes a file, and how the central cache
// is kept bounded. Two targets:
//   run   : <runDir>/00_input/data/          — an in-run fetch lands inside the
//                                             run that asked for it
//   cache : <ingest_root>/ingest-<tool>-u<uid> — everything else (pre-pull,
//                                             schedules, external API, test calls)
// The cache is swept by age (`window_retention_days`); raw originals by count.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative } from 'node:path';
import { config, PROJECT_ROOT } from '../../../../../config/loader.mjs';
import logger from '../../utils/logger.mjs';
import { lineApiFail } from './errors.mjs';

const CACHE_FOLDER = /^ingest-([a-z0-9][a-z0-9_-]{1,40})-u(\d+|anon)$/;
/** One-dataset subfolders written for pre-pulled runs (`target: bundle`). */
const BUNDLE_DIR = /^c_[0-9a-f]{6,32}$/;
const SIDECAR = /\.(report_context|manifest)\.json$/i;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Project-relative path when possible, otherwise the managed absolute path. */
export function projectPath(abs) {
  const rel = relative(PROJECT_ROOT, abs).replace(/\\/g, '/');
  return rel.startsWith('..') ? abs : rel;
}

export function normalizeRel(path) {
  return String(path || '').replace(/\\/g, '/').replace(/\/+$/, '');
}

export function ingestDataDir() {
  const configured = config.integrations?.ingest_root || config.data?.dir || 'data';
  const root = isAbsolute(configured) ? configured : join(PROJECT_ROOT, configured);
  const rel = relative(PROJECT_ROOT, root);
  if (rel.startsWith('..') || rel === '') throw lineApiFail('LINEAPI_CONTRACT_INVALID', 'ingest_root 必须在项目目录内');
  return root;
}

export function cacheFolderName(toolId, user) {
  return `ingest-${toolId}-u${user?.id ?? 'anon'}`;
}

/** The run-scoped data folder. Refuses a run directory outside the project. */
export function runDataDir(runDir) {
  if (typeof runDir !== 'string' || !runDir) throw lineApiFail('LINEAPI_WRITE_FAILED', '运行目录尚不可用');
  const rel = relative(PROJECT_ROOT, runDir);
  if (rel.startsWith('..') || isAbsolute(rel)) throw lineApiFail('LINEAPI_WRITE_FAILED', '运行目录不在项目内');
  return join(runDir, '00_input', 'data');
}

/** Plain, shell-safe file name: letters, digits, dot, underscore, dash. */
export function safeName(name, fallback = 'file') {
  const base = basename(String(name ?? '')).normalize('NFKC')
    .replace(/[^\w.-]+/g, '_').replace(/^[.\-]+/, '').slice(0, 80);
  return base && base !== '_' ? base : fallback;
}

/** Compact window interval for an auto filename, e.g. 20261212T030000Z. */
export function windowSlug(iso) {
  const compact = String(iso || '').replace(/[^0-9TZ]/g, '').slice(0, 18);
  return compact || 'na';
}

export function sha256Hex(data) {
  return createHash('sha256').update(data).digest('hex');
}

function writeFileAtomic(path, data) {
  const temp = join(path, '..', `.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  try {
    writeFileSync(temp, data, { mode: 0o600 });
    renameSync(temp, path);
  } catch (err) {
    rmSync(temp, { force: true });
    throw err;
  }
}

/**
 * Write `<base>.csv` plus its sidecars into `dir`.
 * @returns {{ finalPath, contextPath, manifestPath, bytes }}
 */
export function writeDataset({ dir, base, csv, context, manifest }) {
  try {
    mkdirSync(dir, { recursive: true });
    const finalPath = join(dir, `${base}.csv`);
    const contextPath = context ? join(dir, `${base}.report_context.json`) : null;
    const manifestPath = join(dir, `${base}.manifest.json`);
    writeFileAtomic(finalPath, csv);
    if (context) writeFileAtomic(contextPath, `${JSON.stringify(context, null, 2)}\n`);
    writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return { finalPath, contextPath, manifestPath, bytes: Buffer.byteLength(csv, 'utf8') };
  } catch (err) {
    throw lineApiFail('LINEAPI_WRITE_FAILED', `写入失败: ${err.message}`);
  }
}

export function writeFileLanding({ dir, name, bytes, manifest }) {
  try {
    mkdirSync(dir, { recursive: true });
    const finalPath = join(dir, name);
    writeFileAtomic(finalPath, bytes);
    const manifestPath = join(dir, `${name}.manifest.json`);
    writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return { finalPath, manifestPath, bytes: bytes.length };
  } catch (err) {
    throw lineApiFail('LINEAPI_WRITE_FAILED', `写入失败: ${err.message}`);
  }
}

/**
 * Keep the original response bytes as evidence (re-normalization after a
 * config change). Always in the central cache, never inside a run; bounded by
 * count per tool folder.
 */
export function writeRaw({ dir, callId, filename, bytes, retention }) {
  try {
    const rawDir = join(dir, 'raw');
    mkdirSync(rawDir, { recursive: true });
    const name = `${callId}_${safeName(filename, 'response.bin')}`;
    writeFileAtomic(join(rawDir, name), bytes);
    if (retention > 0) pruneRaw(rawDir, retention);
    return join(rawDir, name);
  } catch (err) {
    // Evidence is best-effort: a failed raw write never fails the pull.
    logger.warn(`Line API raw evidence not kept: ${err.message}`, { context: 'LineApi' });
    return null;
  }
}

function pruneRaw(rawDir, retention) {
  const entries = readdirSync(rawDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.tmp-'))
    .map((entry) => ({ name: entry.name, mtime: statSync(join(rawDir, entry.name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  for (const entry of entries.slice(retention)) rmSync(join(rawDir, entry.name), { force: true });
}

function fileSizeTime(path) {
  const stat = statSync(path);
  return { bytes: stat.size, mtime: stat.mtimeMs };
}

function isProtected(file, livePaths) {
  return livePaths.some((live) => file === live || file.startsWith(`${live}/`));
}

/**
 * Group a folder's files into landing units: a primary (`<base>.csv`, or the
 * original file in file mode) plus its sidecars (`<base>.report_context.json`,
 * `<base>.manifest.json`, `<name>.manifest.json`). A unit is removed as a whole.
 */
function groupUnits(files) {
  const units = new Map();
  const orphans = [];
  for (const file of files) {
    // Keyed by the path relative to the cache folder, so two pre-pull bundles
    // holding the same file name stay separate units.
    if (!SIDECAR.test(file.name)) { units.set(file.rel, { primary: file, sidecars: [] }); continue; }
    const stem = file.rel.replace(SIDECAR, '');
    const key = units.has(stem) ? stem : `${stem}.csv`;
    if (units.has(key)) units.get(key).sidecars.push(file);
    else orphans.push(file);
  }
  return { units: [...units.values()], orphans };
}

function scanFolder(folderAbs, folderRel) {
  const files = [];
  let bytes = 0;
  let oldest = null;
  let newest = null;
  let rawCount = 0;
  let rawBytes = 0;
  const take = (abs, rel) => {
    const info = fileSizeTime(abs);
    bytes += info.bytes;
    oldest = oldest === null ? info.mtime : Math.min(oldest, info.mtime);
    newest = newest === null ? info.mtime : Math.max(newest, info.mtime);
    files.push({ name: basename(abs), abs, rel, bytes: info.bytes, mtime: info.mtime });
  };
  for (const entry of readdirSync(folderAbs, { withFileTypes: true })) {
    if (entry.isFile()) { take(join(folderAbs, entry.name), `${folderRel}/${entry.name}`); continue; }
    if (!entry.isDirectory()) continue;
    if (entry.name === 'raw') {
      const rawDir = join(folderAbs, entry.name);
      for (const raw of readdirSync(rawDir, { withFileTypes: true })) {
        if (!raw.isFile()) continue;
        rawCount += 1;
        rawBytes += fileSizeTime(join(rawDir, raw.name)).bytes;
      }
      continue;
    }
    // Pre-pull bundles sit one level down; their files are swept like any other.
    if (BUNDLE_DIR.test(entry.name)) {
      const bundleAbs = join(folderAbs, entry.name);
      for (const inner of readdirSync(bundleAbs, { withFileTypes: true })) {
        if (inner.isFile()) take(join(bundleAbs, inner.name), `${folderRel}/${entry.name}/${inner.name}`);
      }
    }
  }
  return { files, bytes, oldest, newest, rawCount, rawBytes };
}

/** Cache folders under the ingest root that belong to known sources. */
export function listCacheFolders({ dataDir = ingestDataDir(), sourceIds = null } = {}) {
  if (!existsSync(dataDir)) return [];
  const out = [];
  for (const entry of readdirSync(dataDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const match = CACHE_FOLDER.exec(entry.name);
    if (!match) continue;
    if (sourceIds && !sourceIds.has(match[1])) continue;
    out.push({ name: entry.name, abs: join(dataDir, entry.name), rel: projectPath(join(dataDir, entry.name)), source_id: match[1], owner: match[2] });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Usage summary per cache folder. `retentionDays` marks what a sweep would
 * remove today (files older than the horizon and not referenced by a live run).
 */
export function cacheUsage({ dataDir = ingestDataDir(), sourceIds = null, retentionDays = 7, livePaths = [], now = Date.now() } = {}) {
  const live = livePaths.map(normalizeRel);
  const horizon = now - retentionDays * DAY_MS;
  const items = listCacheFolders({ dataDir, sourceIds }).map((folder) => {
    const scan = scanFolder(folder.abs, folder.rel);
    const { units, orphans } = groupUnits(scan.files);
    const staleUnits = units.filter((unit) => retentionDays > 0 && unit.primary.mtime < horizon && !isProtected(unit.primary.rel, live));
    const staleFiles = [...staleUnits.flatMap((unit) => [unit.primary, ...unit.sidecars]), ...orphans];
    return {
      folder: folder.name,
      folder_path: folder.rel,
      source_id: folder.source_id,
      files: scan.files.length,
      bytes: scan.bytes,
      raw_files: scan.rawCount,
      raw_bytes: scan.rawBytes,
      oldest: scan.oldest === null ? null : new Date(scan.oldest).toISOString(),
      newest: scan.newest === null ? null : new Date(scan.newest).toISOString(),
      stale_files: staleFiles.length,
      stale_bytes: staleFiles.reduce((sum, file) => sum + file.bytes, 0),
    };
  });
  return {
    retention_days: retentionDays,
    items,
    total: {
      files: items.reduce((sum, item) => sum + item.files, 0),
      bytes: items.reduce((sum, item) => sum + item.bytes, 0),
      raw_files: items.reduce((sum, item) => sum + item.raw_files, 0),
      raw_bytes: items.reduce((sum, item) => sum + item.raw_bytes, 0),
      stale_files: items.reduce((sum, item) => sum + item.stale_files, 0),
      stale_bytes: items.reduce((sum, item) => sum + item.stale_bytes, 0),
    },
  };
}

/**
 * Sweep the cache:
 *   - landed datasets older than `retentionDays` are removed, unless a LIVE
 *     run still references them (never "any run ever": watch ticks record every
 *     window as a run input, which would keep the cache unbounded);
 *   - `raw/` keeps the newest `rawRetention` originals per folder;
 *   - abandoned temp files are dropped.
 * `retentionDays: null` disables age-based removal; `0` removes everything a
 * live run does not need. `dryRun` reports what would go without touching disk.
 */
export function sweepLineApiCache({
  dataDir = ingestDataDir(), sourceIds = null, retentionDays = 7, rawRetention = 10,
  livePaths = [], now = Date.now(), dryRun = false,
} = {}) {
  const live = livePaths.map(normalizeRel);
  const ageBased = retentionDays !== null && retentionDays !== undefined;
  const horizon = now - Number(retentionDays || 0) * DAY_MS;
  const summary = { scanned_folders: 0, removed_files: 0, removed_bytes: 0, kept_live: 0, raw_removed: 0, tmp_removed: 0, dry_run: dryRun };
  const remove = (file) => {
    if (dryRun) return;
    try { rmSync(file, { force: true }); } catch (err) { logger.warn(`Line API cache sweep: ${err.message}`, { context: 'LineApi' }); }
  };
  for (const folder of listCacheFolders({ dataDir, sourceIds })) {
    summary.scanned_folders += 1;
    const scan = scanFolder(folder.abs, folder.rel);
    for (const file of scan.files) {
      if (!file.name.startsWith('.tmp-')) continue;
      if (now - file.mtime > DAY_MS) { remove(file.abs); summary.tmp_removed += 1; }
    }
    const { units, orphans } = groupUnits(scan.files.filter((file) => !file.name.startsWith('.tmp-')));
    // A sidecar whose dataset is already gone is dropped after one day.
    for (const file of orphans) {
      if (now - file.mtime > DAY_MS) { remove(file.abs); summary.removed_files += 1; summary.removed_bytes += file.bytes; }
    }
    for (const unit of units) {
      const { primary } = unit;
      if (!ageBased || primary.mtime >= horizon) continue;
      if (isProtected(primary.rel, live)) { summary.kept_live += 1; continue; }
      for (const file of [primary, ...unit.sidecars]) { remove(file.abs); summary.removed_files += 1; summary.removed_bytes += file.bytes; }
    }
    if (rawRetention > 0) {
      const rawDir = join(folder.abs, 'raw');
      if (existsSync(rawDir)) {
        const before = readdirSync(rawDir).length;
        if (!dryRun) pruneRaw(rawDir, rawRetention);
        summary.raw_removed += Math.max(0, before - (dryRun ? rawRetention : readdirSync(rawDir).length));
      }
    }
    if (!dryRun && existsSync(folder.abs)) {
      // Drop bundle folders and the cache folder itself once they are empty.
      try {
        for (const entry of readdirSync(folder.abs, { withFileTypes: true })) {
          if (entry.isDirectory() && BUNDLE_DIR.test(entry.name) && readdirSync(join(folder.abs, entry.name)).length === 0) {
            rmSync(join(folder.abs, entry.name), { recursive: true, force: true });
          }
        }
        if (readdirSync(folder.abs).length === 0) rmSync(folder.abs, { recursive: true, force: true });
      } catch { /* another caller may be writing; leave it */ }
    }
  }
  if (summary.removed_files || summary.raw_removed || summary.tmp_removed) {
    logger.info(`Line API cache sweep: removed ${summary.removed_files} file(s), ${summary.removed_bytes} bytes, raw ${summary.raw_removed}, tmp ${summary.tmp_removed}, kept ${summary.kept_live} live-referenced${dryRun ? ' (dry run)' : ''}`, { context: 'LineApi' });
  }
  return summary;
}

/** Best-effort read of a landed manifest (null when absent or unreadable). */
export function readManifest(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

export { DAY_MS };
