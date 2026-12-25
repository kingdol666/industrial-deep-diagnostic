// One MCP server builder for every transport.
//
// The Claude Agent SDK consumes the server in-process (`createSdkMcpServer`);
// the OMP broker mounts the exact same server behind a loopback Streamable
// HTTP endpoint (memory-http.mjs). Keeping one builder means a tool module can
// never behave differently per harness.
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

const SAFE_ERROR_CODES = new Set([
  'KNOWLEDGE_BUDGET_EXCEEDED', 'KNOWLEDGE_DISABLED', 'KNOWLEDGE_ITEM_NOT_FOUND',
  'KNOWLEDGE_SOURCE_UNAVAILABLE', 'KNOWLEDGE_QUERY_INVALID', 'RUN_NOT_FOUND',
  'LINE_NOT_FOUND', 'LINE_FORBIDDEN', 'ONTOLOGY_NOT_FOUND', 'ONTOLOGY_FILE_MISSING',
  'ONTOLOGY_UNAVAILABLE', 'TOOL_INPUT_INVALID', 'TOOL_NOT_AVAILABLE',
  // Memory-proposal typed errors (2026-12-12 live round #40b): all raised by
  // memory-proposal.service `fail()` with model-safe user-facing messages. The
  // module fallbackError masked a workspace-prefixed evidence_refs rejection as
  // a bare KNOWLEDGE_UNAVAILABLE, so the agent could not self-correct across
  // three retries. These codes carry the actionable message instead.
  'MEMORY_LINE_REQUIRED', 'MEMORY_PROPOSAL_INVALID', 'MEMORY_EVIDENCE_INVALID',
  'MEMORY_RUN_DIR_UNAVAILABLE', 'MEMORY_PROPOSAL_LIMIT', 'MEMORY_PROPOSAL_DUPLICATE',
]);

const reply = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });

function publicError(err, toolDef = {}) {
  // Unexpected errors never carry their message across the tool boundary —
  // internal paths, SQL or provider detail must not reach the model.
  if (SAFE_ERROR_CODES.has(err?.code)) return reply({ code: err.code, message: String(err.message || err.code) });
  // A module may declare its own typed-error family (the line-API catalog):
  // those carry the self-correction hint, with `ok:false` as the failure signal.
  if (typeof toolDef.safeErrorCodes?.test === 'function' && toolDef.safeErrorCodes.test(String(err?.code || ''))) {
    return reply({
      ok: false,
      code: err.code,
      message: String(err.message || err.code),
      retryable: err.retryable === true,
      ...(err.hint ? { hint: err.hint } : {}),
      ...(err.details ? { details: err.details } : {}),
    });
  }
  const fallback = toolDef.fallbackError || 'TOOL_UNAVAILABLE';
  return reply(fallback === 'TOOL_UNAVAILABLE'
    ? { code: fallback, message: '工具暂不可用；请基于本次数据继续。' }
    : { code: fallback });
}

async function runTool(toolDef, args, ctx) {
  try {
    const input = z.object(toolDef.input).parse(args ?? {});
    return reply(await toolDef.handler(input, ctx));
  } catch (err) {
    const result = publicError(err, toolDef);
    result.isError = true;
    return result;
  }
}

/**
 * @param {{ name: string, version?: string, tools: Array<object>, ctx: any }} spec
 * @returns SDK MCP server configuration ({ type:'sdk', name, instance })
 */
export function createToolMcpServer({ name, version = '1.0.0', tools, ctx }) {
  if (!/^idd_[a-z0-9]+$/.test(String(name || ''))) {
    throw Object.assign(new Error(`invalid MCP server name: ${String(name)}`), { code: 'TOOL_MODULE_INVALID' });
  }
  return createSdkMcpServer({
    name,
    version,
    tools: tools.map((toolDef) => tool(
      toolDef.name,
      toolDef.description,
      toolDef.input,
      (args) => runTool(toolDef, args, ctx),
      { annotations: toolDef.readOnly ? { readOnlyHint: true, destructiveHint: false, openWorldHint: false } : undefined },
    )),
  });
}
