<template>
  <div class="report-viewer">
    <div class="toolbar">
      <div class="toolbar-left">
        <button class="breadcrumb-root" @click="goToList">{{ $t('report.breadcrumbRoot') }}</button>
        <template v-if="selectedRun">
          <span class="breadcrumb-sep">/</span>
          <button class="breadcrumb-path" v-if="activeTab" @click="goToFiles">
            {{ formatRunName(selectedRun) }}
          </button>
          <span class="breadcrumb-current" v-else>{{ formatRunName(selectedRun) }}</span>
          <template v-if="activeTab">
            <span class="breadcrumb-sep">/</span>
            <span class="breadcrumb-current">{{ activeTitle }}</span>
          </template>
        </template>
      </div>
      <div class="toolbar-right">
        <button class="btn" @click="refresh" :disabled="loadingRuns || loadingReport">
          {{ loadingRuns ? $t('common.loadingEllipsis') : $t('report.refresh') }}
        </button>
        <button
          v-if="markdown"
          class="btn btn-primary"
          @click="downloadReport"
        >{{ $t('report.downloadReport') }}</button>
      </div>
    </div>

    <!-- Run selector -->
    <div class="card" v-if="!selectedRun">
      <div class="card-title">
        <span>{{ $t('report.title') }}</span>
        <input v-model.trim="query" class="search" type="search" :aria-label="$t('report.search')" :placeholder="$t('report.search')">
      </div>
      <div v-if="loadingRuns" class="empty-state">
        <div class="spinner" style="width:24px;height:24px;border-width:2px;"></div>
        <p>{{ $t('report.loadingRuns') }}</p>
      </div>
      <p v-else-if="runsFailed" role="alert">{{ $t('report.loadError') }}</p>
      <div v-else-if="runs.length === 0" class="empty-state">
        <p>{{ $t('report.empty') }}</p>
      </div>
      <div v-else-if="!filteredRuns.length" class="empty-state">{{ $t('report.noMatches') }}</div>
      <div v-else class="run-list">
        <div
          v-for="run in filteredRuns"
          :key="run.name"
          class="run-item"
          @click="openRun(run)"
        >
          <div class="run-icon">
            <span v-if="run.hasReport">▤</span>
            <span v-else>▦</span>
          </div>
          <div class="run-info">
            <div class="run-name">{{ formatRunName(run.name) }}</div>
            <div class="run-meta">
              <span>{{ formatDate(run.created_at || run.created) }}</span>
              <span :class="['badge', getRunStatusBadgeClass(run)]">{{ getRunStatusLabel(run) }}</span>
              <span v-if="run.hasReport" class="badge badge-green">{{ $t('report.hasReport') }}</span>
              <span v-if="run.hasOptimizer" class="badge badge-purple">{{ $t('report.hasOptimizer') }}</span>
              <span v-if="run.hasHtml" class="badge badge-blue">{{ $t('report.htmlReport') }}</span>
              <span v-if="!run.hasReport && !run.hasOptimizer && !run.hasHtml" class="badge badge-yellow">{{ $t('report.noArtifact') }}</span>
            </div>
          </div>
          <div class="run-actions">
            <button class="btn btn-sm" @click.stop="openRun(run, 'files')">{{ $t('common.view') }}</button>
            <button
              v-if="run.hasReport"
              class="btn btn-sm btn-primary"
              @click.stop="openRun(run)"
            >{{ $t('report.readReport') }}</button>
          </div>
        </div>
      </div>
    </div>

    <div v-if="loadingReport" class="empty-state" role="status">{{ $t('common.loadingEllipsis') }}</div>
    <p v-if="loadFailed" role="alert">{{ $t('report.loadError') }}</p>
    <div class="card" v-if="selectedRun && !activeTab && !loadingReport">
      <div class="card-title">
        <span>{{ $t('report.workspaceFiles') }}</span>
        <button v-if="primaryTab" class="btn btn-sm btn-primary" @click="selectTab(primaryTab)">
          {{ $t('report.loadReport') }}
        </button>
      </div>
      <p v-if="!runFiles.length" class="empty-state">{{ $t('report.noFiles') }}</p>
      <div v-else class="file-tree">
        <div v-for="file in runFiles" :key="file.path" class="file-tree-item">
          <span class="file-tree-icon">{{ fileIcon(file.ext) }}</span>
          <button v-if="file.ext === '.md' || file.ext === '.html'" class="file-tree-name" @click="selectTab(file.path)">
            {{ file.path }}
          </button>
          <span v-else class="file-tree-name">{{ file.path }}</span>
          <span class="file-tree-size">{{ formatSize(file.size) }}</span>
        </div>
      </div>
    </div>

    <div class="card report-card" v-if="activeTab">
      <div class="card-title">
        <span>{{ activeTitle }}</span>
        <div class="report-tools">
          <template v-if="markdown">
            <button class="btn btn-sm" :aria-pressed="viewRaw" :class="{ 'btn-active': viewRaw }" @click="viewRaw = !viewRaw">
              {{ viewRaw ? $t('report.viewRendered') : $t('report.viewRaw') }}
            </button>
            <button class="btn btn-sm" @click="copyReport">{{ copied ? $t('report.copied') : $t('common.copy') }}</button>
          </template>
          <button class="btn btn-sm" :aria-expanded="showChartPanel" data-testid="report-toggle-charts" @click="showChartPanel = !showChartPanel">
            {{ showChartPanel ? $t('report.chartCollapse') : $t('report.chartToggle') }}
          </button>
        </div>
      </div>
      <div class="report-tabs">
        <button v-if="reportContent" :class="['tab-btn', { active: activeTab === 'report.md' }]" @click="selectTab('report.md')">
          {{ $t('report.report') }}
        </button>
        <button v-if="optimizerContent" :class="['tab-btn', { active: activeTab === 'optimizer.md' }]" @click="selectTab('optimizer.md')">
          {{ $t('report.audit') }}
        </button>
        <button
          v-for="(path, idx) in topHtml"
          :key="path"
          :class="['tab-btn', { active: activeTab === path }]"
          :data-testid="'report-tab-html-' + idx"
          @click="selectTab(path)"
          :title="path"
        >{{ htmlTabLabel(path) }}</button>
        <select v-if="moreHtml.length" :aria-label="$t('report.moreHtml')" :value="moreHtml.includes(activeTab) ? activeTab : ''" @change="selectTab($event.target.value)">
          <option value="" disabled>{{ $t('report.moreHtml') }} ({{ moreHtml.length }})</option>
          <option v-for="path in moreHtml" :key="path" :value="path">{{ path }}</option>
        </select>
        <button class="tab-btn" @click="goToFiles">{{ $t('report.otherFiles') }}</button>
      </div>

      <p v-if="chartData?.watchBaselineConflict" class="baseline-warning" role="alert">
        {{ $t('report.watchBaselineConflict') }}
      </p>
      <section v-if="showChartPanel" class="chart-panel">
        <div class="card-title">{{ $t('report.interactiveChart') }}</div>
        <p v-if="loadingCharts" role="status">{{ $t('common.loadingEllipsis') }}</p>
        <p v-else-if="chartsFailed" role="alert">{{ $t('report.loadError') }}</p>
        <p v-else-if="!heatmap && !confidence">{{ $t('report.noCharts') }}</p>
        <template v-if="heatmap">
          <h3>{{ $t('report.correlationMatrix') }}</h3>
          <p>{{ heatmapMeta }}</p>
          <HeatmapChart :data="heatmap.data" :x-labels="heatmap.xLabels" :y-labels="heatmap.yLabels" :title="$t('report.correlationMatrix')" />
        </template>
        <div v-if="confidence" class="chart-grid">
          <GaugeChart :value="confidence.overall" :title="$t('report.diagnosisConfidence')" unit="/100" />
          <div v-if="confidence.dimensions?.length">
            <p>{{ $t('report.confidenceNote') }}</p>
            <div v-for="(entry, index) in confidence.dimensions" :key="index" class="score">
              <span>{{ entry.name }}</span>
              <strong>{{ entry.value }}/100</strong>
            </div>
          </div>
        </div>
      </section>

      <ReportFrame v-if="isHtml" :run="selectedRun" :path="activeTab" :url="runAssetUrl(selectedRun, activeTab) + '?raw=1'" :title="activeTitle" />
      <p v-else-if="loadingMarkdown" role="status">{{ $t('common.loadingEllipsis') }}</p>
      <p v-else-if="!markdown" role="alert">{{ $t('report.loadError') }}</p>
      <pre class="report-raw" v-else-if="viewRaw">{{ markdown }}</pre>
      <ReportMarkdown v-else :content="markdown" :run="selectedRun" :path="activeTab" />
    </div>
    <HumanReviewPanel v-if="reviewRunId" :key="reviewRunId" :run-id="reviewRunId" />
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { api } from '../../api/index.js';
import { runAssetUrl, reportPriority } from '../../utils/reportAssets.js';
import { parseTimestamp } from '../../utils/time.js';
import ReportFrame from './ReportFrame.vue';
import ReportMarkdown from './ReportMarkdown.vue';
import { HeatmapChart, GaugeChart } from '../charts/index.js';
import HumanReviewPanel from '../results/HumanReviewPanel.vue';
import {
  getRunStatusBadgeClass,
  getRunStatusLabel,
  getRunWorkspaceName,
  normalizeRunSummary,
} from '../../utils/diagnosisRun.js';

