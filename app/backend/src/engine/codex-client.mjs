// Codex Client — OpenAI Codex CLI via `codex app-server` (stdio NDJSON
// JSON-RPC v2). 协议: thread/start 建会话 → turn/start 驱动回合; 审批经
// server→client request (requestApproval, decision: accept/decline);
// item/turn notifications 映射为标准事件。方法名漂移时只改 METHOD 表。

import { spawnCli, killTree, stderrTailRef, withTimeout, resolveEngineTimeoutMinutes } from './cli-common.mjs';
import { createStdioJsonRpc } from './stdio-jsonrpc.mjs';
import { config, PROJECT_ROOT } from '../../../../config/loader.mjs';
import logger from '../utils/logger.mjs';
import {
  resolveAnalysisTarget, buildRuntimeProtocol,
  buildPrompt as buildDataPrompt,
  buildOntologyDirective, buildEnhancementDirective, buildLineMemoryDirective,
  ANALYSIS_INTENTS, resolveAnalysisIntent, buildIntentDirective,
} from './claude-client.mjs';
import { existsSync } from 'fs';
import { join } from 'path';

// ── Notification / item mappers (exported for tests) ──

/** 0.155+ packs prose into content/summary arrays of {type,text} parts. */
function flattenItemText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((p) => (typeof p === 'string' ? p : p?.text || p?.summary || '')).join('');
  }
  return '';
}

export function mapCodexItem(item, ctx) {
  if (!item || typeof item !== 'object') return;
  const type = item.type || item.itemType || '';
  switch (type) {
    case 'agentMessage':
    case 'agent_message':
    case 'message': {
      const text = item.text || flattenItemText(item.content) || flattenItemText(item.summary);
      if (text) ctx.assistant([{ type: 'text', text: String(text) }]);
      break;
    }
    case 'reasoning':
    case 'agent_reasoning': {
      const text = item.text || flattenItemText(item.summary) || flattenItemText(item.content);
      if (text) ctx.assistant([{ type: 'thinking', thinking: String(text) }]);
      break;
    }
    case 'commandExecution':
    case 'fileChange':
    case 'mcpToolCall':
    case 'tool_call': {
      ctx.toolUse({
        id: item.id || item.call_id,
        name: item.command || item.tool || type,
        input: item.aggregatedOutput ? { output: item.aggregatedOutput } : (item.input || {}),
      });
      break;
    }
    default:
      ctx.unknown(type || 'item');
  }
}

export function mapCodexNotification(method, params, ctx) {
  const m = String(method || '');
  const p = params || {};
  if (/^item\/(started|completed|updated)$/.test(m)) {
    mapCodexItem(p.item || p, ctx);
    return;
  }
  if (m === 'turn/completed' || m === 'task/complete' || m === 'thread/completed') {
    ctx.result('success', 'success');
    return;
  }
  if (m === 'error' || m === 'turn/failed' || m === 'task/failed') {
    ctx.result('error_during_execution', p.message || p.error?.message || 'codex_error');
    return;
  }
  // token_count / thread/started / … — tolerated, ignored
  ctx.unknown(m || 'notification');
}

const KNOWLEDGE_TOKEN_ENV = 'IDD_CODEX_MEMORY_TOKEN';

