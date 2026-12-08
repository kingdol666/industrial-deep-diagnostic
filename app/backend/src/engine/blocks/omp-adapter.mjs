// OMP RPC event adapter — converts OMP's message/tool events into the canonical
// block vocabulary and reclassifies its MCP "tool commands" (bash-invoked) into
// semantic tool calls.
import {
  assistantMessage, normalizeContent, textBlock, toolResultBlock, toolUseBlock,
} from './canonical.mjs';

/**
 * @param {object} message OMP `message_end` message ({role, content, ...})
 * @param {{toolNames?: Set<string>|null}} [options]
 *   toolNames holds `<module>.<tool>` pairs registered for this attempt. When
 *   provided, only those commands are reclassified; when omitted, any `mcp__idd_*`
 *   command is eligible.
 * @returns {{message: object, toolCalls: Array<{id:string,name:string}>}|null}
 */
export function adaptOmpAssistantMessage(message, options = {}) {
  if (!message || message.role !== 'assistant') return null;
  const raw = [];
  for (const block of message.content || []) {
    if (block?.type === 'text') {
      if (block.text && String(block.text).trim()) raw.push({ type: 'text', text: block.text });
    } else if (block?.type === 'thinking') {
      raw.push({ type: 'thinking', thinking: block.thinking || '' });
    } else if (block?.type === 'toolCall') {
      let input = block.arguments;
      if (typeof input === 'string') {
        try { input = JSON.parse(input); } catch { input = { raw: input }; }
      }
      raw.push({ type: 'tool_use', id: block.id, name: block.name, input: input || {} });
    }
  }
  if (raw.length === 0) return null;
  const content = normalizeContent(raw, { harness: 'omp', toolNames: options.toolNames ?? null });
  if (content.length === 0) return null;
  const toolCalls = content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name }));
  return { message: assistantMessage(content, { harness: 'omp' }), toolCalls };
}

/** Convert an OMP toolResult message (or tool_execution_end result) to a canonical block. */
export function adaptOmpToolResult({ toolCallId, content, isError }) {
  const text = Array.isArray(content)
    ? content.map((part) => (typeof part === 'string' ? part : part?.text || '')).join('\n')
    : (typeof content === 'string' ? content : '');
  return toolResultBlock({ toolUseId: toolCallId, content: text, isError: isError === true });
}

export { assistantMessage, textBlock, toolUseBlock };