const { t, locale } = useI18n();

const props = defineProps({
  autoRunId: { type: String, default: null },
  targetRunName: { type: String, default: null },
  targetHtmlPath: { type: String, default: '' },
});

const query = ref('');
const runs = ref([]);
const filteredRuns = computed(() => {
  const term = query.value.toLowerCase();
  return runs.value.filter(run => [run.name, run.run_id, run.review_run_id].some(v => v?.toLowerCase().includes(term)));
});
const loadingRuns = ref(false);
const runsFailed = ref(false);
const selectedRun = ref('');
const reviewRunId = computed(() => runs.value.find(r => r.name === selectedRun.value)?.review_run_id);
const loadingReport = ref(false);
const loadFailed = ref(false);
const reportContent = ref('');
const optimizerContent = ref('');
const runFiles = ref([]);
const activeTab = ref('');
const viewRaw = ref(false);
const copied = ref(false);
const loadingMarkdown = ref(false);
const extraMarkdown = ref('');
const isHtml = computed(() => /\.html$/i.test(activeTab.value));
const markdown = computed(() => {
  if (activeTab.value === 'report.md') return reportContent.value;
  if (activeTab.value === 'optimizer.md') return optimizerContent.value;
  return extraMarkdown.value;
});
const activeTitle = computed(() => {
  if (isHtml.value) return htmlTabLabel(activeTab.value);
  if (activeTab.value === 'optimizer.md') return t('report.auditTitle');
  return activeTab.value === 'report.md' ? t('report.reportTitle') : activeTab.value;
});