function knowledgeMcpOverride(url, token) {
  const endpoint = typeof url === 'string' ? URL.parse(url) : null;
  // The URL is logged by the shared launcher. Accept credential-free HTTP
  // endpoints and only characters safe in TOML literal strings and .cmd argv.
  if (!endpoint || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password
    || endpoint.href.includes(token) || /[?'"%#]/.test(endpoint.href)) {
    throw new Error('invalid Codex knowledge transport URL');
  }
  return `mcp_servers.idd_memory={url='${endpoint.href}',bearer_token_env_var='${KNOWLEDGE_TOKEN_ENV}',enabled=true}`;
}

// ── Query wrapper ──
function createCodexQuery({ turnKey, prompt, model = null, approvalPolicy = null, timeoutMinutes = 0, knowledgeTransport = null, hil = null }) {
  const engCfg = config.harness?.engines?.codex || {};
  let args = engCfg.server_args || ['app-server'];
  let env;
  let token;
  if (knowledgeTransport != null) {
    token = knowledgeTransport.token;
    if (typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) {
      throw new Error('invalid Codex knowledge transport bearer token');
    }
    args = [...args, '-c', knowledgeMcpOverride(knowledgeTransport.url, token)];
    env = { [KNOWLEDGE_TOKEN_ENV]: token };
  }
  const redact = (text) => token && typeof text === 'string' ? text.replaceAll(token, '[redacted]') : text;
  const queue = [];
  let wake = null;
  let closed = false;
  let threadId = null;
  let numTurns = 0;
  let startedAt = Date.now();
  let finished = false;
  const state = { proc: null };

  const push = (msg) => {
    queue.push(msg);
    if (msg?.type === 'assistant') numTurns += 1;
    if (wake) { wake(); wake = null; }
  };
  const end = () => { closed = true; if (wake) { wake(); wake = null; } };
  const emit = (msg) => push(msg);
  const result = (subtype, stopReason) => {
    if (finished) return;
    finished = true;
    timeoutGuard.cancel();
    push({
      type: 'result',
      subtype,
      duration_ms: Date.now() - startedAt,
      num_turns: numTurns,
      total_cost_usd: null,
      stop_reason: redact(stopReason || subtype),
      session_id: threadId ? `codex:${threadId}` : `codex:run:${turnKey}`,
    });
    end();
    // 回合终点 = 进程终点（延迟自杀，避免僵尸 app-server 进程）。
    setTimeout(() => killTree(proc), 250);
  };

  const ctx = {
    assistant: (content) => emit({ type: 'assistant', message: { role: 'assistant', content } }),
    toolUse: (tool) => ctx.assistant([{ type: 'tool_use', id: tool.id || 'tool', name: tool.name || 'tool', input: tool.input || {} }]),
    result: (subtype, stop) => result(subtype, stop),
    unknown: () => {},
  };

  const proc = spawnCli('codex', args, { cwd: PROJECT_ROOT, env });
  state.proc = proc;
  const getStderrTail = stderrTailRef(proc);

  proc.on('exit', (code) => {
    if (!finished) {
      const tail = redact(getStderrTail()).split(/\r?\n/).filter(Boolean).slice(-3).join(' | ');
      result('error_during_execution', `CODEX_EXIT_${code ?? 'null'}${tail ? `: ${tail.slice(0, 300)}` : ''}`);
    }
  });

  const rpc = createStdioJsonRpc(proc, {
    label: 'codex:app-server',
    requestTimeoutMs: 30000,
    onRequest: async (method, params) => {
      if (/approval/i.test(method)) {
        const autoApprove = engCfg.auto_approve !== false;
        if (!autoApprove && hil && typeof hil.request === 'function') {
          emit({ type: 'system', subtype: 'permission_request', data: { engine: 'codex', method, autoApprove: false, hil: true } });
          timeoutGuard.pause?.();
          let settled;
          try {
            settled = await hil.request({
              harness: 'codex',
              nativeMethod: method,
              nativeId: params?.requestId || params?.id || params?.itemId || null,
              toolUseId: params?.toolCallId || params?.itemId || null,
              kind: 'approval',
              payload: {
                title: String(params?.item?.command || params?.command || params?.title || `Codex approval: ${method}`),
                message: String(params?.reason || params?.message || ''),
                toolName: String(params?.toolName || params?.item?.type || method),
                approval: true,
                input: params ?? {},
                nativeMethod: method,
              },
            });
          } finally {
            timeoutGuard.resume?.();
          }
          const approved = settled?.status === 'answered' && settled.response?.approved !== false && !settled.response?.cancelled;
          return { decision: approved ? 'accept' : 'decline' };
        }
        logger.info(`[codex] ${method} → ${autoApprove ? 'accept (auto_approve)' : 'decline (fail-closed)'}`, { context: 'Codex', turnKey });
        emit({ type: 'system', subtype: 'permission_request', data: { engine: 'codex', method, autoApprove } });
        return { decision: autoApprove ? 'accept' : 'decline' };
      }
      emit({ type: 'system', subtype: 'server_request', data: { engine: 'codex', method } });
      return {};
    },
    onNotification: (n) => mapCodexNotification(n.method, n.params, ctx),
  });

  // Per-turn timeout — 0.155+ turn/start resolves as soon as the turn is
  // ACCEPTED, so a stalled turn (no turn/completed, no error notification)
  // would otherwise hang the run forever.
  const timeoutGuard = withTimeout({
    minutes: resolveEngineTimeoutMinutes('codex', timeoutMinutes),
    label: 'codex',
    context: 'Codex',
    turnKey,
    onTimeout: () => result('error_during_execution', 'codex_timeout'),
    child: proc,
  });

  (async () => {
    try {
      // initialize (best-effort — older app-servers may not require it)
      await rpc.request('initialize', {
        clientInfo: { name: 'industrial-deep-diagnostic', title: 'IDD Console', version: '1.0.0' },
      }, { timeoutMs: 20000 }).catch((e) => {
        logger.warn(`[codex] initialize not accepted (continuing): ${redact(e.message)}`, { context: 'Codex', turnKey });
        return null;
      });

      const thread = await rpc.request('thread/start', {
        cwd: PROJECT_ROOT,
        model: model || engCfg.model || undefined,
        approvalPolicy: approvalPolicy || engCfg.approval_policy || 'on-request',
      }, { timeoutMs: 30000 });
      // 0.155+: thread/start returns { thread: { id } } — older builds returned
      // the id at the top level. threadId: null here is what produced the
      // historic "invalid type: null, expected a string" turn failures.
      threadId = thread?.threadId || thread?.thread_id || thread?.id || thread?.thread?.id || null;

      emit({ type: 'system', subtype: 'session_ready', data: { engine: 'codex', threadId } });

      // 0.155+: turn/start resolves as soon as the turn is ACCEPTED (the turn
      // object arrives with status "inProgress"); completion arrives via the
      // turn/completed notification mapped below. Resolving success here would
      // kill the process mid-turn, so only a request-level rejection ends the
      // turn at this call site.
      await rpc.request('turn/start', {
        threadId,
        input: [{ type: 'text', text: prompt }],
      }, { timeoutMs: 0 })
        .catch((e) => result('error_during_execution', `codex_turn_failed: ${e.message}`));
    } catch (e) {
      logger.error(`[codex] session setup failed: ${redact(e.message)}`, { context: 'Codex', turnKey });
      result('error_during_execution', `codex_session_failed: ${e.message}`);
    }
  })();

  return {
    engine: 'codex',
    sessionId: `codex:run:${turnKey || Date.now()}`,
    close() {
      killTree(state.proc);
      closed = true;
      if (wake) { wake(); wake = null; }
    },
    get killed() {
      const p = state.proc;
      return p ? (p.killed || p.exitCode !== null) : false;
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (queue.length > 0) {
          yield queue.shift();
          continue;
        }
        if (closed) return;
        await new Promise((resolve) => { wake = resolve; });
      }
    },
  };
}

