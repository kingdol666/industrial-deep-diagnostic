// Harness Routes — engine-agnostic REST layer.
//
// /api/harness            → GET list of available engines (manifests)
// /api/harness/:id/health → engine availability + meta
// /api/harness/:id/runs   → run listing (runs-capable engines)
// /api/harness/:id/runs/:run → run detail
// /api/harness/:id/runs/:run/summary → light enrichment
// /api/harness/:id/runs/:run/artifact/:kind → artifact content
// /api/harness/:id/runs/:run/enhancement/:kind → enhancement artifact
// /api/harness/:id/runs/:run/html?mode=baseline|enhanced → raw HTML
//
// Every endpoint delegates to the Harness interface — adding an engine to
// registry.mjs makes it appear here and in the frontend automatically.
//
// NOTE: artifact/enhancement endpoints return 200 + null (not 404) when the
// run exists but lacks the specific file. The frontend fetches these
// proactively on every run open, so 404s created browser console noise.

import { Router } from 'express';
import { listHarnesses, getHarness } from '../harness/registry.mjs';
import { resolveBestAvailableHarness } from '../harness/engines.mjs';
import { HarnessNotFoundError, HarnessNotSupportedError } from '../harness/base.mjs';
import { rewriteHtmlAssetUrls, protectReport } from '../utils/html-assets.mjs';
import { getProviderError } from '../services/provider-error.service.mjs';
import { supportsMemoryTools } from '../services/knowledge-runtime.service.mjs';

const router = Router();

function ok(res, data) {
  res.json({ success: true, data });
}

function fail(res, status, message, code) {
  res.status(status).json({ success: false, code: code || 'HARNESS_ERROR', error: message });
}

// Keep optional-file probes quiet only for runs the caller can actually see.
async function sendArtifact(req, res, harness, artifact) {
  if (!artifact && harness.supports('runs') && !await harness.getRun(req.params.run, req.user ?? null)) {
    return fail(res, 404, `Run not found: ${req.params.run}`);
  }
  ok(res, artifact || null);
}

function resolve(res, id) {
  try {
    return getHarness(id);
  } catch (e) {
    if (e instanceof HarnessNotFoundError) {
      fail(res, 404, e.message, 'HARNESS_NOT_FOUND');
      return null;
    }
    fail(res, 500, e.message, 'HARNESS_INTERNAL');
    return null;
  }
}

/** GET /api/harness — list all engines */
router.get('/', (req, res) => ok(res, listHarnesses().map((h) => ({ ...h, memory_tools: supportsMemoryTools(h.id) }))));

/** GET /api/harness/default — the default harness (best-adapted available).
 *  Returns 503 HARNESS_NONE_AVAILABLE when even the in-process fallback fails. */
router.get('/default', async (_req, res) => {
  try {
    const id = await resolveBestAvailableHarness();
    ok(res, { id, manifest: getHarness(id).manifest() });
  } catch (e) {
    fail(res, 503, `No harness available: ${e.message}`, 'HARNESS_NONE_AVAILABLE');
  }
});

/** GET /api/harness/availability — one-shot availability of every engine
 *  (frontend dropdown greying). Probes are cached server-side (30s).
 *  `default: true` marks the best-adapted AVAILABLE engine (config
 *  harness.default, then adaptation chain) — external callers that omit the
 *  harness field get this engine. */
router.get('/availability', async (_req, res) => {
  const manifests = listHarnesses();
  const results = await Promise.all(manifests.map(async (m) => {
    try {
      const h = getHarness(m.id);
      const health = await h.health();
      return {
        id: m.id, name: m.name, capabilities: m.capabilities,
        processModel: m.processModel || null, homepage: m.homepage || null,
        // Advisory: the most recent provider quota/auth/rate failure seen for
        // this engine in this process (null when none).
        provider_error: getProviderError(m.id),
        ...health,
      };
    } catch (e) {
      return {
        id: m.id, name: m.name, capabilities: m.capabilities,
        processModel: m.processModel || null, homepage: m.homepage || null,
        provider_error: getProviderError(m.id),
        available: false, meta: { probe_error: e.message },
      };
    }
  }));
  let defaultId = null;
  try {
    defaultId = await resolveBestAvailableHarness();
  } catch { defaultId = null; }
  for (const r of results) r.default = r.id === defaultId;
  ok(res, results);
});

