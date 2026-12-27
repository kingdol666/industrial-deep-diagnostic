// Canonical message-block protocol — one shape every harness adapter emits.
//
// The pipeline consumes assistant/user messages from very different transports
// (Claude Agent SDK events, OMP RPC JSON lines, ACP/one-shot readers). Before
// this module each engine client produced its own near-Claude shape and every
// consumer re-guessed names and payloads. Here the harness-specific quirks are
// folded into one validated block vocabulary:
//
//   text            { text }
//   thinking        { thinking, signature? }
//   redacted_thinking { data }
//   tool_use        { id, name, module, tool, input, transport, command? }
//   tool_result     { tool_use_id, content:[{type:'text',text}], text, is_error, summary? }
//   image           { source:{ type:'base64'|'url', media_type?, data?|url? } }
//
// `module`/`tool` are resolved from the harness tool name:
//   claude in-process MCP : mcp__idd_ontology__ontology_lookup
//   OMP MCP command       : mcp__idd_ontology_ontology_lookup
//   OpenCode/Codex        : idd_ontology_ontology_lookup / idd_ontology.ontology_lookup
// A module id is always a single snake token prefixed `idd_`, so the split is
// unambiguous. `transport` records HOW the call reached the tool:
//   mcp-native  the harness emitted a real tool call
//   mcp-cli     OMP (19.4) surfaced the MCP tool as a shell command; the block
//               was reclassified from its `bash` tool call

export const CANONICAL_VERSION = 'idd-blocks/1.0';

export const BLOCK_TYPES = Object.freeze([
  'text', 'thinking', 'redacted_thinking', 'tool_use', 'tool_result', 'image',
]);

const MODULE_TOKEN = /^idd_[a-z0-9]+$/;
const TOOL_TOKEN = /^[a-z][a-z0-9_]*$/;
const RESERVED_TOOL_NAMES = new Set(['bash', 'read', 'write', 'edit', 'glob', 'grep', 'eval', 'task', 'wait', 'todo', 'web_search', 'skill', 'agent', 'askuserquestion']);

/** Split a harness tool name into `{ module, tool, transport }` or null. */
export function toolNameParts(name) {
  if (typeof name !== 'string' || !name) return null;
  let rest = name.trim();
  let transport = 'mcp-native';
  if (rest.startsWith('mcp__')) rest = rest.slice(5);
  else if (rest.startsWith('mcp_')) rest = rest.slice(4);

  // claude: mcp__<server>__<tool>; generic: <server>.<tool>
  let module = null;
  let tool = null;
  if (rest.includes('__')) {
    const [head, ...tail] = rest.split('__');
    module = head;
    tool = tail.join('__');
  } else if (rest.includes('.')) {
    const idx = rest.indexOf('.');
    module = rest.slice(0, idx);
    tool = rest.slice(idx + 1);
  } else {
    // OMP/opencode flatten to <server>_<tool>; the server is a single token
    // (`idd_` + token), so the FIRST underscore after that token is the split.
    const m = /^(idd_[a-z0-9]+)_([a-z][a-z0-9_]*)$/.exec(rest);
    if (!m) return null;
    [, module, tool] = m;
  }
  if (!MODULE_TOKEN.test(module) || !TOOL_TOKEN.test(tool)) return null;
  if (RESERVED_TOOL_NAMES.has(tool)) return null;
  return { module, tool, transport };
}

// ── Tool-command parsing (OMP 19.4 MCP/extension tools run through bash) ──

const SAFE_FLAG = /^(?:-j|--json)(?:=|\s|$)/;

/** Tokens that, standing alone, mean the command composes other programs. */
const META_TOKENS = new Set([';', '&&', '||', '|', '>', '>>', '<', '<<', '&']);

const isCount = (token) => {
  const digits = token.startsWith('-') ? token.slice(1) : token;
  return digits.length > 0 && [...digits].every((ch) => ch >= '0' && ch <= '9');
};

/**
 * Strip the benign decorations models habitually add around a tool command:
 * `2>&1`, `2> /dev/null`, `| head -N`, `| tail -N`. The command still EXECUTES
 * as written by the harness — this only decides whether the block is a tool
 * call for the event stream/UI. Anything else (`| jq`, `| grep`, `;`, `&&`,
 * substitutions) is left as a shell command.
 */
