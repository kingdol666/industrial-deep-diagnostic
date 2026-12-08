// Execution runner contract — the seam a sandboxed runner plugs into.
//
// Today every harness executes locally (spawned CLI, full project access).
// That is production-valid for SINGLE-TENANT deployments only. A multi-tenant
// deployment must run line workloads behind an isolation adapter; this module
// is the single source of truth for which runner is active and which is
// REQUIRED, so policy checks fail loudly instead of silently trusting spawns.
import { config } from '../../../../config/loader.mjs';

const RUNNERS = new Set(['local', 'sandbox']);

/** The runner this process actually executes with. */
export function activeRunner() {
  const value = String(config.execution?.runner || 'local');
  return RUNNERS.has(value) ? value : 'local';
}

/** The minimum isolation a deployment demands (null = no gate). */
export function requiredRunner() {
  const value = config.execution?.required_runner;
  return value && RUNNERS.has(value) ? value : null;
}

/**
 * Gate used by knowledge/preflight paths: a deployment that requires sandbox
 * isolation refuses memory-enabled line runs on the local runner.
 */
export function assertRunnerSufficient({ code = 'SANDBOX_REQUIRED', message } = {}) {
  const required = requiredRunner();
  if (!required || activeRunner() === required) return false;
  throw Object.assign(new Error(message
    || `当前部署要求 ${required} 执行隔离，但活动 runner 是 ${activeRunner()}；请先部署沙箱适配器`),
  { status: 409, code });
}