// A single workspace listing covers file navigation and HTML tabs. Avoid a
// second recursive scan of the same run directory for the HTML-only subset.
const htmlReports = computed(() => runFiles.value
  .filter(file => file.ext === '.html')
  .map(file => file.path)
  .sort((a, b) => reportPriority(a) - reportPriority(b) || a.split('/').length - b.split('/').length));
const topHtml = computed(() => htmlReports.value.filter((path, index) => !index || reportPriority(path) < 3).slice(0, 3));
const moreHtml = computed(() => htmlReports.value.slice(topHtml.value.length));
const primaryTab = computed(() => {
  if (reportContent.value) return 'report.md';
  if (optimizerContent.value) return 'optimizer.md';
  return htmlReports.value[0] || '';
});
const showChartPanel = ref(false);
const chartData = ref(null);
const chartsFailed = ref(false);
const loadingCharts = ref(false);
const confidence = computed(() => Number.isFinite(chartData.value?.confidence?.overall) && chartData.value.confidence);
const heatmap = computed(() => chartData.value?.heatmap?.data?.length && chartData.value.heatmap);
const heatmapMeta = computed(() => {
  const { method, population, sampleSize } = heatmap.value;
  return [
    method === 'pearson' ? 'Pearson' : method,
    population === 'steady' ? t('report.steady') : population === 'all' ? t('report.allSamples') : '',
    Number.isFinite(sampleSize) ? 'n = ' + sampleSize.toLocaleString(locale.value) : '',
  ].filter(Boolean).join(' · ');
});