export function stripShellDecoration(tokens) {
  const out = tokens.slice();
  let changed = true;
  while (changed && out.length > 0) {
    changed = false;
    const n = out.length;
    if (out[n - 1] === '2>&1') { out.pop(); changed = true; continue; }
    if (n >= 2 && out[n - 1] === '/dev/null' && (out[n - 2] === '2>' || out[n - 2] === '>')) {
      out.splice(n - 2); changed = true; continue;
    }
    if (n >= 2 && out[n - 2] === '|' && (out[n - 1] === 'head' || out[n - 1] === 'tail')) {
      out.splice(n - 2); changed = true; continue;
    }
    if (n >= 3 && out[n - 3] === '|' && (out[n - 2] === 'head' || out[n - 2] === 'tail') && isCount(out[n - 1])) {
      out.splice(n - 3); changed = true; continue;
    }
    if (n >= 4 && out[n - 4] === '|' && (out[n - 3] === 'head' || out[n - 3] === 'tail')
      && out[n - 2] === '-n' && isCount(out[n - 1])) {
      out.splice(n - 4); changed = true; continue;
    }
  }
  return out;
}

const hasMeta = (tokens) => tokens.some((token) => META_TOKENS.has(token)
  || token.includes('$(') || token.includes('`'));

/** A plain path-like word: no variable, glob or substitution. */
const FILE_WORD = /^[A-Za-z0-9_.:@/+,-]+$/;
const PLUMBING_OPS = new Set(['>', '>>', '2>&1', ';', '|']);

/**
 * Remove the output capture a model wraps around a tool command, when the
 * whole remainder is nothing but plumbing (live OMP rpc-ui form, 2026-12-27):
 *   mcp__idd_linedata_fetch_window -j '{…}' > local://3.log 2>&1; cat "local://3.log" | head -c 2000
 * OMP spills large tool outputs into `local://N.log` files the model then
 * prints back; the tail moves output around and changes nothing about the
 * call. Accepted tail grammar, nothing else:
 *   [>|>> FILE] [2>&1] [; cat SAME-FILE] [| head|tail [-c N | -n N | -N]]
 * Another program, a different file or a variable in the tail returns null and
 * the command stays a shell call.
 */
function stripOutputCapture(tokens) {
  const start = tokens.findIndex((token, i) => i > 0 && PLUMBING_OPS.has(token));
  if (start < 0) return tokens;
  const tail = tokens.slice(start);
  let captured = null;
  let expectSegment = true;
  let afterPipe = false;
  let i = 0;
  while (i < tail.length) {
    const token = tail[i];
    if (token === ';' || token === '|') {
      // `;` only chains the print-back of what was captured; `|` feeds a viewer.
      if (expectSegment || (token === ';' && !captured)) return null;
      afterPipe = token === '|';
      expectSegment = true;
      i += 1;
      continue;
    }
    if (token === '>' || token === '>>') {
      const file = tail[i + 1];
      if (!file || !FILE_WORD.test(file)) return null;
      captured = file;
      i += 2;
      if (tail[i] === '2>&1') i += 1;
    } else if (token === '2>&1') {
      i += 1;
    } else if (token === 'cat' && captured && tail[i + 1] === captured) {
      i += 2;
    } else if ((token === 'head' || token === 'tail') && afterPipe) {
      i += 1;
      if (tail[i] === '-c' || tail[i] === '-n') {
        if (!isCount(tail[i + 1])) return null;
        i += 2;
      } else if (isCount(tail[i])) {
        i += 1;
      }
    } else {
      return null;
    }
    expectSegment = false;
  }
  return expectSegment ? null : tokens.slice(0, start);
}

/** Minimal shell tokenizer: single/double quotes, backslash escapes. */
export function tokenizeCommand(command) {
  const tokens = [];
  let current = '';
  let quote = null;
  let escaped = false;
  for (const ch of command) {
    if (escaped) { current += ch; escaped = false; continue; }
    if (ch === '\\' && quote !== "'") { escaped = true; continue; }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (/\s/.test(ch)) { if (current) { tokens.push(current); current = ''; } continue; }
    current += ch;
  }
  if (escaped) current += '\\';
  if (quote) return null;
  if (current) tokens.push(current);
  return tokens;
}

