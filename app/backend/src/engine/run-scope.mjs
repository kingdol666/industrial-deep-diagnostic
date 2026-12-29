// Per-run scope for engine children.
//
// Some facts about a run live only in the run row (diagnostic_runs) and every
// agent tool needs them while the run is still going, but the agent creates the
// run directory itself (nothing backend-authored is in it at spawn) and it may
// rewrite or omit whatever lands there later. Two live OMP runs showed it:
//   · the agent replaced the line_id of a landed report_context.json with its
//     own scene name, which sent the in-run prior-case recall to an empty
//     per-run library while the card was later filed under the real line;
//   · it left run_config.json.data_path empty and copied no line-API manifest,
//     so the recall could not tell the operator's requested window (wall clock)
//     from the data time axis, and one analysis slot displayed as two dates.
//
// Every process the backend spawns on behalf of a run therefore inherits these
// facts through the environment; the agent's tool children (bash → node/python
// skill scripts) inherit them in turn. Nothing here is a secret (the data path
// is already in the prompt's data section).
import { AsyncLocalStorage } from 'node:async_hooks';

/** Env vars carrying run-row facts to the agent's tools. */
export const LINE_ID_ENV = 'IDD_LINE_ID';
export const DATA_PATH_ENV = 'IDD_DATA_PATH';

const runScope = new AsyncLocalStorage();

/**
 * Environment every engine child of the current run must carry.
 * `{}` outside a run (probes, startup, one-off CLI calls).
 */
export function runChildEnv() {
  const store = runScope.getStore();
  if (!store) return {};
  const env = {};
  if (store.lineId) env[LINE_ID_ENV] = String(store.lineId);
  if (store.dataPath) env[DATA_PATH_ENV] = String(store.dataPath);
  if (store.grant) {
    // Clear inherited values as well: a retry without an authorized source
    // must never inherit another run's grant from the parent environment.
    env.IDD_ONTOLOGY_SOURCE = store.grant.source || '';
    env.IDD_ONTOLOGY_SCENE = store.grant.scene_key || '';
  }
  return env;
}

/**
 * Run `fn` as work on behalf of `run` (a diagnostic_runs row). Only the
 * synchronous part matters: every engine client spawns (or builds its SDK
 * options) before returning, and async work started inside keeps the scope.
 */
export function withRunScope(run, fn, grant = null) {
  if (!run || (!run.line_id && !run.data_path)) return fn();
  return runScope.run({
    runId: run.run_id ?? run.runId ?? null,
    lineId: run.line_id ? String(run.line_id) : null,
    dataPath: run.data_path ? String(run.data_path) : null,
    grant,
  }, fn);
}