let listRequest = 0;
let runRequest = 0;
let tabRequest = 0;

watch(() => [props.targetRunName, props.targetHtmlPath, props.autoRunId], async ([name, path, id]) => {
  goToList();
  const request = runRequest;
  await loadRuns();
  if (request !== runRequest || (!name && !id)) return;
  const run = name
    ? runs.value.find(r => r.name === name) || { name }
    : runs.value.find(r => r.run_id === id || r.review_run_id === id) || runs.value.find(r => r.name.endsWith(id));
  if (run) openRun(run, path);
  else loadFailed.value = true;
}, { immediate: true });

async function loadRuns() {
  const id = ++listRequest;
  loadingRuns.value = true;
  runsFailed.value = false;
  try {
    const [workspaceRuns, historyRuns] = await Promise.all([
      api.listWorkspace(),
      api.getRuns().catch(() => []),
    ]);

    if (id !== listRequest) return;
    const normalizedHistoryRuns = historyRuns
      .map(run => normalizeRunSummary({
        ...run,
        report_path: run.report_path?.replaceAll('\\', '/'),
        workspace_path: run.workspace_path?.replaceAll('\\', '/'),
      }))
      .filter(Boolean);

    const historyByWorkspace = new Map(
      normalizedHistoryRuns.map(run => [getRunWorkspaceName(run), run]),
    );

    runs.value = workspaceRuns.map((workspaceRun) => {
      const historyRun = findHistoryRunForWorkspace(workspaceRun, normalizedHistoryRuns, historyByWorkspace);
      const fallbackStatus = !historyRun && (workspaceRun.hasReport || workspaceRun.hasOptimizer)
        ? { status: 'completed', engineStatus: 'completed', liveStatus: 'completed' }
        : {};
      return normalizeRunSummary({
        ...workspaceRun,
        ...fallbackStatus,
        ...(historyRun || {}),
        name: workspaceRun.name,
        created: workspaceRun.created,
      });
    });
  } catch {
    if (id === listRequest) runsFailed.value = true;
  } finally {
    if (id === listRequest) loadingRuns.value = false;
  }
}

function htmlTabLabel(path) {
  const dir = path.includes('/') ? path.split('/').slice(0, -1).join('/') : '';
  const base = path.split('/').pop().replace(/\.html$/i, '');
  const known = {
    'diagnostic-report': t('report.htmlNames.diagnostic'),
    'line_stability_report': t('report.htmlNames.stability'),
    'quick_screen_report': t('report.htmlNames.quickScreen'),
    'enhanced-analysis': t('report.htmlNames.enhanced'),
    'improvement_advisory': t('report.htmlNames.advisory'),
    'chapter': dir === 'case_recall' ? t('report.htmlNames.history') : base,
    'report': t('report.htmlNames.analysis'),
  };
  const name = Object.hasOwn(known, base) ? known[base] : base;
  return dir ? `${name} · ${dir}` : name;
}

function goToList() {
  ++runRequest;
  goToFiles();
  selectedRun.value = '';
  reportContent.value = '';
  optimizerContent.value = '';
  runFiles.value = [];
  chartData.value = null;
  chartsFailed.value = false;
  loadingReport.value = false;
  loadFailed.value = false;
}

