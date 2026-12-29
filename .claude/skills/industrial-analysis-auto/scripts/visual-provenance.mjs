// A count of attempted charts is never a count of successful image reads.
// Check this at handoff and again before relying on a metadata-only result.
export function visualProvenanceIssue(visual) {
  if (!['metadata_backed_inference', 'metadata_fallback'].includes(visual?.observation_mode)) return null;
  const proof = visual.analysis_provenance;
  if (visual.vlm_dispatched === true) {
    if (proof?.vlm_dispatched === false || proof?.source_agent !== 'vlm-visual-analyzer' ||
        !String(visual.vlm_failure_reason || proof.vlm_failure_reason || '').trim()) {
      return 'A failed VLM dispatch requires consistent attribution to vlm-visual-analyzer and the failure reason.';
    }
    const reads = proof.figure_inputs_read_successfully ?? [];
    const successful = (Array.isArray(visual.chart_inventory) ? visual.chart_inventory : [])
      .filter(c => c?.read_status === 'READ_SUCCESS').map(c => c.figure);
    if (!Array.isArray(reads) || reads.length !== (visual.vlm_chart_count ?? reads.length) ||
        new Set(reads).size !== reads.length || successful.length !== reads.length ||
        !reads.every(f => typeof f === 'string' && f && successful.includes(f) &&
          Array.isArray(proof.figure_inputs_attempted) && proof.figure_inputs_attempted.includes(f))) {
      return 'A failed VLM dispatch must reconcile the image count, attempted figures, successful reads and chart inventory.';
    }
    return null;
  }
  if (visual.vlm_dispatched !== false || (visual.vlm_chart_count ?? 0) !== 0 ||
      proof?.vlm_dispatched === true || proof?.figure_inputs_read_successfully?.length ||
      (Array.isArray(visual.chart_inventory) && visual.chart_inventory.some(c => c?.read_status === 'READ_SUCCESS'))) {
    return 'Return to data-processor to reconcile 03_figures/visual_analysis.json with actual dispatch and image read evidence. Without VLM dispatch require top-level vlm_dispatched=false, vlm_chart_count=0 and no successful reads. Keep the fallback reason and recheck CP-4. Never invent image evidence.';
  }
  if (proof?.skeleton_overwritten === true || proof?.figure_inputs_attempted?.length) {
    return 'Return to data-processor. Without VLM dispatch, analysis_provenance.skeleton_overwritten must be false and figure_inputs_attempted empty. Selection is not an attempted read. Preserve the real fallback reason. Run vlm-verification-check.mjs and CP-4 again.';
  }
  return null;
}
