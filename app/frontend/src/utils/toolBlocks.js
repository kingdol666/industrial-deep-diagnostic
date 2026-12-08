// Tool-block presentation metadata — maps the backend's canonical tool ids
// (`<module>.<tool>`) onto card titles, tones and structured result views.
// Harness-agnostic: claude emits `idd_ontology.ontology_lookup` natively, OMP's
// adapter produces the same id from a reclassified bash command.

export const MODULE_META = {
  idd_ontology: { labelKey: 'messageStream.module_ontology', tone: 'ontology', dot: 'dot-cyan', icon: '◈' },
  idd_memory: { labelKey: 'messageStream.module_memory', tone: 'memory', dot: 'dot-purple', icon: '◉' },
};

export const TOOL_META = {
  'idd_ontology.ontology_overview': {
    titleKey: 'messageStream.toolOntology_overview',
    summaryKey: 'messageStream.summary_ontology_overview',
  },
  'idd_ontology.ontology_lookup': {
    titleKey: 'messageStream.toolOntology_lookup',
    summaryKey: 'messageStream.summary_ontology_lookup',
  },
  'idd_ontology.ontology_impact': {
    titleKey: 'messageStream.toolOntology_impact',
    summaryKey: 'messageStream.summary_ontology_impact',
  },
  'idd_ontology.ontology_diff': {
    titleKey: 'messageStream.toolOntology_diff',
    summaryKey: 'messageStream.summary_ontology_diff',
  },
  'idd_memory.memory_search': {
    titleKey: 'messageStream.toolMemory_search',
    summaryKey: 'messageStream.summary_memory_search',
  },
  'idd_memory.memory_get': {
    titleKey: 'messageStream.toolMemory_get',
    summaryKey: 'messageStream.summary_memory_get',
  },
};

const LEGACY_TOOL_MODULES = {
  memory_search: 'idd_memory',
  memory_get: 'idd_memory',
};

const isLowerToken = (value) => {
  if (!value) return false;
  for (const ch of value) {
    const ok = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
    if (!ok) return false;
  }
  return true;
};

const isToolToken = (value) => {
  if (!value) return false;
  const first = value.charAt(0);
  if (!(first >= 'a' && first <= 'z')) return false;
  for (const ch of value) {
    const ok = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch === '_';
    if (!ok) return false;
  }
  return true;
};

function splitModuleTool(rawName) {
  if (typeof rawName !== 'string' || rawName.length === 0) return null;
  const cleaned = rawName.startsWith('mcp__') ? rawName.slice(5) : rawName;
  if (cleaned.includes('__')) {
    const idx = cleaned.indexOf('__');
    return { moduleId: cleaned.slice(0, idx), toolId: cleaned.slice(idx + 2) };
  }
  if (cleaned.includes('.')) {
    const idx = cleaned.indexOf('.');
    return { moduleId: cleaned.slice(0, idx), toolId: cleaned.slice(idx + 1) };
  }
  if (cleaned.startsWith('idd_')) {
    const rest = cleaned.slice(4);
    const idx = rest.indexOf('_');
    if (idx > 0) {
      const token = rest.slice(0, idx);
      const toolId = rest.slice(idx + 1);
      if (isLowerToken(token) && isToolToken(toolId)) return { moduleId: `idd_${token}`, toolId };
    }
  }
  if (LEGACY_TOOL_MODULES[cleaned]) return { moduleId: LEGACY_TOOL_MODULES[cleaned], toolId: cleaned };
  return null;
}

/**
 * @param {{name?: string, module?: string|null, tool?: string|null}} tool
 * @returns {{moduleId: string|null, toolId: string|null, full: string, titleKey: string|null,
 *   summaryKey: string|null, moduleLabelKey: string|null, tone: string, dot: string, icon: string}}
 */
export function resolveToolMeta(tool = {}) {
  const rawName = typeof tool.name === 'string' ? tool.name : '';
  let moduleId = tool.module || null;
  let toolId = tool.tool || null;
  // Legacy event shapes (older persisted rows) are parsed once here so the
  // card renders identically for claude, omp and historical records.
  if (!moduleId || !toolId) {
    const parts = splitModuleTool(rawName);
    if (parts) {
      moduleId = moduleId || parts.moduleId;
      toolId = toolId || parts.toolId;
    }
  }
  const full = moduleId && toolId ? `${moduleId}.${toolId}` : rawName;
  const meta = TOOL_META[full] || null;
  const moduleMeta = moduleId ? MODULE_META[moduleId] : null;
  return {
    moduleId, toolId, full,
    titleKey: meta?.titleKey ?? null,
    summaryKey: meta?.summaryKey ?? null,
    moduleLabelKey: moduleMeta?.labelKey ?? null,
    tone: moduleMeta?.tone ?? 'default',
    dot: moduleMeta?.dot ?? 'dot-blue',
    icon: moduleMeta?.icon ?? '▸',
  };
}