function goToFiles() {
  ++tabRequest;
  activeTab.value = '';
  extraMarkdown.value = '';
  showChartPanel.value = false;
}

async function refresh() {
  const name = selectedRun.value;
  const request = runRequest;
  await loadRuns();
  if (name && request === runRequest) openRun(runs.value.find(r => r.name === name) || { name }, activeTab.value || 'files');
}

async function openRun(run, requestedPath = '') {
  goToList();
  const { name } = run;
  if (!runAssetUrl(name, 'report.md')) {
    loadFailed.value = true;
    return;
  }
  const request = runRequest;
  selectedRun.value = name;
  loadingReport.value = true;
  loadingCharts.value = true;
  const hasChartRoute = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name);
  (hasChartRoute ? api.getChartData(name) : Promise.resolve(null)).then(data => {
    if (request === runRequest) chartData.value = data;
  }).catch(() => {
    if (request === runRequest) chartsFailed.value = true;
  }).finally(() => {
    if (request === runRequest) loadingCharts.value = false;
  });

  const encoded = encodeURIComponent(name);
  const [files, report, audit] = await Promise.allSettled([
    api.listWorkspaceFiles(encoded),
    run.hasReport === false ? null : api.getReport(encoded),
    run.hasOptimizer === false ? null : api.getOptimizer(encoded),
  ]);
  if (request !== runRequest) return;
  loadingReport.value = false;
  loadFailed.value = [files, report, audit].some(result => result.status === 'rejected');
  runFiles.value = files.value || [];
  reportContent.value = report.value?.content || '';
  optimizerContent.value = audit.value?.content || '';
  if (requestedPath === 'files') return;
  const requested = requestedPath && runFiles.value.some(file => file.path === requestedPath && ['.md', '.html'].includes(file.ext));
  if (requestedPath && !requested) loadFailed.value = true;
  selectTab(requested ? requestedPath : primaryTab.value);
}

async function selectTab(path) {
  const request = ++tabRequest;
  activeTab.value = path;
  copied.value = false;
  viewRaw.value = false;
  extraMarkdown.value = '';
  loadingMarkdown.value = false;
  if (!path || isHtml.value || markdown.value) return;
  const url = runAssetUrl(selectedRun.value, path);
  if (!url) return;
  loadingMarkdown.value = true;
  try {
    const response = await fetch(url, { cache: 'no-cache', redirect: 'error' });
    const content = response.ok ? await response.text() : '';
    if (request === tabRequest) extraMarkdown.value = content;
  } catch {
    // Empty content displays an inline load error, preserving tab navigation.
  } finally {
    if (request === tabRequest) loadingMarkdown.value = false;
  }
}

