import { createToolMcpServer } from '../tools/server.mjs';
import { createKnowledgeModule } from '../tools/modules/knowledge.mjs';
import { createToolRegistry } from '../tools/registry.mjs';

export const MEMORY_SERVER_NAME = 'idd_memory';

/**
 * The idd_memory MCP server (backward-compatible entry point).
 * The implementation lives in the tool-module registry so the same definition
 * feeds the Claude in-process server, the OMP HTTP broker and the prompt
 * catalog. The host supplies run-scoped callbacks; the model cannot widen them.
 */
export function createMemoryToolServer({ search, get }) {
  const registry = createToolRegistry([createKnowledgeModule({ search, get })]);
  const [descriptor] = registry.servers({});
  return createToolMcpServer(descriptor);
}