/** Parse a tool result body when it is a JSON object/array (bounded). */
export function parseToolPayload(text, maxLength = 20000) {
  if (typeof text !== 'string' || text.length === 0 || text.length > maxLength) return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
  try {
    const value = JSON.parse(trimmed);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

const asText = (value, max = 160) => (value == null ? '' : String(value).slice(0, max));
const list = (value) => (Array.isArray(value) ? value : []);

function sourceKindLabel(kind) {
  if (kind === 'local_review') return 'messageStream.memorySource_human';
  if (kind === 'local_observation') return 'messageStream.memorySource_auto';
  if (kind === 'published_asset') return 'messageStream.memorySource_curated';
  return null;
}

/**
 * Reduce a tool payload to rows the card can render without guessing.
 * Rows carry i18n KEY NAMES (not translated strings) so a locale switch
 * re-renders correctly.
 * @returns {{rows: Array<{primary: string, secondary?: string, badge?: string, badgeKey?: string}>,
 *   noteKey?: string|null, noteText?: string|null, json: string|null}}
 */
export function structureToolResult(toolFull, payload) {
  if (!payload || typeof payload !== 'object') return { rows: [], json: null };
  const rows = [];
  let noteKey = null;
  let noteText = null;

  if (toolFull === 'idd_ontology.ontology_lookup') {
    if (payload.available === false) {
      noteKey = payload.reason === 'no_ontology_asset' ? 'resultNoOntology' : null;
      if (!noteKey) noteText = asText(payload.reason);
    } else {
      for (const node of list(payload.nodes)) {
        rows.push({
          primary: asText(node.id),
          secondary: [node.unit ? `[${node.unit}]` : '', asText(node.role), asText(node.physical_meaning)]
            .filter(Boolean).join(' · '),
        });
      }
      if (rows.length === 0) noteKey = 'resultNoMatch';
    }
  } else if (toolFull === 'idd_ontology.ontology_impact') {
    if (payload.found === false) noteKey = 'resultNodeNotFound';
    else {
      for (const level of list(payload.levels)) {
        for (const node of list(level.nodes)) {
          rows.push({
            primary: asText(node.id),
            secondary: `d${level.depth} · ${asText(node.via)}`,
            badge: node.type ? asText(node.type, 24) : null,
          });
        }
      }
      if (rows.length === 0) noteKey = 'resultNoChain';
    }
  } else if (toolFull === 'idd_ontology.ontology_overview') {
    if (payload.available === false) noteKey = 'resultNoOntology';
    else {
      for (const entry of Object.entries(payload.buckets || {})) {
        const bucket = entry[0];
        const count = entry[1];
        if (!count) continue;
        rows.push({ primary: bucket, secondary: String(count) });
      }
    }
  } else if (toolFull === 'idd_ontology.ontology_diff') {
    if (payload.available === false) noteText = asText(payload.reason);
    else if (payload.diff && typeof payload.diff === 'object') {
      for (const entry of Object.entries(payload.diff)) {
        const key = entry[0];
        const value = entry[1];
        const count = Array.isArray(value) ? value.length : (value && typeof value === 'object' ? Object.keys(value).length : null);
        if (count) rows.push({ primary: key, secondary: String(count) });
      }
    }
  } else if (toolFull === 'idd_memory.memory_search') {
    for (const item of list(payload.items)) {
      rows.push({
        primary: asText(item.title || item.ref_id),
        secondary: asText(item.excerpt || item.applicability, 180),
        sourceKey: sourceKindLabel(item.source_kind),
        badgeKey: 'messageStream.memoryEvidence',
      });
    }
    if (rows.length === 0) noteKey = 'resultEmptyMemory';
  } else if (toolFull === 'idd_memory.memory_get') {
    const item = payload.item;
    if (item) {
      rows.push({
        primary: asText(item.title || item.ref_id),
        secondary: asText(item.detail || item.excerpt || item.applicability, 400),
        badgeKey: 'messageStream.memoryEvidence',
      });
    }
  }

  let json = null;
  if (rows.length === 0 && !noteKey && !noteText) {
    try { json = JSON.stringify(payload, null, 2).slice(0, 6000); } catch { json = null; }
  }
  return { rows: rows.slice(0, 20), noteKey, noteText, json };
}

/** Pretty-print any expanded payload for the raw view (bounded). */
export function prettyPayload(payload) {
  if (payload == null) return '';
  try { return JSON.stringify(payload, null, 2).slice(0, 12000); } catch { return String(payload).slice(0, 12000); }
}