function downloadReport() {
  const url = URL.createObjectURL(new Blob([markdown.value], { type: 'text/markdown;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = selectedRun.value + '-' + activeTab.value.split('/').pop();
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function copyReport() {
  const content = markdown.value;
  const request = tabRequest;
  let success = false;
  try {
    await navigator.clipboard.writeText(content);
    success = true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = content;
    document.body.appendChild(ta);
    ta.select();
    success = document.execCommand('copy');
    ta.remove();
  }
  if (request === tabRequest) copied.value = success;
  setTimeout(() => { if (request === tabRequest) copied.value = false; }, 1800);
}

function formatRunName(name) {
  // Epoch-ms directory prefix (e.g. 1789839637950_smoke) — format as a real date.
  const epoch = String(name || '').match(/^(\d{13})[._]\s*(.+)/);
  if (epoch) {
    const d = new Date(Number(epoch[1]));
    if (!Number.isNaN(d.getTime())) {
      const p = (n) => String(n).padStart(2, '0');
      return `${epoch[2]} (${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())})`;
    }
  }
  const match = name.match(/^(\d{4})(\d{2})(\d{2})(\d{1,2})(\d{2})(\d{1,2})[._]\s*(.+)/);
  if (match) {
    const [, y, mo, d, hh, mm, ss, label] = match;
    // Guard against non-timestamp digit runs (calendar fields must be plausible)
    if (Number(mo) >= 1 && Number(mo) <= 12 && Number(d) >= 1 && Number(d) <= 31
        && Number(hh) <= 23 && Number(mm) <= 59 && Number(ss) <= 60) {
      return `${label} (${y}-${mo}-${d} ${hh}:${mm})`;
    }
  }
  // Fallback: try UUID-suffix format (scene_abc12345)
  const uuidMatch = name.match(/^(.+?)_([a-f0-9]{8})$/);
  if (uuidMatch) {
    return uuidMatch[1].replace(/_/g, ' ');
  }
  return name.replace(/_/g, ' ');
}

function findHistoryRunForWorkspace(workspaceRun, historyRuns, historyByWorkspace) {
  const exact = historyByWorkspace.get(workspaceRun.name);
  if (exact) return exact;

  const workspaceScene = normalizeSceneKey(parseWorkspaceRunName(workspaceRun.name).sceneName);
  if (!workspaceScene) return null;

  const workspaceTime = parseWorkspaceRunName(workspaceRun.name).createdAtMs ?? parseDateMs(workspaceRun.created);
  const candidates = historyRuns.filter((run) => normalizeSceneKey(run.scene_name || run.name || '') === workspaceScene);
  if (!candidates.length) return null;
  if (workspaceTime == null) return candidates[0];

  const ranked = candidates
    .map((run) => ({
      run,
      distance: Math.abs((parseDateMs(run.created_at) ?? Number.POSITIVE_INFINITY) - workspaceTime),
    }))
    .sort((a, b) => a.distance - b.distance);

  return ranked[0]?.distance <= 15 * 60 * 1000 ? ranked[0].run : null;
}

function parseWorkspaceRunName(name) {
  const match = String(name || '').match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\d*_(.+)$/);
  if (!match) {
    return { sceneName: name || '', createdAtMs: null };
  }

  const [, year, month, day, hour, minute, second, sceneName] = match;
  const createdAtMs = new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  ).getTime();

  return { sceneName, createdAtMs };
}

function normalizeSceneKey(value) {
  return String(value || '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function parseDateMs(value) {
  const ms = parseTimestamp(value || '').getTime();
  return Number.isNaN(ms) ? null : ms;
}

function formatDate(dateStr) {
  if (!dateStr) return '--';
  try {
    return parseTimestamp(dateStr).toLocaleString(locale.value);
  } catch {
    return dateStr;
  }
}

function fileIcon(ext) {
  const icons = {
    '.md': '▤', '.json': '▣', '.csv': '▦', '.png': '◈',
    '.jpg': '◈', '.svg': '◈', '.py': 'λ', '.mjs': '⌘',
    '.txt': '▬', '.html': '⌁',
  };
  return icons[ext] || '▤';
}

function formatSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}
</script>

<style scoped>
.report-viewer {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 100%;
}

.toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: linear-gradient(180deg, color-mix(in srgb, var(--surface-strong) 82%, transparent), color-mix(in srgb, var(--surface) 90%, transparent));
  box-shadow: var(--shadow-sm);
  backdrop-filter: blur(var(--acrylic-blur)) saturate(var(--acrylic-sat));
  -webkit-backdrop-filter: blur(var(--acrylic-blur)) saturate(var(--acrylic-sat));
}

.toolbar-left { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.breadcrumb-root, .breadcrumb-path, button.file-tree-name {
  background: none;
  border: none;
  padding: 0;
  text-align: left;
  color: var(--accent);
  cursor: pointer;
}
button.file-tree-name:hover { text-decoration: underline; }

.breadcrumb-root {
  font-size: 16px;
  font-weight: 600;
  color: var(--text);
  cursor: pointer;
  text-decoration: none;
  transition: color 0.15s;
}
.breadcrumb-root:hover { color: var(--accent); }

.breadcrumb-sep {
  color: var(--text2);
  font-size: 13px;
}

.breadcrumb-path {
  font-size: 13px;
  color: var(--text2);
  cursor: pointer;
  text-decoration: none;
  transition: color 0.15s;
}
.breadcrumb-path:hover { color: var(--accent); }

.breadcrumb-current {
  font-size: 13px;
  color: var(--text);
  font-weight: 500;
}

.toolbar-right { display: flex; gap: 8px; }

.run-list { display: flex; flex-direction: column; gap: 8px; }

.run-item {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  background: var(--surface-soft);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  cursor: pointer;
  transition: all 0.15s;
  box-shadow: var(--shadow-sm);
}

.run-item:hover { border-color: color-mix(in srgb, var(--accent) 28%, var(--border)); transform: translateY(-1px); }

.run-icon { font-size: 20px; flex-shrink: 0; }

.run-info { flex: 1; min-width: 0; }

.run-name {
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.run-meta {
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text2);
  display: flex;
  gap: 8px;
  margin-top: 2px;
  align-items: center;
}

.run-actions { display: flex; gap: 6px; flex-shrink: 0; }

.file-tree { display: flex; flex-direction: column; gap: 4px; }

.file-tree-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  background: var(--surface-soft);
  border-radius: 4px;
  font-size: 13px;
}

.file-tree-icon { flex-shrink: 0; font-size: 14px; }

.file-tree-name {
  flex: 1;
  font-family: 'SF Mono', 'Fira Code', monospace;
  font-size: 12px;
  color: var(--text);
}

.file-tree-size {
  font-size: 11px;
  color: var(--text2);
  flex-shrink: 0;
}

.report-viewer, .card, .card-title, .toolbar-left, .report-tabs, .file-tree-name {
  min-width: 0;
  max-width: 100%;
  overflow-wrap: anywhere;
}

.card-title, .report-tools, .toolbar-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.card-title { justify-content: space-between; }
.search, .report-tabs select {
  max-width: 100%;
  min-width: 0;
  padding: 7px 10px;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 8px;
  font-size: 13px;
}
.search { width: 270px; }
.report-tabs select { margin: 3px 6px; width: min(215px, 90%); }

.report-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0;
  border-bottom: 1px solid var(--border);
  margin-bottom: 16px;
}

