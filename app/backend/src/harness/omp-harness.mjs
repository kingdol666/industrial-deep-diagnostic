// OmpHarness — implements the Harness interface over the native OMP engine.
//
// Live execution: diagnosis runs and chats are dispatched to `omp --mode=rpc`
// by engine dispatch in diagnosis.service / chat.service. This harness also
// browses the OMP pipeline's filesystem contract under workspace/diagnostic-runs/
// (event log execution proof, optimizer verdict, enhancement status, reports, HTML).

import { BaseHarness } from './base.mjs';
import {
  ompHealth,
  listOmpRuns,
  getOmpRun,
  getOmpArtifact,
  getOmpEnhancement,
  getOmpSummary,
} from '../services/omp.service.mjs';
import { probeOmpEngine } from '../engine/omp-client.mjs';

export class OmpHarness extends BaseHarness {
  id = 'omp';
  name = 'OMP Engine';
  kind = 'runs';
  description = 'OMP 代理管线原生引擎（RPC 实时执行 + 运行浏览）';
  capabilities = ['live', 'chat', 'runs', 'report', 'html', 'enhancement'];

  async health() {
    const [h, engine] = await Promise.all([
      Promise.resolve(ompHealth()),
      probeOmpEngine(),
    ]);
    return {
      // Available only when the omp binary actually executes (--version probe).
      available: engine.available,
      meta: {
        runs_dir: h.runs_dir,
        run_count: h.run_count,
        engine: h.engine,
        omp_binary: engine.binary,
        omp_version: engine.version || null,
        omp_probe_error: engine.error || null,
      },
    };
  }

  async listRuns(viewer) {
    return listOmpRuns(viewer);
  }

  async getRun(name, viewer) {
    return getOmpRun(name, viewer);
  }

  async getArtifact(runId, kind, viewer) {
    return getOmpArtifact(runId, kind, viewer);
  }

  async getEnhancement(runId, kind, viewer) {
    return getOmpEnhancement(runId, kind, viewer);
  }

  async getHtmlArtifact(runId, mode = 'baseline', viewer) {
    return mode === 'enhanced'
      ? getOmpEnhancement(runId, 'html', viewer)
      : getOmpArtifact(runId, 'html', viewer);
  }

  async getHtml(runId, mode = 'baseline', viewer) {
    return (await this.getHtmlArtifact(runId, mode, viewer))?.content ?? null;
  }

  async getSummary(runId, viewer) {
    return getOmpSummary(runId, viewer);
  }
}