// ── Shared prompt assembly (exported for the intent-injection contract test) ──
export function buildCodexPrompt({
  analysisTarget, userQuestion, sceneName, reportLanguage, followUpMessage, ontology, enhancement, lineMemory,
  analysisIntent = 'deep-diagnosis', preprocessingMode = null,
}) {
  const lang = reportLanguage || config.diagnosis.default_language;
  const { dataPaths, promptTarget } = resolveAnalysisTarget(analysisTarget);
  // Re-point the skill reference at the intent's own skill: a specialist run
  // must not be handed the 9-stage pipeline as its binding contract.
  const intent = resolveAnalysisIntent(analysisIntent);
  const intentSpec = intent && intent !== 'deep-diagnosis' ? ANALYSIS_INTENTS[intent] : null;
  const skillMd = join(
    PROJECT_ROOT,
    intentSpec
      ? `.claude/skills/${intentSpec.skill}`
      : (config.claude.skill_dir || '.claude/skills/industrial-analysis-auto'),
    'SKILL.md',
  );
  const skillRef = existsSync(skillMd)
    ? `First read the authoritative skill definition at ${skillMd} and follow its full protocol contract as binding.`
    : `Follow the ${intentSpec ? intentSpec.skill : 'industrial deep diagnostic skill (industrial-analysis-auto)'} protocol.`;
  const prompt = `${buildRuntimeProtocol(sceneName, lang)}

${skillRef}

${buildDataPrompt(sceneName, userQuestion, promptTarget, lang, followUpMessage)}${buildIntentDirective(analysisIntent, sceneName, { preprocessingMode })}${buildOntologyDirective(ontology)}${buildEnhancementDirective(enhancement)}${buildLineMemoryDirective(lineMemory)}`;
  return { dataPaths, prompt };
}

// ── Standard engine client module shape ──
const activeQueries = new Map();

export function startDiagnosis({
  analysisTarget, userQuestion, sceneName,
  runId, maxTurns = 0, timeoutMinutes = 0,
  reportLanguage, followUpMessage, sessionId = null,
  ontology = null, enhancement = null,
  model = null, permissionMode = null,
  analysisIntent = 'deep-diagnosis', preprocessingMode = null,
  lineMemory = null, knowledgeTransport = null, hil = null,
}) {
  void maxTurns; void sessionId; // codex threads don't resume cross-process here
  const engCfg = config.harness?.engines?.codex || {};
  const built = buildCodexPrompt({
    analysisTarget, userQuestion, sceneName, reportLanguage, followUpMessage, ontology, enhancement, lineMemory,
    analysisIntent, preprocessingMode,
  });
  const query = createCodexQuery({
    turnKey: runId,
    prompt: built.prompt,
    model: model || engCfg.model || undefined,
    approvalPolicy: permissionMode || engCfg.approval_policy || undefined,
    timeoutMinutes,
    knowledgeTransport,
    hil,
  });
  activeQueries.set(runId, query);
  return { query, dataPaths: built.dataPaths, prompt: built.prompt, getSessionId: () => query.sessionId, runId, isResume: false };
}

export function startSessionChat({ runId, sessionId, message }) {
  void runId; void message;
  const err = new Error(`codex does not support cross-process session resume (session id: ${sessionId || 'none'}) — use Continue instead, which re-runs with the follow-up context`);
  err.status = 400;
  throw err;
}

// Raw-prompt conversational turn (standalone chat) — one app-server turn,
// no industrial prompt wrapper.
export function startChatTurn({ runId, prompt, model = null, hil = null }) {
  const query = createCodexQuery({
    turnKey: runId,
    prompt: String(prompt || '').trim(),
    model: model || undefined,
    hil,
  });
  activeQueries.set(runId, query);
  return { query, runId, getSessionId: () => query.sessionId };
}

export function parseStreamEvent(message) {
  if (!message || typeof message !== 'object') return null;
  return message;
}

export function registerChild(runId, query) { activeQueries.set(runId, query); }

export function closeQuery(runId) {
  const q = activeQueries.get(runId);
  if (q) {
    try { q.close(); } catch { /* ignore */ }
    activeQueries.delete(runId);
  }
}