.baseline-warning {
  margin: 12px 0;
  padding: 10px 14px;
  border-inline-start: 3px solid var(--accent);
  background: rgba(232, 163, 61, .1);
  line-height: 1.65;
}
.tab-btn {
  max-width: 100%;
  padding: 9px 12px;
  background: none;
  border: none;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  cursor: pointer;
  color: var(--text2);
  font-size: 13px;
  font-weight: 500;
}

.tab-btn.active {
  color: var(--accent);
  border-bottom-color: var(--accent);
}

.tab-btn:hover {
  color: var(--text);
}

/* Raw markdown view */
.report-raw {
  padding: 20px;
  background: var(--surface2);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  font-family: 'SF Mono', 'Fira Code', 'Consolas', monospace;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text);
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: auto;
  max-height: 80vh;
  overflow-y: auto;
}

.btn-active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}

.chart-panel {
  padding: clamp(12px, 2vw, 24px);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--surface-strong);
  margin-bottom: 16px;
}
.chart-panel h3 { margin: 8px 0; font-size: 14px; }
.chart-panel p { margin: 8px 0; font-size: 13px; color: var(--text2); }
.chart-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 280px), 1fr));
  gap: 12px;
  align-items: center;
}
.score {
  display: flex;
  gap: 12px;
  justify-content: space-between;
  padding: 8px 0;
  border-bottom: 1px solid var(--border);
  font-size: 14px;
}
.score strong { flex-shrink: 0; font-variant-numeric: tabular-nums; color: var(--accent); }
@media (max-width: 640px) {
  .run-item { flex-wrap: wrap; padding: 10px; gap: 8px; }
  .run-actions { width: 100%; justify-content: flex-end; }
  .run-name { white-space: normal; }
  .report-card, .toolbar { padding: 10px; }
  .tab-btn { padding: 8px; }
}
</style>
