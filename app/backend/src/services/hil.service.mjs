// Human-in-the-loop (HIL) pending-request registry.
//
// One pending handler per interactive prompt: engine clients call
// hil.request(...), the service opens a request here, emits hil_request to the
// run/chat stream, and awaits the user's answer (HTTP route → resolveHil).
// Native harness processes stay alive while the request is pending; the
// engine's callback resolves with { status, response } and maps the answer
// back to the harness's own response frame (OMP extension_ui_response, Claude
// canUseTool updatedInput, ACP/Codex/OpenCode permission replies).
import { config } from '../../../../config/loader.mjs';

const pending = new Map(); // hilId -> entry
const byScope = new Map(); // `${scope}:${targetId}` -> Set<hilId>
let seq = 0;

export const HIL_KINDS = new Set([
  'question', 'form', 'confirm', 'select', 'input', 'editor', 'approval',
]);

function scopeKey(scope, targetId) {
  return `${scope}:${targetId}`;
}

function configuredTimeoutMs() {
  const minutes = Number(config.hil?.timeout_minutes ?? 0);
  return Number.isFinite(minutes) && minutes > 0 ? Math.round(minutes * 60_000) : 0;
}

/** Public (client-safe) view of a pending request: payload + lifecycle ids. */
export function publicHilView(entry) {
  if (!entry) return null;
  const payload = entry.payload && typeof entry.payload === 'object' ? entry.payload : {};
  return {
    ...payload,
    hilId: entry.hilId,
    kind: entry.kind,
    harness: entry.harness,
    status: entry.status || 'pending',
    createdAt: entry.createdAt,
    nativeMethod: entry.native?.method || payload.nativeMethod || null,
    toolUseId: entry.native?.toolUseId || null,
  };
}

function removeEntry(entry) {
  pending.delete(entry.hilId);
  const key = scopeKey(entry.scope, entry.targetId);
  const set = byScope.get(key);
  if (set) {
    set.delete(entry.hilId);
    if (set.size === 0) byScope.delete(key);
  }
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
}

/**
 * Register a pending HIL request. Returns the promise the engine client awaits
 * plus the public request object to emit on the stream.
 */
export function openHil({
  scope, targetId, harness = 'unknown', kind, payload = {},
  native = {}, timeoutMs = null,
}) {
  if (scope !== 'run' && scope !== 'chat') throw new Error(`Invalid HIL scope: ${scope}`);
  if (!targetId) throw new Error('HIL targetId is required');
  if (!HIL_KINDS.has(kind)) throw new Error(`Invalid HIL kind: ${kind}`);
  seq += 1;
  const hilId = `hil_${scope}_${String(targetId).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24)}_${Date.now().toString(36)}_${seq}`;
  let resolvePromise;
  const promise = new Promise((resolve) => { resolvePromise = resolve; });
  const entry = {
    hilId,
    scope,
    targetId,
    harness,
    kind,
    payload,
    native: {
      id: native?.id ?? payload.nativeId ?? null,
      method: native?.method ?? payload.nativeMethod ?? null,
      toolUseId: native?.toolUseId ?? null,
    },
    createdAt: new Date().toISOString(),
    status: 'pending',
    resolve: resolvePromise,
    timer: null,
  };
  pending.set(hilId, entry);
  const key = scopeKey(scope, targetId);
  if (!byScope.has(key)) byScope.set(key, new Set());
  byScope.get(key).add(hilId);

  const effectiveTimeout = timeoutMs === null || timeoutMs === undefined
    ? configuredTimeoutMs()
    : Math.max(0, Number(timeoutMs) || 0);
  if (effectiveTimeout > 0) {
    entry.timer = setTimeout(() => {
      resolveHil(hilId, { cancelled: true, reason: 'timeout' }, 'timeout');
    }, effectiveTimeout);
    entry.timer.unref?.();
  }
  return { hilId, promise, entry, request: publicHilView(entry) };
}

/** Settle one pending request. Returns the settled public view or null. */
export function resolveHil(hilId, response, status = 'answered') {
  const entry = pending.get(hilId);
  if (!entry) return null;
  removeEntry(entry);
  entry.status = status;
  const safeResponse = response && typeof response === 'object' ? response : {};
  entry.resolve({ status, response: safeResponse });
  return publicHilView(entry);
}

export function cancelHil(hilId, reason = 'cancelled') {
  return resolveHil(hilId, { cancelled: true, reason }, 'cancelled');
}

/** Settle a specific hilId (or the latest pending one when hilId is omitted)
 * only inside its scope. A stale hilId must never settle a newer prompt. */
export function resolveScopedHil(scope, targetId, hilId, response, status = 'answered') {
  let entry = null;
  if (hilId) {
    entry = pending.get(hilId) || null;
  } else {
    const set = byScope.get(scopeKey(scope, targetId));
    if (set && set.size) entry = pending.get([...set][set.size - 1]);
  }
  if (!entry || entry.scope !== scope || String(entry.targetId) !== String(targetId)) return null;
  return resolveHil(entry.hilId, response, status);
}

/** Cancel every pending request for one run/chat (stop, finish, disconnect). */
export function cancelScope(scope, targetId, reason = 'cancelled') {
  const key = scopeKey(scope, targetId);
  const set = byScope.get(key);
  if (!set || set.size === 0) return 0;
  const ids = [...set];
  let cancelled = 0;
  for (const hilId of ids) {
    if (pending.has(hilId)) {
      resolveHil(hilId, { cancelled: true, reason }, 'cancelled');
      cancelled += 1;
    }
  }
  return cancelled;
}

/** Latest pending request for a scope (the UI shows one prompt at a time). */
export function getPendingHil(scope, targetId) {
  const set = byScope.get(scopeKey(scope, targetId));
  if (!set || set.size === 0) return null;
  let last = null;
  for (const hilId of set) {
    const entry = pending.get(hilId);
    if (entry) last = entry;
  }
  return publicHilView(last);
}

export function listPendingHil(scope, targetId) {
  const set = byScope.get(scopeKey(scope, targetId));
  if (!set || set.size === 0) return [];
  const out = [];
  for (const hilId of set) {
    const entry = pending.get(hilId);
    if (entry) out.push(publicHilView(entry));
  }
  return out;
}

export function getPendingHilById(hilId) {
  return publicHilView(pending.get(hilId) || null);
}

/** Find the live pending request whose native harness id matches. */
export function findPendingByNative(scope, targetId, nativeId) {
  if (!nativeId) return null;
  const set = byScope.get(scopeKey(scope, targetId));
  if (!set) return null;
  for (const hilId of set) {
    const entry = pending.get(hilId);
    if (entry && entry.native?.id && String(entry.native.id) === String(nativeId)) return entry;
  }
  return null;
}

export function cancelByNative(scope, targetId, nativeId, reason = 'cancelled') {
  const entry = findPendingByNative(scope, targetId, nativeId);
  if (!entry) return false;
  return !!cancelHil(entry.hilId, reason);
}

/** Test-only: drop every pending request without settling (resets timers). */
export function resetHilManagerForTests() {
  for (const hilId of [...pending.keys()]) {
    const entry = pending.get(hilId);
    removeEntry(entry);
    try { entry.resolve({ status: 'cancelled', response: { cancelled: true, reason: 'reset' } }); } catch { /* ignore */ }
  }
  pending.clear();
  byScope.clear();
  seq = 0;
}

export function hilManagerStats() {
  return { pending: pending.size, scopes: byScope.size };
}
