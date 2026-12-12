// Process-wide server event bus (watchdog plan PR3).
//
// The per-run event stream (subscribeRunView) only covers diagnosis runs; the
// watchdog emits line-scoped events (`watch_cycle`, `watch_health`) that are
// not tied to a single run. This bus is the seam: services publish, the
// WebSocket layer (PR10) forwards to subscribed clients, and tests subscribe
// directly. Payloads are plain JSON — never functions or module handles.
import { EventEmitter } from 'node:events';

const bus = new EventEmitter();
bus.setMaxListeners(100);

/** Publish a server event. `type` is the wire type, `data` must be JSON-safe. */
export function publishServerEvent(type, data = {}) {
  if (typeof type !== 'string' || !type) return;
  bus.emit('event', { type, data, ts: Date.now() });
}

/** Subscribe to every server event. Returns an unsubscribe function. */
export function subscribeServerEvents(callback) {
  if (typeof callback !== 'function') return () => {};
  bus.on('event', callback);
  return () => bus.off('event', callback);
}
