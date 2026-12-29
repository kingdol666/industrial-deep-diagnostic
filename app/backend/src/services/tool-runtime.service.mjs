// Tool runtime — builds one registry per execution attempt and mounts it on
// the harness's native transport.
//
//   claude : in-process SDK MCP servers (real tool_use blocks)
//   omp    : one loopback Streamable-HTTP MCP broker per module (the model runs
//            `mcp__idd_<module>_<tool>` through bash; the OMP adapter turns that
//            bash block back into a semantic tool_use block)
//   others : untouched — codex/opencode keep their memory-only transport
//
// Availability is decided here, never by the model:
//   - ontology reads: every native-tool run, including resumes
//   - line memory     : only when knowledge-runtime.preflight issued an actor
//                       (line-bound + knowledgePolicy on_demand + trusted runtime;
//                        a resume re-runs that preflight before binding)
//   - line data       : whenever the run is line-bound and its owner still has
//                       `run` rights on that line — independent of the memory policy
//   - external modules: config.tools.modules_dir, validated at load
import { config, PROJECT_ROOT } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import * as ontologyService from './ontology.service.mjs';
import { createKnowledgeHandlers } from './knowledge-runtime.service.mjs';
import { createKnowledgeModule } from '../tools/modules/knowledge.mjs';
import { createOntologyModule } from '../tools/modules/ontology.mjs';
import { createLineDataModule } from '../tools/modules/line-data.mjs';
import { createToolRegistry } from '../tools/registry.mjs';
import { createToolMcpServer } from '../tools/server.mjs';
import { loadExternalToolModules } from '../tools/load.mjs';
import { openToolHttp } from '../engine/memory-http.mjs';
import { resolveRunDir, findLineRunDir } from './artifact-manifest.service.mjs';
import { sceneVisibleToLine } from './knowledge-promote.service.mjs';

export const NATIVE_TOOL_HARNESSES = new Set(['claude', 'omp']);

export function resolveToolSceneKey(run, ontologyMeta = null) {
  if (ontologyMeta?.scene_key) return ontologyMeta.scene_key;
  try { return ontologyService.deriveSceneKey(run?.scene_name || run?.name || ''); } catch { return null; }
}

/**
 * @param {{ run: object, actor: object|null, active: () => boolean,
 *           sceneKey?: string|null, runDir?: string|null }} params
 * @returns {Promise<null|{
 *   mode: 'claude-inprocess'|'omp-mcp-http', registry: object, catalog: string,
 *   toolNames: Set<string>, servers?: Array, transports?: Array, close: () => Promise<void>,
 * }>}
 */
export async function bindToolRuntime({ run, actor = null, lineActor = null, active = () => true, sceneKey = null, runDir = null }) {
  if (!run || !NATIVE_TOOL_HARNESSES.has(run.harness)) return null;

  const resolvedScene = sceneKey ?? resolveToolSceneKey(run);
  const resolvedDir = runDir ?? resolveRunDir(PROJECT_ROOT, run.workspace_path);
  // Specialist skills create `<ts>_iddline_<runId>` themselves, after this
  // attempt is bound. Resolve lazily per tool call so a run that starts with
  // no workspace_path can still read the ontology it produces.
  const resolveAttemptDir = () => resolvedDir
    || findLineRunDir(PROJECT_ROOT, run, config.data?.workspace_dir || 'workspace/diagnostic-runs');
  const modules = [createOntologyModule({
    ontologyService,
    sceneVisibleToLine: (key, lineId) => sceneVisibleToLine(key, lineId, { allowLegacy: Boolean(sceneKey) }),
  })];
  if (actor) modules.push(createKnowledgeModule(createKnowledgeHandlers(run, actor, active)));
  // Line-data self-fetch (claude/omp only): named sources for the run's line.
  // Authorization is the run's line binding, NOT the memory policy — a run with
  // knowledge disabled must still be able to pull its own line's window.
  modules.push(createLineDataModule({ run, actor: lineActor, active, resolveRunDir: resolveAttemptDir }));

  const external = await loadExternalToolModules(config.tools?.modules_dir);
  if (external.length) modules.push(...external);

  const registry = createToolRegistry(modules);
  const ctx = {
    run, actor, sceneKey: resolvedScene, runDir: resolvedDir, resolveRunDir: resolveAttemptDir,
  };
  const catalog = registry.catalog(ctx);
  const descriptors = registry.servers(ctx);

  if (run.harness === 'claude') {
    const servers = descriptors.map((descriptor) => ({
      name: descriptor.name,
      server: createToolMcpServer(descriptor),
    }));
    return {
      mode: 'claude-inprocess', registry, catalog, toolNames: registry.fullNames, servers,
      async close() { /* SDK servers are request-scoped; nothing to reap */ },
    };
  }

  // OMP: one loopback broker per module. A failure closes the brokers already
  // opened so an unattempted run never leaves a listening socket behind.
  const brokers = [];
  try {
    for (const descriptor of descriptors) {
      const broker = await openToolHttp(() => createToolMcpServer(descriptor));
      brokers.push({ name: descriptor.name, url: broker.url, token: broker.token, close: broker.close });
    }
  } catch (err) {
    await Promise.allSettled(brokers.map((broker) => broker.close()));
    throw err;
  }

  return {
    mode: 'omp-mcp-http', registry, catalog, toolNames: registry.fullNames,
    transports: brokers,
    async close() {
      const results = await Promise.allSettled(brokers.map((broker) => broker.close()));
      const failed = results.filter((result) => result.status === 'rejected');
      if (failed.length) logger.warn(`Tool broker close failed (${failed.length})`, { context: 'Tools', runId: run.run_id });
    },
  };
}

/** Catalog-only view (used when a non-native harness still needs the prompt). */
export function describeToolRuntime(runtime) {
  if (!runtime) return '';
  return runtime.catalog || '';
}