/**
 * Parse `<tool-command> [-j <json>|--json=<json>]` into a canonical tool call.
 * Returns null unless the command is a plain `mcp__idd_*` invocation carrying
 * inline JSON arguments. File (`@file`) and stdin (`-`) payloads are left as
 * shell calls on purpose: the adapter must never read a path on the model's
 * behalf just to render a block.
 */
export function parseToolCommand(command) {
  if (typeof command !== 'string') return null;
  const text = command.trim();
  if (!text || text.length > 8192) return null;
  if (text.includes('\n') || text.includes('\r') || text.includes('`')) return null;
  const rawTokens = tokenizeCommand(text);
  if (!rawTokens || rawTokens.length === 0) return null;
  // The tokenizer splits on whitespace only; a `;` glued to the previous word
  // (`> out.log; cat out.log`) is still a command separator to the shell.
  const unglued = rawTokens.flatMap((token) => {
    const glued = /^([A-Za-z0-9_.:@/+,>&-]+)?;$/.exec(token);
    return glued ? [...(glued[1] ? [glued[1]] : []), ';'] : [token];
  });
  let tokens = stripShellDecoration(unglued);
  // OMP habitually anchors the command at the project root:
  //   cd "<project>" && mcp__idd_memory_memory_search -j '{...}'
  // The `cd` segment does not change what runs; drop one leading cd so the
  // call still renders as the semantic tool it is. Anything composed after
  // the tool command is still refused by hasMeta below.
  if (tokens[0] === 'cd' && tokens[2] === '&&') tokens = tokens.slice(3);
  else if (tokens[0] === 'cd' && tokens[1] === '/d' && tokens[3] === '&&') tokens = tokens.slice(4);
  // Output plumbing around the call (capture to a file, print it back) is
  // dropped when the WHOLE remainder is that plumbing; anything else composed
  // after the tool command is still refused by hasMeta below.
  const uncaptured = stripOutputCapture(tokens);
  if (!uncaptured) return null;
  tokens = uncaptured;
  if (tokens.length === 0 || hasMeta(tokens)) return null;
  const parts = toolNameParts(tokens[0]);
  if (!parts) return null;

  let input = {};
  let sawInput = false;
  // OMP's MCP CLI also accepts schema-derived named flags
  // (`--query "x" --limit 10`), not only `-j '<json>'`. Merge them into the
  // same canonical input; this is presentation/audit data — OMP already
  // executed the command with its own parser.
  const named = {};
  const coerceFlag = (value) => {
    if (value === 'true') return true;
    if (value === 'false') return false;
    if (value.length > 0 && /^-?\d+(\.\d+)?$/.test(value)) return Number(value);
    return value;
  };
  for (let i = 1; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '--help' || token === '-h') return null;
    if (token === '-j' || token === '--json') {
      const value = tokens[i + 1];
      if (value === undefined) return null;
      i += 1;
      try { input = JSON.parse(value); } catch { return null; }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
      sawInput = true;
      continue;
    }
    if (token.startsWith('--json=')) {
      try { input = JSON.parse(token.slice(7)); } catch { return null; }
      if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
      sawInput = true;
      continue;
    }
    if (token === '@' || token.startsWith('@') || token === '-') return null;
    if (SAFE_FLAG.test(token)) continue;
    if (token.startsWith('--') && token.length > 2) {
      const eq = token.indexOf('=');
      const rawKey = eq > 0 ? token.slice(2, eq) : token.slice(2);
      const key = rawKey.replace(/-/g, '_');
      if (!/^[a-z][a-z0-9_]*$/.test(key)) return null;
      let value;
      if (eq > 0) value = token.slice(eq + 1);
      else {
        value = tokens[i + 1];
        if (value === undefined || value.startsWith('--')) return null;
        i += 1;
      }
      named[key] = coerceFlag(value);
      sawInput = true;
      continue;
    }
    // Unknown positional argument: not a form we can render confidently.
    return null;
  }
  return {
    module: parts.module,
    tool: parts.tool,
    input: { ...input, ...named },
    transport: 'mcp-cli',
    command: text,
    ...(sawInput ? {} : { noArguments: true }),
  };
}

// ── Builders ──

export function textBlock(text) {
  return { type: 'text', text: String(text ?? '') };
}

export function thinkingBlock(thinking, { signature } = {}) {
  return { type: 'thinking', thinking: String(thinking ?? ''), ...(signature ? { signature } : {}) };
}

export function redactedThinkingBlock(data) {
  return { type: 'redacted_thinking', data: String(data ?? '') };
}

