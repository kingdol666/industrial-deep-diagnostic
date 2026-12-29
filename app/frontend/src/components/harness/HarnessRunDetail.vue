<template>
  <div class="omp-detail" v-if="run">
    <!-- ── Tabs (capability-driven: only what this engine supports) ── -->
    <div class="omp-detail-tabs">
      <button
        v-for="tb in visibleTabs"
        :key="tb.key"
        class="omp-tab"
        :class="{ active: activeTab === tb.key }"
        @click="activeTab = tb.key"
      >
        {{ tb.label }}
      </button>
    </div>

    <div v-if="detailError" class="omp-error">{{ detailError }}</div>

    <!-- ══ Overview (always available) ══ -->
    <div v-if="activeTab === 'overview'" class="omp-panel">
      <div class="omp-grid2">
        <div class="omp-card">
          <div class="omp-card-title">{{ $t('harness.baselineStatus') }}</div>
          <div class="omp-kv">
            <div class="omp-kv-row"><span>{{ $t('harness.execStatus') }}</span><b>{{ getHarnessStatusLabel(run.baseline.status) }}</b></div>
            <div class="omp-kv-row"><span>{{ $t('harness.auditVerdict') }}</span><b :title="run.baseline.verdict">{{ getVerdictLabel(run.baseline.verdict) || '—' }}</b></div>
            <div class="omp-kv-row"><span>{{ $t('harness.report') }}</span><b>{{ run.baseline.hasReport ? '✓' : '—' }}</b></div>
            <div class="omp-kv-row"><span>{{ $t('harness.html') }}</span><b>{{ run.baseline.hasHtml ? '✓' : '—' }}</b></div>
            <div class="omp-kv-row"><span>{{ $t('harness.diagnosis') }}</span><b>{{ run.baseline.hasDiagnosis ? '✓' : '—' }}</b></div>
            <div class="omp-kv-row"><span>{{ $t('harness.agents') }}</span><b>{{ run.baseline.agents.join(', ') || '—' }}</b></div>
          </div>
        </div>
        <div class="omp-card">
          <div class="omp-card-title">{{ $t('harness.enhancementStatus') }}</div>
          <template v-if="run.enhancement">
            <div class="omp-kv">
              <div class="omp-kv-row"><span>{{ $t('harness.enhStatus') }}</span><b>{{ getHarnessStatusLabel(run.enhancement.status) }}</b></div>
              <div class="omp-kv-row"><span>{{ $t('harness.dataFingerprint') }}</span><b class="mono">{{ shortHash(run.enhancement.data_sha256) }}</b></div>
              <div class="omp-kv-row"><span>{{ $t('harness.dataScale') }}</span><b>{{ run.enhancement.rows }} {{ $t('harness.rowsSuffix') }} × {{ run.enhancement.cols }} {{ $t('harness.colsSuffix') }}</b></div>
              <div class="omp-kv-row"><span>{{ $t('harness.artifactCoverage') }}</span><b>{{ enhancementDone }}/9</b></div>
            </div>
            <div class="omp-art-progress"><div class="omp-art-fill" :style="{ width: `${(enhancementDone / 9) * 100}%` }" /></div>
          </template>
          <p v-else class="omp-muted">{{ $t('harness.noEnhancement') }}</p>
        </div>
      </div>

      <div class="omp-card">
        <div class="omp-card-title">{{ $t('harness.keyFindings') }}</div>
        <p v-if="summary && summary.primary_finding" class="omp-finding">{{ summary.primary_finding }}</p>
        <p v-else class="omp-muted">{{ $t('harness.noSummary') }}</p>
        <div v-if="summary && summary.enhanced_relationships" class="omp-kv omp-inline">
          <div class="omp-kv-row"><span>{{ $t('harness.enhancedRelationships') }}</span><b>{{ summary.enhanced_relationships }}</b></div>
          <div class="omp-kv-row"><span>{{ $t('harness.mechanismChains') }}</span><b>{{ summary.enhanced_mechanism_chains }}</b></div>
          <div class="omp-kv-row"><span>{{ $t('harness.evidenceGaps') }}</span><b>{{ summary.enhanced_gaps }}</b></div>
        </div>
      </div>
    </div>

    <!-- ══ Events ══ -->
    <div v-if="activeTab === 'events'" class="omp-panel">
      <div class="omp-card">
        <div class="omp-card-title">{{ $t('harness.execProof') }}（{{ run.events.length }} {{ $t('harness.eventsSuffix') }}）</div>
        <div v-if="!run.events.length" class="omp-muted">{{ $t('harness.noEvents') }}</div>
        <div v-else class="omp-events">
          <div v-for="(ev, i) in run.events" :key="i" class="omp-event" :class="`ev-${ev.type}`">
            <span class="omp-event-time">{{ ev.time ? formatTime(ev.time) : '' }}</span>
            <span class="omp-event-type">{{ ev.type }}</span>
            <span class="omp-event-agent">{{ ev.agent || ev.step || '' }}</span>
            <span class="omp-event-files">{{ (ev.files || []).join(', ').slice(0, 80) }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- ══ Reports (requires 'report' capability) ══ -->
    <div v-if="activeTab === 'reports'" class="omp-panel">
      <div v-if="supports('report')">
        <div class="omp-report-tools">
          <button
            v-for="r in reportKinds"
            :key="r"
            class="btn btn-sm"
            :class="{ active: activeReport === r }"
            :disabled="!hasReport(r)"
            @click="openReport(r)"
          >
            {{ { report: 'report.md', optimizer: 'optimizer.md', preflight: 'optimizer_preflight.md' }[r] }}
          </button>
        </div>
        <ReportMarkdown v-if="reportText" :content="reportText" :run="name" :path="activeReport === 'preflight' ? '05_review/optimizer_preflight.md' : activeReport + '.md'" />
        <div v-else class="omp-muted">{{ reportKinds.some(hasReport) ? $t('harness.selectDoc') : $t('report.noArtifact') }}</div>
      </div>
      <div v-else class="omp-muted">{{ $t('harness.noReportCap') }}</div>
    </div>

    <!-- ══ HTML (requires 'html' capability) ══ -->
    <div v-if="activeTab === 'html'" class="omp-panel">
      <div v-if="supports('html')">
        <div class="omp-report-tools">
          <button class="btn btn-sm" :class="{ active: htmlMode === 'baseline' }" :disabled="!run.baseline?.hasHtml" @click="htmlMode = 'baseline'">{{ $t('harness.baselineHtml') }}</button>
          <button class="btn btn-sm" :class="{ active: htmlMode === 'enhanced' }" :disabled="!run.enhancement?.artifacts?.['enhanced-analysis.html']" @click="htmlMode = 'enhanced'">{{ $t('harness.enhancedHtml') }}</button>
        </div>
        <ReportFrame
          v-if="htmlSrc"
          :url="htmlSrc"
          :run="name"
          :path="htmlMode === 'enhanced' ? 'enhancement/enhanced-analysis.html' : run.baseline.htmlPath || 'diagnostic-report.html'"
          :title="`${harnessName} ${$t('harness.htmlReportTitle')}`"
        />
        <div v-else class="omp-muted">{{ $t('harness.noHtml') }}</div>
      </div>
      <div v-else class="omp-muted">{{ $t('harness.noHtmlCap') }}</div>
    </div>

    <!-- ══ Enhancement (requires 'enhancement' capability) ══ -->
    <div v-if="activeTab === 'enhancement'" class="omp-panel">
      <div v-if="supports('enhancement')">
        <div v-if="!run.enhancement" class="omp-muted">{{ $t('harness.noEnhancement') }}</div>
        <div v-else class="omp-enh-grid">
          <button
            v-for="a in enhArtifacts"
            :key="a.kind"
            class="omp-enh-card"
            :class="{ active: activeEnh === a.kind }"
            :disabled="run.enhancement.artifacts?.[a.file] === false"
            @click="openEnh(a.kind)"
          >
            <span class="omp-enh-name">{{ a.label }}</span>
            <span class="omp-enh-file">{{ a.file }}</span>
          </button>
        </div>
        <div v-if="enhContent" class="omp-enh-content">
          <pre v-if="isJsonView">{{ JSON.stringify(enhContent, null, 2).slice(0, 8000) }}</pre>
          <ReportMarkdown v-else :content="enhContent" :run="name" path="enhancement/enhanced_analysis.md" />
        </div>
      </div>
      <div v-else class="omp-muted">{{ $t('harness.noEnhCap') }}</div>
    </div>
  </div>
  <div v-else-if="detailError" class="omp-error" role="alert">{{ detailError }}</div>
  <div v-else class="empty-state"><div class="spinner" /> {{ $t('harness.loadingDetail') }}</div>
</template>

<script setup>
import { ref, computed, watch, onMounted } from 'vue';
import { getHarnessStatusLabel, getVerdictLabel } from '../../utils/diagnosisRun.js';
import { useI18n } from 'vue-i18n';
import { parseTimestamp } from '../../utils/time.js';
import { api } from '../../api/index.js';
import ReportFrame from '../reports/ReportFrame.vue';
import ReportMarkdown from '../reports/ReportMarkdown.vue';

const { t, locale } = useI18n();

const props = defineProps({
  name: { type: String, required: true },
  harnessId: { type: String, required: true },
  harnessName: { type: String, default: 'Engine' },
  capabilities: { type: Array, default: () => [] },
});

const run = ref(null);
const summary = ref(null);
const detailError = ref('');
const activeTab = ref('overview');
const activeReport = ref('report');
const reportText = ref('');
const htmlMode = ref('baseline');
const htmlSrc = ref('');
const activeEnh = ref('deep');
const enhContent = ref(null);

const reportKinds = ['report', 'optimizer', 'preflight'];

const allTabs = computed(() => [
  { key: 'overview', label: t('harness.tabOverview') },
  { key: 'events', label: t('harness.tabEvents') },
  { key: 'reports', label: t('harness.tabReports'), cap: 'report' },
  { key: 'html', label: t('harness.tabHtml'), cap: 'html' },
  { key: 'enhancement', label: t('harness.tabEnhancement'), cap: 'enhancement' },
]);

/** Capability-driven tab filtering — engines expose only what they implement. */
const visibleTabs = computed(() => allTabs.value.filter((tb) => !tb.cap || props.capabilities.includes(tb.cap)));

const enhArtifacts = computed(() => [
  { kind: 'coverage', label: t('harness.enh_e1'), file: 'analysis_coverage.json' },
  { kind: 'derived', label: t('harness.enh_e2'), file: 'derived_features.json' },
  { kind: 'deep', label: t('harness.enh_e3'), file: 'deep_data_analysis.json' },
  { kind: 'graph', label: t('harness.enh_e35'), file: 'association_graph.json' },
  { kind: 'bridge', label: t('harness.enh_e5'), file: 'physics_bridge.json' },
  { kind: 'knowledge', label: t('harness.enh_e6'), file: 'enhanced_knowledge.json' },
  { kind: 'markdown', label: t('harness.enh_e7a'), file: 'enhanced_analysis.md' },
  { kind: 'review', label: t('harness.enh_e7c'), file: 'enhancement_html_review.json' },
  { kind: 'status', label: t('harness.enh_e8'), file: 'enhancement_status.json' },
]);

function supports(cap) {
  return props.capabilities.includes(cap);
}

function hasReport(kind) {
  if (!Array.isArray(run.value?.artifacts)) return true;
  const key = kind === 'preflight' ? 'optimizer_preflight' : kind;
  return run.value.artifacts.some(artifact => artifact.key === key);
}

const isJsonView = computed(() => activeEnh.value !== 'markdown');

const enhancementDone = computed(() => {
  if (!run.value?.enhancement?.artifacts) return 0;
  return Object.values(run.value.enhancement.artifacts).filter(Boolean).length;
});

function shortHash(h) {
  return h ? h.slice(0, 12) : '—';
}

function formatTime(iso) {
  try {
    return parseTimestamp(iso).toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' });
  } catch {
    return iso || '';
  }
}

async function openReport(kind) {
  const name = props.name;
  activeReport.value = kind;
  reportText.value = '';
  detailError.value = '';
  try {
    const art = await api.harnessArtifact(props.harnessId, name, kind);
    if (name !== props.name || kind !== activeReport.value) return;
    reportText.value = art?.content || '';
  } catch (e) {
    if (name !== props.name || kind !== activeReport.value) return;
    reportText.value = '';
    detailError.value = `${t('harness.readReportFailed')}${e.message}`;
  }
}

async function openEnh(kind) {
  const name = props.name;
  activeEnh.value = kind;
  enhContent.value = null;
  detailError.value = '';
  try {
    const art = await api.harnessEnhancement(props.harnessId, name, kind);
    if (name !== props.name || kind !== activeEnh.value) return;
    enhContent.value = art?.content ?? null;
  } catch (e) {
    if (name !== props.name || kind !== activeEnh.value) return;
    enhContent.value = null;
    detailError.value = `${t('harness.readEnhFailed')}${e.message}`;
  }
}

async function loadHtml() {
  htmlSrc.value = '';
  detailError.value = '';
  // Guard: only set the iframe src when the run actually has the HTML artifact.
  // The HTML tab is shown whenever the engine supports the capability, but
  // individual runs may not have generated HTML — loading a non-existent
  // file would 404 in the iframe and create console noise.
  const runData = run.value;
  if (!runData) return;
  const hasBaseline = !!runData.baseline?.hasHtml;
  const hasEnhanced = !!runData.enhancement?.artifacts?.['enhanced-analysis.html'];
  const available = htmlMode.value === 'enhanced' ? hasEnhanced : hasBaseline;
  if (!available) return;
  try {
    htmlSrc.value = api.harnessHtmlUrl(props.harnessId, props.name, htmlMode.value) + '&raw=1';
  } catch (e) {
    detailError.value = `${t('harness.htmlLoadFailed')}${e.message}`;
  }
}

watch(htmlMode, loadHtml);

async function load() {
  const name = props.name;
  run.value = summary.value = enhContent.value = null;
  reportText.value = htmlSrc.value = '';
  detailError.value = '';
  try {
    const detail = await api.harnessRun(props.harnessId, name);
    if (name !== props.name) return;
    run.value = detail;
    activeReport.value = reportKinds.find(hasReport) || '';
    activeEnh.value = detail.enhancement?.artifacts?.['deep_data_analysis.json'] ? 'deep'
      : enhArtifacts.value.find(a => detail.enhancement?.artifacts?.[a.file])?.kind || '';
    htmlMode.value = !detail.baseline?.hasHtml && detail.enhancement?.artifacts?.['enhanced-analysis.html'] ? 'enhanced' : 'baseline';
  } catch (e) {
    if (name !== props.name) return;
    detailError.value = `${t('harness.loadRunFailed')}${e.message}`;
    return;
  }
  try {
    const result = await api.harnessSummary(props.harnessId, name);
    if (name !== props.name) return;
    summary.value = result;
  } catch {
    if (name !== props.name) return;
    summary.value = null;
  }
}

watch([run, activeTab], ([detail, tab]) => {
  if (!detail) return;
  if (tab === 'reports' && supports('report') && activeReport.value && !reportText.value) openReport(activeReport.value);
  if (tab === 'enhancement' && supports('enhancement') && activeEnh.value && !enhContent.value) openEnh(activeEnh.value);
  if (tab === 'html' && supports('html')) loadHtml();
});
watch(() => props.name, load);
onMounted(load);
</script>
