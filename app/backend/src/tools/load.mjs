// External tool-module discovery (developer extension point).
//
// Built-in modules live beside this file under `modules/` and are imported
// explicitly by tool-runtime.service.mjs. A deployment can point
// `config.tools.modules_dir` at another directory; every `*.mjs` file whose
// default export is a defined tool module is registered. Files starting with
// `_` or `.` are skipped (see `modules/_template.mjs`).
import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { config, PROJECT_ROOT } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import { TOOL_MODULE_CONTRACT } from './define.mjs';

export function externalToolModuleDir() {
  const configured = config.tools?.modules_dir;
  if (!configured) return null;
  return isAbsolute(configured) ? configured : join(PROJECT_ROOT, configured);
}

// The explicit `dir` argument may be the raw config value (relative). Resolve
// it against the project root exactly like externalToolModuleDir() does — a
// relative value used as a process-cwd path silently found nothing.
function resolveModuleDir(dir) {
  if (!dir) return null;
  return isAbsolute(dir) ? dir : join(PROJECT_ROOT, dir);
}

export async function loadExternalToolModules(dir = externalToolModuleDir()) {
  const resolved = resolveModuleDir(dir);
  if (!resolved) return [];
  if (!existsSync(resolved)) {
    logger.warn(`Tool module directory not found: ${resolved}`, { context: 'Tools' });
    return [];
  }
  const modules = [];
  let entries;
  try { entries = readdirSync(resolved).sort(); } catch (err) {
    logger.warn(`Tool module directory unreadable: ${resolved} (${err.message})`, { context: 'Tools' });
    return [];
  }
  for (const file of entries) {
    if (!file.endsWith('.mjs') || file.startsWith('_') || file.startsWith('.')) continue;
    try {
      const imported = await import(pathToFileURL(join(resolved, file)).href);
      const mod = imported.default;
      if (!mod || mod.contract !== TOOL_MODULE_CONTRACT) {
        logger.warn(`Tool module skipped (no defineToolModule default export): ${file}`, { context: 'Tools' });
        continue;
      }
      modules.push(mod);
      logger.info(`Tool module loaded: ${mod.id} (${mod.tools.length} tools) from ${file}`, { context: 'Tools' });
    } catch (err) {
      // A broken third-party module must not take the whole run down.
      logger.warn(`Tool module skipped (load failed): ${file} — ${err.message}`, { context: 'Tools' });
    }
  }
  return modules;
}