export function toolUseBlock({ id, name, input, transport, command }) {
  const parts = toolNameParts(name);
  const normalizedInput = input === undefined ? {} : input;
  const canonicalName = parts ? `${parts.module}.${parts.tool}` : name;
  return {
    type: 'tool_use',
    id: id ?? null,
    // One canonical name for every harness (`<module>.<tool>`); the raw
    // harness-specific name is preserved for diagnostics.
    name: canonicalName,
    ...(canonicalName !== name ? { raw_name: name } : {}),
    ...(parts ? { module: parts.module, tool: parts.tool, transport: transport || parts.transport } : { module: null, tool: name, transport: transport || 'builtin' }),
    input: normalizedInput && typeof normalizedInput === 'object' && !Array.isArray(normalizedInput) ? normalizedInput : { value: normalizedInput },
    ...(command ? { command } : {}),
  };
}

export function toolResultBlock({ toolUseId, content, isError, summary, redacted }) {
  const blocks = normalizeToolResultContent(content);
  const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  return {
    type: 'tool_result',
    tool_use_id: toolUseId ?? null,
    content: blocks,
    text,
    is_error: isError === true,
    ...(summary !== undefined ? { summary } : {}),
    ...(redacted ? { redacted: true } : {}),
  };
}

function normalizeToolResultContent(content) {
  if (content === undefined || content === null) return [];
  if (typeof content === 'string') return content ? [textBlock(content)] : [];
  if (Array.isArray(content)) {
    return content.flatMap((part) => {
      if (typeof part === 'string') return part ? [textBlock(part)] : [];
      if (part && part.type === 'text') return [textBlock(part.text)];
      if (part && part.type === 'image') return [normalizeImage(part)];
      return [];
    });
  }
  if (typeof content === 'object' && content.type === 'text') return [textBlock(content.text)];
  return [textBlock(JSON.stringify(content))];
}

function normalizeImage(block) {
  const source = block?.source;
  if (source?.type === 'base64' && typeof source.data === 'string') {
    return { type: 'image', source: { type: 'base64', media_type: source.media_type || 'image/png', data: source.data } };
  }
  if (source?.type === 'url' && typeof source.url === 'string') {
    return { type: 'image', source: { type: 'url', url: source.url } };
  }
  return null;
}

// ── Normalization ──

/** Normalize one harness content block. Unknown types are passed through untouched. */
export function normalizeBlock(block, { harness = 'unknown', toolNames = null } = {}) {
  if (!block || typeof block !== 'object') return null;
  switch (block.type) {
    case 'text':
      return block.text ? textBlock(block.text) : null;
    case 'thinking':
      return thinkingBlock(block.thinking ?? '', { signature: block.signature });
    case 'redacted_thinking':
      return redactedThinkingBlock(block.data);
    case 'tool_use': {
      const command = typeof block.input?.command === 'string' ? block.input.command : null;
      // OMP 19.4 exposes MCP/extension tools as shell commands. Reclassify a
      // plain `mcp__idd_*` invocation into the semantic tool call it really is,
      // so both harnesses produce the same block. Anything we cannot parse
      // with certainty stays a bash call.
      if ((block.name === 'bash' || block.name === 'sh') && command) {
        const parsed = parseToolCommand(command);
        if (parsed && (!toolNames || toolNames.has(`${parsed.module}.${parsed.tool}`))) {
          return {
            type: 'tool_use', id: block.id ?? null, name: `${parsed.module}.${parsed.tool}`,
            raw_name: block.name,
            module: parsed.module, tool: parsed.tool, transport: 'mcp-cli',
            input: parsed.input, command,
          };
        }
      }
      return toolUseBlock({ id: block.id, name: block.name, input: block.input, transport: block.transport, command: block.command });
    }
    case 'tool_result':
      return toolResultBlock({
        toolUseId: block.tool_use_id ?? block.toolUseId,
        content: block.content,
        isError: block.is_error ?? block.isError,
        summary: block.summary,
        redacted: block.redacted,
      });
    case 'image': {
      const image = normalizeImage(block);
      return image;
    }
    default:
      return block;
  }
}

/** Normalize a message's content array, dropping empty text blocks. */
export function normalizeContent(content, opts) {
  if (typeof content === 'string') return content ? [textBlock(content)] : [];
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const raw of content) {
    const block = normalizeBlock(raw, opts);
    if (!block) continue;
    if (block.type === 'text' && !String(block.text || '').trim()) continue;
    blocks.push(block);
  }
  return blocks;
}

