// Claude Agent SDK event adapter — the SDK already emits assistant/user
// messages with Anthropic content blocks. This adapter only normalizes and
// validates them so every consumer sees the canonical block vocabulary.
import { normalizeMessage } from './canonical.mjs';

export function adaptClaudeEvent(message, options = {}) {
  if (!message || typeof message !== 'object') return null;
  switch (message.type) {
    case 'assistant':
    case 'user':
      return normalizeMessage(message, { ...options, harness: 'claude' });
    case 'result':
      return {
        type: 'result',
        subtype: message.subtype,
        duration_ms: message.duration_ms,
        num_turns: message.num_turns,
        total_cost_usd: message.total_cost_usd,
        stop_reason: message.stop_reason,
        session_id: message.session_id,
        meta: { harness: 'claude' },
      };
    case 'system':
      return { type: 'system', subtype: message.subtype || 'system', ...message, meta: { harness: 'claude' } };
    case 'stream_event':
      return { type: 'stream_event', event: message.event, meta: { harness: 'claude' } };
    default:
      return message;
  }
}
