// Built-in ontology tools — read-only projections of the run's ontology.
//
// Source order is intentional: the CURRENT run directory first (the ontology
// just built or reused in this run), then the store's latest published version
// for the resolved scene. The scene key is host-resolved from the run; the
// model can never point the tool at another scene.
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import { z } from 'zod';
import { defineToolModule } from '../define.mjs';

export const ONTOLOGY_BUCKETS = Object.freeze([
  'inspection_signals', 'process_parameters', 'control_variables', 'events', 'metadata_columns',
]);

const MAX_NODES = 40;

function notAvailable(reason, hint) {
  return { available: false, reason, ...(hint ? { hint } : {}) };
}

function readJson(path) {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8'));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/** Compact, model-facing view of an ontology (no graph/metric internals). */
export function ontologyView(ontology) {
  if (!ontology || typeof ontology !== 'object') return null;
  const nodes = [];
  const buckets = {};
  for (const bucket of ONTOLOGY_BUCKETS) {
    const list = Array.isArray(ontology.signals?.[bucket]) ? ontology.signals[bucket] : [];
    buckets[bucket] = list.length;
    for (const sig of list) {
      if (!sig) continue;
      const id = String(sig.column || sig.name || '').trim();
      if (!id) continue;
      nodes.push({
        id,
        bucket,
        name: sig.name ?? null,
        unit: sig.unit ?? null,
        role: sig.role ?? null,
        physical_meaning: sig.physical_meaning ?? null,
        governing_law: sig.governing_law ?? null,
        normal_range: sig.normal_range ?? null,
        target: sig.target ?? null,
        setpoint: sig.setpoint ?? null,
        confidence: sig.physical_meaning_confidence ?? null,
      });
    }
  }
  const relationships = Array.isArray(ontology.relationships) ? ontology.relationships : [];
  return {
    scene: {
      name: ontology.scene?.name ?? null,
      process_type: ontology.scene?.process_type ?? null,
      production_goal: ontology.scene?.production_goal ?? null,
      objectives: ontology.scene?.objectives ?? [],
    },
    ontology_version: ontology.ontology_version ?? null,
    built_at: ontology.built_at ?? ontology.generated_at ?? null,
    buckets,
    node_count: nodes.length,
    relationship_count: relationships.length,
    nodes,
    relationships: relationships.map((r) => ({ from: r.from, to: r.to, type: r.type ?? 'unspecified', relation: r.relation ?? null })),
  };
}

/** Resolve the ontology visible to this run: run dir first, then store latest. */
export function loadOntologyForRun(ctx) {
  // `resolveRunDir` is the lazy variant: specialist skills create the run
  // directory after the attempt binds (workspace_path stays null).
  const runDir = ctx?.runDir
    || (typeof ctx?.resolveRunDir === 'function' ? ctx.resolveRunDir() : null);
  if (runDir) {
    const runOntologyPath = join(runDir, '01_ontology', 'ontology.json');
    if (existsSync(runOntologyPath)) {
      const ontology = readJson(runOntologyPath);
      if (ontology) return { source: 'run_dir', path: runOntologyPath, version: ontology.ontology_version ?? null, ontology };
    }
  }
  const sceneKey = ctx?.sceneKey;
  if (!sceneKey) return null;
  // Imported lazily: the console service pulls the store + config, not needed
  // for runs without an ontology module.
  const service = ctx.ontologyService;
  if (!service) return null;
  // Line isolation: a scene owned by another production line never resolves
  // via the store fallback (unowned legacy scenes stay visible). The check is
  // injected by tool-runtime (host-bound), keeping this module DB-free.
  if (typeof ctx.sceneVisibleToLine === 'function'
      && !ctx.sceneVisibleToLine(sceneKey, ctx?.run?.line_id ?? null)) {
    return null;
  }
  let latest = null;
  try {
    const assets = service.listAssets({ scene: sceneKey }).assets || [];
    latest = assets[0]?.latest_version ?? null;
  } catch {
    latest = null;
  }
  if (!latest) return null;
  try {
    const asset = service.getAsset(sceneKey, latest, { withGraph: false, withMetrics: false });
    return { source: 'store', sceneKey, version: latest, absolutePath: asset.absolute_path, ontology: asset.ontology };
  } catch {
    return null;
  }
}

const matchText = (node, needle) => [
  node.id, node.name, node.unit, node.role, node.physical_meaning, node.governing_law,
].filter(Boolean).join(' ').toLowerCase().includes(needle);

export function createOntologyModule({ ontologyService = null, sceneVisibleToLine = null } = {}) {
  const ctxBase = { ontologyService, sceneVisibleToLine };

  return defineToolModule({
    id: 'idd_ontology',
    title: '本体检索 (ontology)',
    description: 'Read-only access to the ontology built for this run (run-directory asset first, then the latest published store version for the run\'s scene). Use it to confirm parameter units, roles, physical meaning and causal relationships instead of guessing.',
    tools: [
      {
        name: 'ontology_overview',
        title: 'Ontology overview',
        description: 'Summarize this run\'s ontology: scene, version, node/relationship counts and which signal buckets exist. Call this before ontology_lookup when you need orientation.',
        input: {},
        inputHint: 'no arguments',
        handler: (_input, ctx) => {
          const loaded = loadOntologyForRun({ ...ctxBase, ...ctx });
          if (!loaded) return notAvailable('no_ontology_asset', 'Run the ontology stage first, or continue with declared units only.');
          const view = ontologyView(loaded.ontology);
          return {
            available: true, source: loaded.source,
            ...(loaded.sceneKey ? { scene_key: loaded.sceneKey } : {}),
            version: loaded.version,
            scene: view.scene,
            buckets: view.buckets,
            node_count: view.node_count,
            relationship_count: view.relationship_count,
          };
        },
      },
      {
        name: 'ontology_lookup',
        title: 'Lookup ontology nodes',
        description: 'Find ontology nodes (signals, parameters, events, metadata) by id/name/unit/role/physical meaning substring. Returns compact nodes with unit, role and declared physical meaning. Use exact ids from this result in ontology_impact.',
        input: {
          query: z.string().trim().min(1).max(120).describe('Substring to match (case-insensitive), e.g. a column name, unit or physical meaning'),
          limit: z.number().int().min(1).max(MAX_NODES).optional().describe('Maximum matches (default 10)'),
        },
        inputHint: 'query: string, limit?: number',
        handler: ({ query, limit }, ctx) => {
          const loaded = loadOntologyForRun({ ...ctxBase, ...ctx });
          if (!loaded) return notAvailable('no_ontology_asset', 'Run the ontology stage first.');
          const view = ontologyView(loaded.ontology);
          const needle = String(query).toLowerCase();
          const matches = view.nodes.filter((node) => matchText(node, needle));
          return {
            available: true, source: loaded.source, version: loaded.version,
            total_matches: matches.length,
            nodes: matches.slice(0, limit ?? 10),
            ...(matches.length > (limit ?? 10) ? { truncated: true, hint: 'Narrow the query or raise limit (max 40).' } : {}),
            ...(matches.length === 0 ? { hint: 'No node matched. Try a column name or unit, or call ontology_overview.' } : {}),
          };
        },
      },
      {
        name: 'ontology_impact',
        title: 'Ontology impact chain',
        description: 'Walk the declared causal relationships from a node id, downstream (what this parameter affects) or upstream (what drives it). Returns depth-ordered nodes with the edge that reached them.',
        input: {
          node_id: z.string().trim().min(1).max(120).describe('Exact node id returned by ontology_lookup'),
          direction: z.enum(['downstream', 'upstream']).optional().describe('Traversal direction (default downstream)'),
          max_depth: z.number().int().min(1).max(8).optional().describe('Maximum depth (default 4)'),
        },
        inputHint: 'node_id: string, direction?: downstream|upstream, max_depth?: number',
        handler: ({ node_id, direction, max_depth }, ctx) => {
          const loaded = loadOntologyForRun({ ...ctxBase, ...ctx });
          if (!loaded) return notAvailable('no_ontology_asset', 'Run the ontology stage first.');
          const view = ontologyView(loaded.ontology);
          if (!view.nodes.some((node) => node.id === node_id)) {
            return { available: true, found: false, reason: 'node_not_found', node_id, hint: 'Call ontology_lookup for the exact id.' };
          }
          const service = ontologyService;
          const impact = service
            ? service.impactAnalysis(loaded.ontology, node_id, { direction: direction || 'downstream', maxDepth: max_depth || 4 })
            : { root: node_id, direction: direction || 'downstream', levels: [], reachable: 0 };
          let emitted = 0;
          const levels = impact.levels.map((level) => ({
            depth: level.depth,
            nodes: level.nodes.slice(0, Math.max(0, MAX_NODES - emitted)).map((n) => ({ id: n.id, via: n.via, type: n.type })),
          })).filter((level) => {
            emitted += level.nodes.length;
            return level.nodes.length > 0;
          });
          return {
            available: true, source: loaded.source, version: loaded.version,
            root: impact.root, direction: impact.direction,
            reachable: impact.reachable, levels,
          };
        },
      },
      {
        name: 'ontology_diff',
        title: 'Ontology version diff',
        description: 'Compare two published versions of this scene\'s ontology (defaults: latest vs previous). Use it in extend/reuse mode to see what changed before trusting stale semantics.',
        input: {
          from_version: z.number().int().positive().optional().describe('Base version (default latest-1)'),
          to_version: z.number().int().positive().optional().describe('Target version (default latest)'),
        },
        inputHint: 'from_version?: number, to_version?: number',
        handler: ({ from_version, to_version }, ctx) => {
          const sceneKey = ctx?.sceneKey;
          const service = ontologyService;
          if (!sceneKey || !service || (sceneVisibleToLine && !sceneVisibleToLine(sceneKey, ctx?.run?.line_id ?? null))) {
            return notAvailable('no_scene_key', 'This run has no ontology store scene.');
          }
          let versions = [];
          try {
            versions = (service.listAssets({ scene: sceneKey }).assets?.[0]?.versions || []).map((v) => v.version).sort((a, b) => b - a);
          } catch {
            versions = [];
          }
          if (versions.length < 2) return { available: false, reason: 'fewer_than_two_versions', scene_key: sceneKey, versions };
          const to = to_version ?? versions[0];
          const from = from_version ?? versions.find((v) => v < to) ?? null;
          if (!from) return { available: false, reason: 'no_base_version', scene_key: sceneKey, versions };
          try {
            const result = service.diffVersions(sceneKey, from, to);
            return { available: true, ...result };
          } catch (err) {
            return { available: false, reason: err.code || 'diff_failed', message: String(err.message || err) };
          }
        },
      },
    ],
  });
}