/**
 * Normalize a harness event into the canonical message envelope.
 * Accepts `{type, message:{role,content}}` (claude SDK / OMP adapter output)
 * or a bare `{role, content}` message.
 */
export function normalizeMessage(message, { harness = 'unknown', toolNames = null } = {}) {
  if (!message || typeof message !== 'object') return null;
  const envelope = message.message && typeof message.message === 'object' ? message.message : message;
  const role = envelope.role === 'assistant' ? 'assistant' : 'user';
  const content = normalizeContent(envelope.content, { harness, toolNames });
  if (content.length === 0) return null;
  return {
    type: role,
    message: { role, content },
    ...(message.parent_tool_use_id !== undefined ? { parent_tool_use_id: message.parent_tool_use_id } : {}),
    meta: { harness, canonical: CANONICAL_VERSION, ...(message.parent_tool_use_id ? { parent_tool_use_id: message.parent_tool_use_id } : {}) },
  };
}

export function assistantMessage(blocks, meta = {}) {
  return { type: 'assistant', message: { role: 'assistant', content: blocks }, meta: { canonical: CANONICAL_VERSION, ...meta } };
}

export function userMessage(blocks, meta = {}) {
  return { type: 'user', message: { role: 'user', content: blocks }, meta: { canonical: CANONICAL_VERSION, ...meta } };
}

// ── Validation (tests + adapter guard) ──

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export function assertCanonicalBlock(block) {
  if (!block || typeof block !== 'object') throw new Error('canonical block must be an object');
  if (!BLOCK_TYPES.includes(block.type)) throw new Error(`unknown canonical block type: ${String(block.type)}`);
  switch (block.type) {
    case 'text':
      if (typeof block.text !== 'string') throw new Error('text block requires string text');
      break;
    case 'thinking':
      if (typeof block.thinking !== 'string') throw new Error('thinking block requires string thinking');
      break;
    case 'redacted_thinking':
      if (typeof block.data !== 'string') throw new Error('redacted_thinking block requires string data');
      break;
    case 'tool_use':
      if (typeof block.name !== 'string' || !block.name) throw new Error('tool_use block requires name');
      if (!isPlainObject(block.input)) throw new Error('tool_use block requires object input');
      if (block.module !== null && !MODULE_TOKEN.test(String(block.module))) throw new Error(`invalid tool_use module: ${String(block.module)}`);
      if (typeof block.tool !== 'string' || !block.tool) throw new Error('tool_use block requires tool');
      break;
    case 'tool_result':
      if (!Array.isArray(block.content)) throw new Error('tool_result block requires content array');
      if (typeof block.is_error !== 'boolean') throw new Error('tool_result block requires boolean is_error');
      if (typeof block.text !== 'string') throw new Error('tool_result block requires text');
      for (const part of block.content) assertCanonicalBlock(part);
      break;
    case 'image':
      if (!block.source || !['base64', 'url'].includes(block.source.type)) throw new Error('image block requires base64/url source');
      break;
    default:
      break;
  }
  return block;
}

export function assertCanonicalMessage(message) {
  if (!message || typeof message !== 'object') throw new Error('canonical message must be an object');
  if (!['assistant', 'user'].includes(message.type)) throw new Error(`canonical message type must be assistant|user (got ${String(message.type)})`);
  if (!Array.isArray(message.message?.content)) throw new Error('canonical message requires message.content array');
  for (const block of message.message.content) assertCanonicalBlock(block);
  return message;
}

/** Stable comparison form (ignores ids/meta/ordering-sensitive fields). */
export function comparableBlocks(blocks) {
  return blocks.map((block) => {
    if (block.type === 'tool_use') return { type: 'tool_use', name: block.name, module: block.module, tool: block.tool, transport: block.transport, input: block.input };
    if (block.type === 'tool_result') return { type: 'tool_result', text: block.text, is_error: block.is_error };
    return block;
  });
}

/**
 * Parse a tool-result body when it is a bounded JSON object/array.
 * Used by the consumers to attach a structured `data` payload to the SSE
 * event so the UI can render module-aware rows without re-parsing prose.
 */
export function parseResultJson(text, maxLength = 20000) {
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
