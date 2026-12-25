// E2E-only launcher: applies test overrides (loopback allowlist, isolated
// ingest / workspace roots, RAG off) to the config singleton, then boots the
// REAL backend entry (index.mjs) in this process. Used only by
// scripts/e2e/line-api-e2e.mjs — production code never allows loopback.
import { config } from '../../config/loader.mjs';

const ingestRoot = process.env.E2E_INGEST_ROOT;
const workspaceDir = process.env.E2E_WORKSPACE;
if (!ingestRoot || !workspaceDir) {
  console.error('line-api-e2e-entry: E2E_INGEST_ROOT and E2E_WORKSPACE are required');
  process.exit(2);
}
config.integrations = {
  ...(config.integrations || {}),
  ingest_root: ingestRoot,
  line_api: {
    ...(config.integrations?.line_api || {}),
    allow_hosts: ['127.0.0.1'],
    cache_sweep_interval_hours: 0,
  },
};
config.data = { ...(config.data || {}), workspace_dir: workspaceDir };
config.rag = { ...(config.rag || {}), autostart: false };
// Optional extra omp model slots (e.g. a local LM Studio model) for live runs:
// E2E_OMP_MODELS="gamma4/google/gemma-4-12b-qat:2,local/google/gemma-4-12b-qat"
if (process.env.E2E_OMP_MODELS) {
  const extra = process.env.E2E_OMP_MODELS.split(',').map((m) => m.trim()).filter(Boolean);
  config.omp = { ...(config.omp || {}), models: [...(config.omp?.models || []), ...extra] };
}

await import('../../app/backend/src/index.mjs');
