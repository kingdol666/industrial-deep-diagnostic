import { existsSync, lstatSync, realpathSync, readdirSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { stmts } from '../db/database.mjs';
import { PROJECT_ROOT, DATA_DIR } from '../engine/claude-client.mjs';
import { isInside } from '../utils/pathGuard.mjs';
import { sceneVisibleToLine, ontologySceneOwners } from './knowledge-promote.service.mjs';
import { entryProfile, readIndex, STORE_DIR } from '../../../../.claude/shared/scripts/ontology_store.mjs';

const denied = () => Object.assign(new Error('产线作业输入必须来自当前作业所有者有权使用的数据目录'), {
  code: 'LINE_INPUT_UNAVAILABLE', status: 404,
});

const candidates = (file) => isAbsolute(file) ? [file] : [join(PROJECT_ROOT, file), join(DATA_DIR, file)];
const storeRoot = () => existsSync(STORE_DIR) ? realpathSync(STORE_DIR) : STORE_DIR;

// Store assets have their own authorization path. Never grant read access to
// the index, a whole store folder or an unregistered file as ordinary data.
export function authorizeOntologySource(run, source, { scene_key: scene, profile = 'diagnosis', auto_scene = false } = {}) {
  if (!source || typeof source !== 'string' || source.startsWith('[')) throw denied();
  try {
    const file = candidates(source).find(existsSync);
    if (!file || !lstatSync(file).isFile()) throw denied();
    const canonical = realpathSync(file);
    const root = storeRoot();
    for (const name of ['schema.json', 'provenance.json']) {
      const sidecar = join(dirname(canonical), name);
      if (existsSync(sidecar) && !lstatSync(sidecar).isFile()) throw denied();
    }
    if (!isInside(root, canonical) && !isInside(STORE_DIR, file)) {
      authorizeBoundInputs({ ...run, data_path: canonical });
      return { source: canonical };
    }
    const entries = readIndex().entries;
    const entry = entries.find((item) => resolve(STORE_DIR, item.path) === resolve(file));
    if (!entry || entry.quality === 'deprecated' || entryProfile(entry) !== profile ||
        (scene && scene !== entry.scene_key) || !sceneVisibleToLine(entry.scene_key, run.line_id, {
          owners: ontologySceneOwners(entries), allowLegacy: !auto_scene,
        })) throw denied();
    const key = entry.scene_key;
    const rel = relative(root, canonical);
    if (!isInside(root, canonical) || !/^[a-z0-9_.-]+$/i.test(key) ||
        rel !== join(key, profile === 'diagnosis' ? '' : profile, `v${entry.version}`, 'ontology.json')) throw denied();
    return { source: canonical, scene_key: key, version: entry.version };
  } catch { throw denied(); }
}

export function authorizeBoundInputs(run) {
  if (!run.line_id || run.harness === 'mock') return;
  if (typeof run.data_path !== 'string') throw denied();
  let stated;
  try { stated = run.data_path.startsWith('[') ? JSON.parse(run.data_path) : [run.data_path]; } catch { throw denied(); }
  if (!Array.isArray(stated) || !stated.length || stated.length > 100) throw denied();
  const roots = stmts.getAllFolders.all().flatMap((folder) => {
    if (Number(folder.owner_user_id) !== Number(run.owner_user_id)) return [];
    try { return [realpathSync(folder.path)]; } catch { return []; }
  });
  let remaining = 10000;
  const ontologyStoreRoot = storeRoot();
  const verify = (path, root) => {
    if (--remaining < 0) throw denied();
    const stat = lstatSync(path);
    const target = realpathSync(path);
    if (stat.isSymbolicLink() || !isInside(root, target) || isInside(ontologyStoreRoot, target)) throw denied();
    if (stat.isDirectory()) {
      for (const child of readdirSync(path)) verify(join(path, child), root);
    } else if (!stat.isFile()) throw denied();
  };
  const check = (file) => {
    if (typeof file !== 'string' || !file) throw denied();
    for (const candidate of candidates(file)) {
      let canonical;
      try { canonical = realpathSync(candidate); } catch (err) {
        if (err.code === 'ENOENT' || err.code === 'ENOTDIR') continue;
        throw denied();
      }
      const root = roots.find((dir) => isInside(dir, canonical));
      if (!root) throw denied();
      try { verify(candidate, root); } catch { throw denied(); }
      return canonical;
    }
    throw denied();
  };
  return stated.map(check);
}