/** GET /api/harness/:id/health */
router.get('/:id/health', async (req, res) => {
  const h = resolve(res, req.params.id);
  if (!h) return;
  try {
    ok(res, await h.health());
  } catch (e) {
    fail(res, 500, e.message);
  }
});

/** GET /api/harness/:id/runs */
router.get('/:id/runs', async (req, res) => {
  const h = resolve(res, req.params.id);
  if (!h) return;
  try {
    ok(res, await h.listRuns(req.user ?? null));
  } catch (e) {
    if (e instanceof HarnessNotSupportedError) return fail(res, 400, e.message);
    fail(res, 500, e.message);
  }
});

/** GET /api/harness/:id/runs/:run */
router.get('/:id/runs/:run', async (req, res) => {
  const h = resolve(res, req.params.id);
  if (!h) return;
  try {
    const run = await h.getRun(req.params.run, req.user ?? null);
    if (!run) return fail(res, 404, `Run not found: ${req.params.run}`);
    ok(res, run);
  } catch (e) {
    if (e instanceof HarnessNotSupportedError) return fail(res, 400, e.message);
    fail(res, 500, e.message);
  }
});

/** GET /api/harness/:id/runs/:run/summary */
router.get('/:id/runs/:run/summary', async (req, res) => {
  const h = resolve(res, req.params.id);
  if (!h) return;
  try {
    if (typeof h.getSummary !== 'function') return ok(res, null);
    const s = await h.getSummary(req.params.run, req.user ?? null);
    if (s === null) return fail(res, 404, `Run not found: ${req.params.run}`);
    ok(res, s);
  } catch (e) {
    fail(res, 500, e.message);
  }
});

/** GET /api/harness/:id/runs/:run/artifact/:kind
 *  Returns 200 + null when the run exists but the artifact file is absent
 *  (frontend probes proactively; 404 would create console noise). */
router.get('/:id/runs/:run/artifact/:kind', async (req, res) => {
  const h = resolve(res, req.params.id);
  if (!h) return;
  try {
    const art = await h.getArtifact(req.params.run, req.params.kind, req.user ?? null);
    await sendArtifact(req, res, h, art);
  } catch (e) {
    if (e instanceof HarnessNotSupportedError) return fail(res, 400, e.message);
    fail(res, 500, e.message);
  }
});

/** GET /api/harness/:id/runs/:run/enhancement/:kind
 *  Returns 200 + null when the run exists but the enhancement file is absent. */
router.get('/:id/runs/:run/enhancement/:kind', async (req, res) => {
  const h = resolve(res, req.params.id);
  if (!h) return;
  try {
    const art = await h.getEnhancement(req.params.run, req.params.kind, req.user ?? null);
    await sendArtifact(req, res, h, art);
  } catch (e) {
    if (e instanceof HarnessNotSupportedError) return fail(res, 400, e.message);
    fail(res, 500, e.message);
  }
});

/** GET /api/harness/:id/runs/:run/html?mode=baseline|enhanced */
router.get('/:id/runs/:run/html', async (req, res) => {
  const h = resolve(res, req.params.id);
  if (!h) return;
  try {
    const args = [req.params.run, req.query.mode || 'baseline', req.user ?? null];
    const artifact = h.getHtmlArtifact ? await h.getHtmlArtifact(...args) : { content: await h.getHtml(...args) };
    const html = artifact?.content;
    if (!html) return fail(res, 404, 'HTML report not found');
    protectReport(res);
    const file = artifact.path || (req.query.mode === 'enhanced' ? 'enhancement/enhanced-analysis.html' : 'diagnostic-report.html');
    res.type('html').send(req.query.raw === '1' ? html : rewriteHtmlAssetUrls(html, req.params.run, file));
  } catch (e) {
    if (e instanceof HarnessNotSupportedError) return fail(res, 400, e.message);
    fail(res, 500, e.message);
  }
});

export default router;
