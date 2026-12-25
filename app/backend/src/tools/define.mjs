// Tool-module contract — the developer-facing extension point.
//
// A module groups related tools under one MCP server name (`idd_<token>`).
// The same definition feeds:
//   - the Claude in-process SDK MCP server (native tool_use blocks)
//   - the OMP loopback HTTP MCP broker (mcp__idd_<module>_<tool> commands)
//   - the system-prompt catalog both harnesses receive
//   - the frontend block renderer (module/tool ids)
//
// Authoring rules:
//   - `input` is a zod raw shape ({ key: z.string() }), matching the MCP SDK.
//   - `handler(input, ctx)` returns JSON-serializable data. `ctx` is host-bound
//     (run, actor, scene); the model can never supply or override it.
//   - Mark private data `sensitive: true` — the event stream then redacts the
//     input and result bodies while keeping the call visible for audit.
//   - `safeErrorCodes` (RegExp, or an array of exact codes): typed errors of
//     this module whose message, retryable flag and hint are model-safe. They
//     cross the tool boundary as `{ ok:false, code, message, retryable, hint }`
//     so the agent can self-correct; everything else is redacted to
//     `fallbackError`.
import { z } from 'zod';

export const TOOL_MODULE_CONTRACT = 'idd-tool-module/1.0';

const MODULE_ID = /^idd_[a-z0-9]+$/;
const TOOL_NAME = /^[a-z][a-z0-9_]*$/;
const MAX_DESCRIPTION = 600;

function fail(message) {
  const err = new Error(`invalid tool module: ${message}`);
  err.code = 'TOOL_MODULE_INVALID';
  throw err;
}

const isZodType = (value) => Boolean(value) && typeof value === 'object' && typeof value.safeParse === 'function';

/** Module-declared typed-error codes → one stateless matcher. */
function normalizeSafeErrorCodes(id, value) {
  if (value === undefined || value === null) return null;
  if (value instanceof RegExp) {
    if (value.global || value.sticky) fail(`${id}: safeErrorCodes must not use the g/y flags`);
    return value;
  }
  if (Array.isArray(value) && value.every((code) => typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code))) {
    return new RegExp(`^(?:${value.join('|')})$`);
  }
  return fail(`${id}: safeErrorCodes must be a RegExp or an array of error code tokens`);
}

/**
 * @param {{
 *   id: string, title: string, description: string,
 *   tools: Array<{
 *     name: string, title?: string, description: string,
 *     input: Record<string, import('zod').ZodTypeAny>,
 *     inputHint?: string, sensitive?: boolean, readOnly?: boolean,
 *     handler: (input: any, ctx: any) => any,
 *   }>,
 *   prompt?: (ctx: any) => string,
 *   safeErrorCodes?: RegExp | string[],
 * }} spec
 */
export function defineToolModule(spec) {
  if (!spec || typeof spec !== 'object') fail('module must be an object');
  const { id, title, description, tools, prompt } = spec;
  const fallbackError = spec.fallbackError ? String(spec.fallbackError) : 'TOOL_UNAVAILABLE';
  if (!/^[A-Z][A-Z0-9_]*$/.test(fallbackError)) fail(`${id}: fallbackError must be an error code token`);
  if (!MODULE_ID.test(String(id || ''))) fail(`module id must match idd_[a-z0-9]+ (got ${String(id)})`);
  if (!String(title || '').trim()) fail(`${id}: title is required`);
  if (!String(description || '').trim()) fail(`${id}: description is required`);
  if (prompt !== undefined && typeof prompt !== 'function') fail(`${id}: prompt must be a function`);
  if (!Array.isArray(tools) || tools.length === 0) fail(`${id}: at least one tool is required`);
  const safeErrorCodes = normalizeSafeErrorCodes(id, spec.safeErrorCodes);

  const seen = new Set();
  const normalized = tools.map((toolDef) => {
    if (!toolDef || typeof toolDef !== 'object') fail(`${id}: tool must be an object`);
    const name = String(toolDef.name || '');
    if (!TOOL_NAME.test(name)) fail(`${id}: tool name must match ${TOOL_NAME} (got ${name})`);
    if (seen.has(name)) fail(`${id}: duplicate tool ${name}`);
    seen.add(name);
    const desc = String(toolDef.description || '').trim();
    if (!desc) fail(`${id}.${name}: description is required`);
    if (desc.length > MAX_DESCRIPTION) fail(`${id}.${name}: description exceeds ${MAX_DESCRIPTION} chars`);
    if (!toolDef.input || typeof toolDef.input !== 'object' || Array.isArray(toolDef.input)) {
      fail(`${id}.${name}: input must be a zod raw shape object`);
    }
    for (const [key, value] of Object.entries(toolDef.input)) {
      if (!isZodType(value)) fail(`${id}.${name}: input.${key} is not a zod schema`);
    }
    try { z.object(toolDef.input); } catch (err) { fail(`${id}.${name}: input shape rejected by zod (${err.message})`); }
    if (typeof toolDef.handler !== 'function') fail(`${id}.${name}: handler is required`);
    return Object.freeze({
      name,
      title: String(toolDef.title || name),
      description: desc,
      input: Object.freeze({ ...toolDef.input }),
      inputHint: toolDef.inputHint ? String(toolDef.inputHint) : Object.keys(toolDef.input).join(', '),
      sensitive: toolDef.sensitive === true,
      readOnly: toolDef.readOnly !== false,
      handler: toolDef.handler,
    });
  });

  return Object.freeze({
    contract: TOOL_MODULE_CONTRACT,
    id,
    title: String(title),
    description: String(description),
    fallbackError,
    safeErrorCodes,
    tools: Object.freeze(normalized),
    prompt,
  });
}
