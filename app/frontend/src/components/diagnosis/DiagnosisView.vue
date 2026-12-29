<template>
  <div ref="workbench" :class="['diagnosis-view', { 'diagnosis-view-run': viewingRun }]">
    <WatchOverviewStrip v-if="!viewingRun" @go-lines="emit('go-lines')" />
    <!-- Back button (when viewing a specific run) -->
    <div class="dv-nav" v-if="viewingRun">
      <button class="btn btn-sm" @click="goBack">{{ $t('diagnosis.backToTaskList') }}</button>
      <span class="dv-nav-title" v-if="runName" :title="runName">{{ runName }}</span>
      <span class="dv-nav-id" v-if="runId">#{{ runId }}</span>
    </div>

    <!-- ============ TASK LIST MODE ============ -->
    <template v-if="!viewingRun">
      <!-- Data Source Card -->
      <div class="ds-card" v-if="analysisTarget && !started">
        <div class="ds-card-header">
          <div class="ds-icon" :class="'ds-icon-' + (analysisTarget.mode || 'file')">
            {{ analysisTarget.mode === 'folder' ? '▦' : analysisTarget.mode === 'multi' ? '◫' : '▤' }}
          </div>
          <div class="ds-info">
          <div class="ds-title">
              <template v-if="analysisTarget.mode === 'file'">{{ analysisTarget.file.name }}</template>
              <template v-else-if="analysisTarget.mode === 'folder'">{{ analysisTarget.name }}</template>
              <template v-else>{{ $t('diagnosis.selectedFiles', { count: analysisTarget.files.length }) }}</template>
            </div>
            <div class="ds-sub" v-if="analysisTarget.mode === 'file'">
              {{ formatSize(analysisTarget.file.size) }} · {{ analysisTarget.file.path }}
            </div>
            <div class="ds-sub" v-else-if="analysisTarget.mode === 'folder'">
              {{ $t('diagnosis.dataFiles', { count: analysisTarget.csvCount || 0 }) }}
            </div>
          </div>
        </div>
      </div>

      <!-- Agent Workbench Panel -->
      <div class="ctrl-bar" v-if="!started">
        <div class="ctrl-form">
          <div class="wb-block">
            <div class="wb-label" id="wb-intent-label">{{ $t('workbench.intentLabel') }}</div>
            <div class="wb-intent-grid" role="radiogroup" aria-labelledby="wb-intent-label" @keydown="onIntentKey">
              <button
                v-for="it in INTENTS" :key="it.id"
                type="button" role="radio" :aria-checked="analysisIntent === it.id"
                :tabindex="analysisIntent === it.id ? 0 : -1"
                :class="['wb-intent-card', { active: analysisIntent === it.id }]"
                @click="analysisIntent = it.id"
              >
                <span class="wb-intent-icon" aria-hidden="true">{{ it.icon }}</span>
                <span class="wb-intent-name">{{ $t(`workbench.intents.${it.id}.name`) }}</span>
                <span class="wb-intent-desc">{{ $t(`workbench.intents.${it.id}.desc`) }}</span>
              </button>
            </div>
            <p class="wb-note wb-selection" aria-live="polite">{{ $t(`workbench.intents.${analysisIntent}.desc`) }}</p>
            <p class="wb-note">{{ $t('workbench.agentNote') }}</p>
          </div>

          <input v-model="sceneName" :aria-label="$t('diagnosis.sceneNamePlaceholder')" :placeholder="$t('diagnosis.sceneNamePlaceholder')" class="ctrl-input" />
          <textarea v-model="userQuestion" :aria-label="$t('diagnosis.questionPlaceholder')" :placeholder="$t('diagnosis.questionPlaceholder')" rows="3" class="ctrl-textarea"></textarea>

          <details class="wb-advanced">
            <summary>{{ $t('workbench.advanced') }}</summary>
            <div class="ctrl-row wb-advanced-row">
              <div class="turns-control">
                <label class="turns-label" for="wb-maxTurns">{{ $t('diagnosis.maxTurns') }}</label>
                <select id="wb-maxTurns" v-model.number="maxTurns" class="ctrl-input ctrl-select">
                  <option :value="0">{{ $t('diagnosis.unlimited') }}</option>
                  <option :value="10">10</option>
                  <option :value="50">50</option>
                  <option :value="100">100</option>
                  <option :value="200">200</option>
                  <option :value="300">300</option>
                  <option :value="500">500</option>
                </select>
              </div>
              <div class="turns-control" v-if="engineOptions.models.length">
                <label class="turns-label" for="wb-modelSel">{{ $t('diagnosis.model') }}</label>
                <select id="wb-modelSel" v-model="modelSel" class="ctrl-input ctrl-select">
                  <option value="">{{ $t('diagnosis.model_default') }}</option>
                  <option v-for="m in engineOptions.models" :key="m.id" :value="m.id">{{ optionLabel(m) }}</option>
                </select>
              </div>
              <div class="turns-control" v-if="engineOptions.permissionModes.length > 1">
                <label class="turns-label" for="wb-permSel">{{ $t('diagnosis.permissionMode') }}</label>
                <select id="wb-permSel" v-model="permSel" class="ctrl-input ctrl-select">
                  <option value="">{{ $t('diagnosis.permission_default') }}</option>
                  <option v-for="pm in engineOptions.permissionModes" :key="pm.id" :value="pm.id">{{ optionLabel(pm) }}</option>
                </select>
              </div>
              <div class="turns-control">
                <label class="turns-label" for="wb-reportLanguage">{{ $t('diagnosis.reportLanguage') }}</label>
                <select id="wb-reportLanguage" v-model="reportLanguage" class="ctrl-input ctrl-select">
                  <option value="zh">{{ $t('diagnosis.chinese') }}</option>
                  <option value="en">{{ $t('diagnosis.english') }}</option>
                </select>
              </div>
              <div class="turns-control" v-if="ONTOLOGY_INTENTS.includes(analysisIntent)">
                <label class="turns-label" for="wb-ontologyMode">{{ $t('diagnosis.ontologyPolicy') }}</label>
                <select id="wb-ontologyMode" v-model="ontologyMode" class="ctrl-input ctrl-select">
                  <option value="auto">{{ $t('diagnosis.ontologyAuto') }}</option>
                  <option value="full">{{ $t('diagnosis.ontologyFull') }}</option>
                  <option v-if="ontologyScenes.length" value="reuse">{{ $t('diagnosis.ontologyReuse') }}</option>
                  <option v-if="ontologyScenes.length" value="extend">{{ $t('diagnosis.ontologyExtend') }}</option>
                </select>
              </div>
              <div class="turns-control" v-if="analysisIntent === 'deep-diagnosis'">
                <label class="turns-label" for="wb-enhancement">{{ $t('diagnosis.enhancementPolicy') }}</label>
                <select id="wb-enhancement" v-model="enhancement" class="ctrl-input ctrl-select">
                  <option value="auto">{{ $t('diagnosis.enhancementAuto') }}</option>
                  <option value="on">{{ $t('diagnosis.enhancementOn') }}</option>
                  <option value="off">{{ $t('diagnosis.enhancementOff') }}</option>
                </select>
              </div>
            </div>
          </details>

          <section class="line-scope" :aria-label="$t('lines.lineScope')">
            <div class="scope-head">
              <h3>{{ $t('lines.lineScope') }}</h3>
              <button type="button" class="btn btn-sm" @click="$emit('go-lines')">{{ $t('lines.changeLine') }}</button>
            </div>
            <label class="scope-field">
              {{ $t('lines.pickLine') }}
              <select v-model="lineId" class="ctrl-input ctrl-select" :disabled="creatingRun">
                <option value="">{{ $t('lines.unbound') }}</option>
                <option v-if="lineId && !selectedLine" :value="lineId">{{ lineId }}</option>
                <option v-for="line in productionLines" :key="line.line_id" :value="line.line_id" :disabled="line.member_role === 'read'">
                  {{ line.name }} · {{ line.line_id }}{{ line.member_role === 'read' ? ` · ${$t('lines.readOnly')}` : '' }}
                </option>
              </select>
            </label>
            <p v-if="loadingLines" role="status">{{ $t('common.loading') }}</p>
            <div v-if="lineLoadError" class="scope-head">
              <p role="alert">{{ $t('lines.loadLinesError') }}</p>
              <button type="button" class="btn btn-sm" @click="loadProductionLines">{{ $t('common.refresh') }}</button>
            </div>
            <p v-else-if="!loadingLines && lineId && (!selectedLine || selectedLine.member_role === 'read')" role="alert">{{ $t('lines.actionUnavailable') }}</p>
            <template v-if="selectedLine && selectedLine.member_role !== 'read'">
              <label class="scope-field">
                {{ $t('lines.knowledgeMode') }}
                <select v-model="knowledgeMode" class="ctrl-input ctrl-select" :disabled="creatingRun">
                  <option value="disabled">{{ $t('lines.disabled') }}</option>
                  <option value="on_demand">{{ $t('lines.onDemand') }}</option>
                </select>
              </label>
              <label v-if="knowledgeMode === 'on_demand'" class="scope-check">
                <input v-model="ownLine" type="checkbox" :disabled="creatingRun" /> {{ $t('lines.includeOwn') }}
              </label>
              <label v-if="knowledgeMode === 'on_demand'" class="scope-check">
                <input v-model="sharedRetrieval" type="checkbox" :disabled="creatingRun" /> {{ $t('lines.sharedRetrieval') }}
              </label>
              <details class="wb-advanced">
                <summary>{{ $t('lines.catalog') }} · {{ effectiveReferences.length + datasets.length }}</summary>
                <KnowledgeReferencePicker v-model:references="references" v-model:datasets="datasets" select :allow-text="knowledgeMode === 'on_demand'" />
              </details>
              <p>{{ $t('lines.pinnedHint') }}</p>
              <p v-if="formShared" class="scope-warning">{{ $t('lines.isolationGate') }}</p>
            </template>
          </section>

          <!-- Online data: a registered line API tool is pulled first, the run
               starts on what landed (one dataset folder inside this project). -->
          <section class="line-scope" :aria-label="$t('workbench.onlineSource.label')" data-testid="wb-online-source-section">
            <div class="scope-head">
              <h3>{{ $t('workbench.onlineSource.label') }}</h3>
              <div class="scope-head-actions">
                <button
                  v-if="lineDefaultSources.length && onlineSelectionTouched"
                  type="button" class="btn btn-sm" data-testid="wb-online-defaults"
                  :disabled="creatingRun || loadingSources" @click="restoreLineDefaults"
                >
                  {{ $t('workbench.onlineSource.restoreDefaults') }}
                </button>
                <button type="button" class="btn btn-sm" :disabled="creatingRun || loadingSources" @click="loadDataSources">{{ $t('common.refresh') }}</button>
              </div>
            </div>
            <label class="scope-check">
              <input
                v-model="useOnlineSource" type="checkbox"
                :disabled="creatingRun || loadingSources || !onlineSources.length"
                data-testid="wb-online-source-toggle" @change="onOnlineToggle"
              />
              {{ $t('workbench.onlineSource.use') }}
            </label>
            <p v-if="lineId && lineDefaultSources.length && !onlineSelectionTouched" class="hint" data-testid="wb-line-default-hint">
              {{ $t('workbench.onlineSource.lineDefaultHint', { count: lineDefaultSources.length }) }}
            </p>
            <p v-if="loadingSources" role="status">{{ $t('common.loading') }}</p>
            <p v-else-if="sourcesLoadError" role="alert">{{ $t('workbench.onlineSource.loadError') }}</p>
            <p v-else-if="pendingSourceId" role="alert" class="scope-warning" data-testid="wb-source-unavailable">
              {{ $t('workbench.onlineSource.unavailable', { id: pendingSourceId }) }}
            </p>
            <p v-else-if="!onlineSources.length" class="hint">{{ $t('workbench.onlineSource.none') }}</p>
            <template v-if="useOnlineSource && !sourcesLoadError">
              <div class="scope-field">
                <span>{{ $t('workbench.onlineSource.pick') }}</span>
                <div class="online-source-list" data-testid="wb-online-source">
                  <label v-for="source in onlineSources" :key="source.source_id" class="scope-check online-source-item">
                    <input
                      v-model="onlineSourceIds"
                      type="checkbox"
                      :value="source.source_id"
                      :disabled="creatingRun || loadingSources"
                      :data-testid="`wb-online-source-${source.source_id}`"
                      @change="onOnlineToolChange"
                    />
                    <span>{{ source.name || source.source_id }} · {{ source.source_id }} · {{ $t(`lines.lineapi.profile.${source.profile}`) }}</span>
                    <span
                      v-if="isLineDefaultSource(source)"
                      class="online-source-bound" data-testid="wb-line-bound-badge"
                    >{{ $t('workbench.onlineSource.lineBoundBadge') }}</span>
                  </label>
                </div>
                <p v-if="onlineSourceIds.length > 1" class="hint" data-testid="wb-online-source-multi-hint">
                  {{ $t('workbench.onlineSource.multiHint', { count: onlineSourceIds.length }) }}
                </p>
              </div>
              <p class="hint">{{ selectedOnlineSource?.description }}</p>
              <div v-if="onlineWindow" class="online-window">
                <label class="scope-field">
                  {{ $t('workbench.onlineSource.rangeMode') }}
                  <select v-model="rangeMode" class="ctrl-input ctrl-select" data-testid="wb-online-range-mode" :disabled="creatingRun">
                    <option value="hours">{{ $t('workbench.onlineSource.recent') }}</option>
                    <option value="custom">{{ $t('workbench.onlineSource.custom') }}</option>
                  </select>
                </label>
                <label v-if="rangeMode === 'hours'" class="scope-field">
                  {{ $t('workbench.onlineSource.hours') }}
                  <input v-model.number="onlineHours" type="number" min="0.1" max="720" step="0.1" class="ctrl-input"
                    :placeholder="String(onlineWindow.default_hours ?? '')" :disabled="creatingRun" data-testid="wb-online-hours" />
                </label>
                <template v-else>
                  <label class="scope-field">
                    {{ $t('workbench.onlineSource.startTime') }}
                    <input v-model="windowStart" type="datetime-local" step="1" class="ctrl-input"
                      :disabled="creatingRun" required data-testid="wb-online-start" />
                  </label>
                  <label class="scope-field">
                    {{ $t('workbench.onlineSource.endTime') }}
                    <input v-model="windowEnd" type="datetime-local" step="1" class="ctrl-input"
                      :disabled="creatingRun" required data-testid="wb-online-end" />
                  </label>
                </template>
              </div>
              <p v-if="rangeError" class="scope-warning" role="alert" data-testid="wb-range-error">{{ $t(rangeError) }}</p>
            </template>
            <p v-else-if="analysisTarget && lineDefaultSources.length" class="hint" data-testid="wb-local-overrides-hint">
              {{ $t('workbench.onlineSource.localOverridesHint') }}
            </p>
            <p v-if="useOnlineSource && !loadingSources && !sourcesLoadError && !pendingSourceId && onlineSourceIds.length === 0" class="hint warn" data-testid="wb-online-source-empty-hint">
              {{ $t('workbench.onlineSource.noSourceSelected') }}
            </p>
            <p v-else-if="!analysisTarget && !useOnlineSource">{{ $t('workbench.onlineSource.noData') }}</p>
            <p v-else>{{ $t('workbench.onlineSource.hint') }}</p>
          </section>
          <p v-if="createError" role="alert" class="rb-error">{{ createError }}</p>
          <div class="ctrl-row">
            <button class="ctrl-btn ctrl-btn-go" type="button" @click="start" :disabled="!canCreate">
              {{ $t(creatingRun ? 'common.loading' : lineId ? 'lines.createPending' : 'diagnosis.startDiagnosis') }}
            </button>
          </div>
        </div>
      </div>

      <!-- Task List -->
      <TaskList
        @view-run="openRun"
        @view-report="onViewReport"
        @new-task="goToData"
      />

      <div v-if="missingRunId" class="rb-error" style="padding:10px 4px;">
        {{ $t('diagnosis.runNotFound', { id: missingRunId }) }}
      </div>
    </template>

    <!-- ============ LIVE RUN MODE ============ -->
    <template v-if="viewingRun">
      <div class="run-layout">
        <div class="run-header">
          <!-- Status Bar -->
          <div class="status-bar">
            <div class="status-left">
              <div class="status-dot" :class="statusDotClass"></div>
              <span class="status-label">{{ statusLabel }}</span>
              <span class="status-run-id">#{{ runId }}</span>
            </div>
            <div class="status-metrics">
              <div class="smetric"><span class="sm-val">{{ turnCount }}</span><span class="sm-lbl">{{ $t('diagnosis.metricTurns') }}</span></div>
              <div class="smetric"><span class="sm-val">{{ toolCount }}</span><span class="sm-lbl">{{ $t('diagnosis.metricTools') }}</span></div>
              <div class="smetric"><span class="sm-val">{{ msgCount }}</span><span class="sm-lbl">{{ $t('diagnosis.metricMessages') }}</span></div>
              <!-- Truthful window: long runs only ship the newest events. -->
              <div
                v-if="eventsTruncated"
                class="smetric sm-window"
                :title="$t('diagnosis.eventsTruncatedTitle', { shown: events.length, total: eventsTotal })"
              >
                <span class="sm-val">{{ events.length }}/{{ eventsTotal }}</span>
                <span class="sm-lbl">{{ $t('diagnosis.metricEvents') }}</span>
              </div>
              <div class="smetric sm-time"><span class="sm-val">{{ elapsed }}</span></div>
            </div>
            <button v-if="canStop" class="stop-btn" @click="stop">{{ $t('common.stop') }}</button>
          </div>

          <!-- Phase Indicator -->
          <div class="phase-bar" v-if="currentPhase && (isRunning || isAwaitingInput)">
            <div class="phase-icon">{{ phaseIcon }}</div>
            <span class="phase-text">{{ currentPhase }}</span>
            <div class="phase-progress-track">
              <div class="phase-progress-fill" :style="{ width: progressPct + '%' }"></div>
            </div>
          </div>
        </div>

        <div class="run-body">
          <div v-if="pending || boundRun" class="run-knowledge-region" :class="{ 'run-knowledge-pending': pending }">
            <div v-if="pending" class="line-scope pending-controls">
              <p>{{ $t('lines.pendingHint') }}</p>
              <p v-if="executionGate" class="scope-warning" role="status">{{ $t(executionGate) }}</p>
              <button type="button" class="btn btn-primary" :disabled="executing || !!executionGate || !run?.run_id" @click="executePending">
                {{ $t(executing ? 'common.loading' : 'lines.execute') }}
              </button>
            </div>
            <p v-if="runActionError" class="rb-error" role="alert">{{ runActionError }}</p>
            <RunKnowledgePanel v-if="pending && boundRun && runId" :key="runId" :run-id="runId" :line-id="boundRun"
              :policy="savedPolicy" :datasets="savedDatasets" :status="liveStatus" />
            <details v-else-if="boundRun && runId" class="wb-advanced run-knowledge-disclosure">
              <summary>{{ $t('lines.runKnowledge') }} · {{ $t('lines.audit') }}</summary>
              <RunKnowledgePanel :key="runId" :run-id="runId" :line-id="boundRun" :policy="savedPolicy"
                :datasets="savedDatasets" :status="liveStatus" />
            </details>
          </div>
          <div v-else-if="runActionError" class="rb-error" role="alert">{{ runActionError }}</div>
          <div v-if="!pending && (events.length || !(completed || failed))" class="run-message-region">
            <MessageStream
              :key="runId || 'diagnosis-run'"
              :events="events"
              :isRunning="isRunning"
              :connected="connected"
              :engine-label="runEngineLabel"
            />
          </div>

          <div v-if="completed || failed" class="run-support-stack">
            <!-- Completion Banner -->
            <div :class="['result-banner', verdictClass]">
              <div class="rb-icon">{{ resultBannerIcon }}</div>
              <div class="rb-info">
                <div class="rb-title">{{ resultBannerTitle }}</div>
                <div class="rb-meta">
                  <span v-if="score != null" class="rb-score">{{ $t('diagnosis.score') }}: {{ score }}/100</span>
                  <span v-if="verdict" class="rb-verdict" :title="verdict">{{ getVerdictLabel(verdict) }}</span>
                  <span v-if="errorMsg" class="rb-error">{{ errorMsg }}</span>
                </div>
                <div class="rb-actions">
                  <button v-if="reportPath" class="rb-btn rb-btn-primary" @click="openReport">{{ $t('diagnosis.viewFullReport') }}</button>
                  <button v-if="reportPath" class="rb-btn rb-btn-md" @click="downloadReportMD">{{ $t('diagnosis.downloadMarkdown') }}</button>
                  <button v-if="failed && runId && !sharedRun" class="rb-btn rb-btn-retry" @click="retryDiagnosis">{{ $t('diagnosis.continueDiagnosis') }}</button>
                </div>
                <div class="rb-hint" v-if="failed">
                  {{ $t('diagnosis.failedHint') }}
                </div>
              </div>
            </div>

            <!-- Chart Dashboard -->
            <div v-if="completed" class="card chart-dashboard">
              <div class="card-title" style="display:flex;align-items:center;justify-content:space-between">
                <span>{{ $t('diagnosis.chartTitle') }}</span>
                <div style="display:flex;gap:6px;">
                  <button v-if="chartData === null" class="btn btn-sm" @click="loadCharts" :disabled="chartLoading">{{ $t('diagnosis.loadCharts') }}</button>
                  <button v-if="hasCharts" class="btn btn-sm" :aria-expanded="showCharts" @click="toggleCharts">
                    {{ showCharts ? $t('common.collapse') : $t('common.expand') }}
                  </button>
                </div>
              </div>
              <div v-if="chartLoading" style="padding:12px;text-align:center;color:var(--text2)">{{ $t('diagnosis.loadingCharts') }}</div>
              <div v-else-if="chartFailed" role="alert" class="rb-error">{{ $t('diagnosis.chartLoadError') }}</div>
              <div v-else-if="chartData && !hasCharts" style="padding:12px;text-align:center;color:var(--text2)">
                {{ $t('diagnosis.noChartData') }}
              </div>
              <div v-if="showCharts && hasCharts" class="chart-grid">
                <div v-if="chartData.heatmap?.data?.length" class="chart-cell chart-cell-full">
                  <div class="card-title">{{ $t('diagnosis.correlationMatrix') }}
                    <span v-if="heatmapScope"> · {{ heatmapScope }}</span>
                  </div>
                  <HeatmapChart
                    :title="$t('diagnosis.correlationMatrix')"
                    :data="chartData.heatmap.data"
                    :x-labels="chartData.heatmap.xLabels"
                    :y-labels="chartData.heatmap.yLabels"
                    :min="-1"
                    :max="1"
                  />
                </div>
                <div v-if="Number.isFinite(chartData.confidence?.overall)" class="chart-cell chart-cell-full">
                  <GaugeChart
                    :value="chartData.confidence.overall"
                    :title="$t('diagnosis.diagnosisConfidence')"
                    unit="/100"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="run-footer">
          <!-- Unified native HIL prompt (OMP ask/form/confirm/select/input/editor,
               Claude AskUserQuestion/permissions, ACP/Codex/OpenCode approvals) -->
          <HilPrompt
            v-if="pendingHil"
            :hil="pendingHil"
            :busy="hilSubmitting"
            @submit="onHilSubmit"
            @cancel="onHilCancel"
          />
          <!-- Legacy question bar (event streams without hil_request) -->
          <AnswerBar
            v-if="!pendingHil"
            :questionData="currentQuestion"
            :runId="runId"
            @answer="onAnswer"
            @skip="onSkipQuestion"
          />

          <!-- Chat Input — fixed at the bottom of the live run layout -->
          <ChatInput
            v-if="viewingRun && !pending && !sharedRun"
            ref="chatInputRef"
            class="run-input-dock"
            :isRunning="isRunning"
            :terminalStatus="completed ? 'completed' : (failed ? liveStatus : '')"
            :runId="runId"
            @send-message="onSendMessage"
            @resume-with-message="onSendMessage($event, true)"
          />
        </div>
      </div>
    </template>

    <!-- HITL Approval Dialog -->
    <Teleport to="body">
      <div v-if="hitlPending" class="hitl-overlay">
        <div class="hitl-dialog">
          <div class="hitl-header">
            <span class="hitl-icon">⚠️</span>
            <span class="hitl-title">{{ $t('diagnosis.highRiskCommand') }}</span>
          </div>
          <div class="hitl-risk" :class="'risk-' + (hitlRisk || 'high')">{{ hitlRiskLabel }}</div>
          <div class="hitl-desc">{{ hitlDesc }}</div>
          <pre class="hitl-command">{{ hitlCommand }}</pre>
          <div class="hitl-actions">
            <button class="hitl-btn hitl-deny" @click="respondHITL(false)">{{ $t('diagnosis.denyStop') }}</button>
            <button class="hitl-btn hitl-approve" @click="respondHITL(true)">{{ $t('diagnosis.approveContinue') }}</button>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useI18n } from 'vue-i18n';
import { parseTimestamp } from '../../utils/time.js';
import { onlineTimeRange, reportDirectoryName } from '../../utils/diagnosisInput.js';
import WatchOverviewStrip from '../watch/WatchOverviewStrip.vue';
import { api } from '../../api/index.js';
import { useDiagnosisRealtimeStore } from '../../stores/diagnosisRealtimeStore.js';
import { getEffectiveRunStatus, getRunStatusLabel, getVerdictLabel, getVerdictTone } from '../../utils/diagnosisRun.js';
import TaskList from './TaskList.vue';
import MessageStream from './MessageStream.vue';
import AnswerBar from './AnswerBar.vue';
import HilPrompt from './HilPrompt.vue';
import ChatInput from './ChatInput.vue';
import KnowledgeReferencePicker from '../lines/KnowledgeReferencePicker.vue';
import RunKnowledgePanel from '../lines/RunKnowledgePanel.vue';
import { HeatmapChart, GaugeChart } from '../charts/index.js';

const { t, locale } = useI18n();

function optionLabel(option) {
  const label = option.label || option.id;
  // Some engine catalogs append localized annotations to the model/CLI id.
  return locale.value === 'en' ? label.replace(/（[^）]*）$/, '') : label;
}

const props = defineProps({
  analysisTarget: { type: Object, default: null },
  autoRunId: { type: String, default: null },
  harness: { type: String, default: 'claude' },
  harnessName: { type: String, default: '' },
  initialLineId: { type: String, default: '' },
  // Handed over by the API-tool test bench: pre-select this online tool (and
  // switch online data on) once the sources are loaded. Applied once.
  initialSourceId: { type: String, default: '' },
  initialSourceRange: { type: Object, default: null },
});

// The run started from this view runs on the harness selected in the sidebar;
// runs opened from history show the run's own engine badge.
const startedHarness = ref(props.harness || 'claude');

// ── Per-harness model / permission-mode catalogs ──
// Fed by the harness manifest (GET /api/harness → options); empty arrays hide
// the dropdown because that dimension is fixed by the engine's design.
const engineOptions = ref({ models: [], permissionModes: [] });
const memoryHarnesses = ref(new Set());
const modelSel = ref('');
const permSel = ref('');

async function loadEngineOptions() {
  const harness = props.harness || 'claude';
  modelSel.value = '';
  permSel.value = '';
  engineOptions.value = { models: [], permissionModes: [] };
  try {
    const list = await api.listHarnesses();
    if (harness !== (props.harness || 'claude')) return;
    const h = (list || []).find(x => x.id === harness);
    memoryHarnesses.value = new Set((list || []).filter((engine) => engine.memory_tools).map((engine) => engine.id));
    engineOptions.value = h?.options || { models: [], permissionModes: [] };
  } catch { /* Leave optional settings at the engine defaults. */ }
}

watch(() => props.harness, loadEngineOptions, { immediate: true });

// The transcript must be labeled with the harness that OWNS this run. When a
// historical run is opened from History, `startedHarness` still holds
// the app-selected engine, which used to label a claude run as OMP (and vice
// versa). Prefer the run row's harness whenever we are viewing an existing run.
const runHarnessId = computed(() => {
  const fromRun = viewingRun.value ? (run.value?.harness || null) : null;
  return fromRun || startedHarness.value;
});

const runEngineLabel = computed(() => {
  if (runHarnessId.value === props.harness && props.harnessName) return props.harnessName;
  return String(runHarnessId.value || 'claude').toUpperCase();
});

const emit = defineEmits(['started', 'view-report', 'go-data', 'go-lines', 'close-run']);

const {
  state: realtimeState,
  activeSnapshot,
  subscribeRun,
  hydrateRun,
  refreshCatalog,
  clearActiveRun,
  clearPendingHil,
  setRunStatusLocally,
} = useDiagnosisRealtimeStore();

const viewingRun = ref(false);
const workbench = ref(null);
const sceneName = ref('');
const userQuestion = ref('');
const maxTurns = ref(0);
const reportLanguage = ref('zh');
const ontologyMode = ref('auto');
const enhancement = ref('auto');
const ontologyScenes = ref([]);
const started = ref(false);
const productionLines = ref([]);
const loadingLines = ref(false);
const lineLoadError = ref(false);
const lineId = ref(props.initialLineId);
const knowledgeMode = ref('disabled');
const ownLine = ref(true);
const sharedRetrieval = ref(false);
const references = ref([]);
const datasets = ref([]);
const creatingRun = ref(false);
const createError = ref('');
const executing = ref(false);
const runActionError = ref('');
const selectedLine = computed(() => productionLines.value.find((line) => line.line_id === lineId.value));
// Online data: enabled line-bound API tools are the default input for a line;
// the user can toggle the whole switch or individual tools for a single task.
const pendingSourceId = ref(props.initialSourceId);
const useOnlineSource = ref(Boolean(pendingSourceId.value));
const onlineSourceIds = ref([]);
const onlineHours = ref('');
const rangeMode = ref('hours');
const windowStart = ref('');
const windowEnd = ref('');
const dataSources = ref([]);
const loadingSources = ref(false);
const sourcesLoadError = ref(false);
// A manual toggle/uncheck keeps the user's task-level selection across refreshes;
// selecting another line resets it and applies that line's defaults again.
const onlineSelectionTouched = ref(false);
// With a line bound, only that line's sources (and unbound legacy ones) apply.
const onlineSources = computed(() => (dataSources.value || []).filter((source) => source.enabled !== false
  && (!lineId.value || !source.default_line_id || source.default_line_id === lineId.value)));
// Server-marked auto_default window tools bound to the selected line.
const lineDefaultSources = computed(() => {
  if (!lineId.value) return [];
  return onlineSources.value.filter((source) => source.auto_default === true
    && source.default_line_id === lineId.value);
});
const selectedOnlineSources = computed(() => onlineSourceIds.value
  .map((id) => onlineSources.value.find((source) => source.source_id === id))
  .filter(Boolean));
const selectedOnlineSource = computed(() => selectedOnlineSources.value[0] || null);
const onlineWindow = computed(() => selectedOnlineSources.value.find((source) => source.time_range)?.time_range);
const onlineRange = computed(() => useOnlineSource.value && onlineWindow.value ? onlineTimeRange({
  mode: rangeMode.value, hours: onlineHours.value, start: windowStart.value, end: windowEnd.value,
}) : {});
const rangeError = computed(() => onlineRange.value.error);

function resetOnlineRange() {
  rangeMode.value = 'hours';
  onlineHours.value = '';
  windowStart.value = '';
  windowEnd.value = '';
}

const hasInput = computed(() => Boolean(props.analysisTarget) || (useOnlineSource.value && selectedOnlineSources.value.length > 0));
const canCreate = computed(() => hasInput.value && !creatingRun.value && !pendingSourceId.value
  && (!useOnlineSource.value || (!loadingSources.value && !sourcesLoadError.value
    && selectedOnlineSources.value.length > 0 && !rangeError.value))
  && (!lineId.value || (!loadingLines.value && !lineLoadError.value && !!selectedLine.value && selectedLine.value.member_role !== 'read')));
const effectiveReferences = computed(() => knowledgeMode.value === 'on_demand' ? references.value : []);
const formShared = computed(() => effectiveReferences.value.length > 0 || datasets.value.length > 0);

function isLineDefaultSource(source) {
  return Boolean(lineId.value && source?.auto_default === true && source.default_line_id === lineId.value);
}

function applyDefaultOnlineSelection({ forceOn = null } = {}) {
  const boundIds = lineDefaultSources.value.map((source) => source.source_id);
  if (boundIds.length > 0) {
    onlineSourceIds.value = boundIds;
    if (forceOn === true) useOnlineSource.value = true;
    else if (forceOn === false) useOnlineSource.value = false;
    else useOnlineSource.value = !props.analysisTarget;
    return;
  }
  const validIds = new Set(onlineSources.value.map((source) => source.source_id));
  const kept = onlineSourceIds.value.filter((id) => validIds.has(id));
  onlineSourceIds.value = kept.length ? kept : (onlineSources.value[0] ? [onlineSources.value[0].source_id] : []);
  if (forceOn !== true) useOnlineSource.value = false;
}

function onOnlineToggle() {
  onlineSelectionTouched.value = true;
}

function onOnlineToolChange() {
  pendingSourceId.value = '';
  onlineSelectionTouched.value = true;
}

function restoreLineDefaults() {
  pendingSourceId.value = '';
  onlineSelectionTouched.value = false;
  resetOnlineRange();
  applyDefaultOnlineSelection({ forceOn: lineDefaultSources.value.length > 0 ? true : null });
}

watch(lineId, () => {
  pendingSourceId.value = '';
  knowledgeMode.value = 'disabled';
  ownLine.value = true;
  references.value = [];
  datasets.value = [];
  createError.value = '';
  onlineSelectionTouched.value = false;
  resetOnlineRange();
  // Re-apply the newly selected line's bound default API tools.
  applyDefaultOnlineSelection();
});

/** Keep an unresolved hand-off blocked until refresh succeeds or the operator
 * explicitly chooses a replacement. Never substitute a line default. */
function applyInitialSource() {
  const source = onlineSources.value.find((entry) => entry.source_id === pendingSourceId.value);
  onlineSelectionTouched.value = true;
  onlineSourceIds.value = [];
  useOnlineSource.value = true;
  if (!source) return;
  pendingSourceId.value = '';
  // Prefill the tested tool alone. Other line defaults may require different
  // windows. The operator can add them before explicitly creating the run.
  onlineSourceIds.value = [source.source_id];
  const range = props.initialSourceRange;
  if (!source.time_range || !range) return;
  if (range.start != null || range.end != null) {
    rangeMode.value = 'custom';
    windowStart.value = String(range.start || '').replace(' ', 'T');
    windowEnd.value = String(range.end || '').replace(' ', 'T');
  } else if (range.hours != null) {
    rangeMode.value = 'hours';
    onlineHours.value = range.hours;
  }
}

async function loadDataSources() {
  if (loadingSources.value) return;
  loadingSources.value = true;
  sourcesLoadError.value = false;
  try {
    const result = await api.listDataSources();
    if (!Array.isArray(result?.sources)) throw new Error('Invalid source catalog');
    dataSources.value = result.sources;
    if (pendingSourceId.value) {
      applyInitialSource();
    } else if (onlineSelectionTouched.value) {
      const validIds = new Set(onlineSources.value.map((source) => source.source_id));
      if (onlineSourceIds.value.some(id => !validIds.has(id))) {
        onlineSourceIds.value = [];
        resetOnlineRange();
      }
    } else {
      applyDefaultOnlineSelection();
    }
  } catch {
    dataSources.value = [];
    onlineSourceIds.value = [];
    resetOnlineRange();
    sourcesLoadError.value = true;
  } finally {
    loadingSources.value = false;
  }
}

async function loadProductionLines() {
  if (loadingLines.value) return;
  loadingLines.value = true;
  lineLoadError.value = false;
  try {
    const result = await api.listProductionLines();
    productionLines.value = Array.isArray(result) ? result : result.items ?? result.lines ?? [];
  } catch {
    lineLoadError.value = true;
  } finally {
    loadingLines.value = false;
  }
}

// ── Analysis intents — every task is executed by the real integrated agent.
// The ids mirror ANALYSIS_INTENTS in the backend (claude-client.mjs); a
// non-default intent re-points the run at the matching skill protocol.
const INTENTS = [
  { id: 'auto', icon: '✦' },
  { id: 'deep-diagnosis', icon: '◎' },
  { id: 'stability-report', icon: '∿' },
  { id: 'quick-screen', icon: '⌖' },
  { id: 'doe-analysis', icon: '⚗' },
  { id: 'experience-mining', icon: '☰' },
  { id: 'optimizer-campaign', icon: '⇄' },
  { id: 'improvement-advisory', icon: '✚' },
];
// Intents whose runs consume an ontology directive — mirrors ONTOLOGY_INTENTS
// in the backend guard (ontology-intent-guard.mjs). `auto` lets the router
// skill choose the specialist intent (and that skill prepares its ontology).
const ONTOLOGY_INTENTS = ['deep-diagnosis', 'doe-analysis', 'stability-report', 'quick-screen',
  'improvement-advisory'];
const analysisIntent = ref('auto');
function onIntentKey(event) {
  const offset = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
  if (!offset && !['Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  const i = INTENTS.findIndex(intent => intent.id === analysisIntent.value);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? INTENTS.length - 1
    : (i + offset + INTENTS.length) % INTENTS.length;
  analysisIntent.value = INTENTS[next].id;
  event.currentTarget.querySelectorAll('[role="radio"]')[next]?.focus();
}
const elapsed = ref('0:00');
const currentPhase = ref('');
const progressPct = ref(0);
const chartData = ref(null);
const chartLoading = ref(false);
const chartFailed = ref(false);
const hasCharts = computed(() => Boolean(chartData.value?.heatmap?.data?.length ||
  Number.isFinite(chartData.value?.confidence?.overall)));
const heatmapScope = computed(() => {
  const { method, population, sampleSize } = chartData.value?.heatmap || {};
  const scope = population === 'steady' ? t('report.steady') : population === 'all' ? t('report.allSamples') : '';
  return [method, scope, Number.isFinite(sampleSize) ? 'n=' + sampleSize : ''].filter(Boolean).join(' · ');
});
const showCharts = ref(true);
const chatInputRef = ref(null);
const dismissedQuestionId = ref(null);

let elapsedTimer = null;

const snapshot = computed(() => activeSnapshot.value);
const run = computed(() => snapshot.value?.run || null);
const runId = computed(() => run.value?.run_id || props.autoRunId || null);
const runName = computed(() => run.value?.name || run.value?.scene_name || '');
const liveStatus = computed(() => getEffectiveRunStatus({
  ...run.value,
  engineStatus: snapshot.value?.liveStatus || run.value?.engineStatus || run.value?.status || 'pending',
}));
const connected = computed(() => realtimeState.wsConnected);
const isHydrating = computed(() => !!snapshot.value?.isHydrating);
const events = computed(() => snapshot.value?.events || []);
const isRunning = computed(() => liveStatus.value === 'running');
const pending = computed(() => liveStatus.value === 'pending');
const boundRun = computed(() => run.value?.line_id || '');
function savedValue(value) {
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}
const savedPolicy = computed(() => savedValue(run.value?.knowledge_policy ?? run.value?.knowledge_policy_json));
const savedDatasets = computed(() => savedValue(run.value?.dataset_refs ?? run.value?.dataset_refs_json) ?? []);
const sharedRun = computed(() => (savedPolicy.value?.references?.length ?? 0) > 0 || savedDatasets.value.length > 0);
const executionGate = computed(() => {
  if (sharedRun.value) return 'lines.isolationGate';
  if (boundRun.value && !savedPolicy.value) return 'lines.actionUnavailable';
  if (savedPolicy.value?.mode === 'on_demand' && !memoryHarnesses.value.has(runHarnessId.value)) return 'lines.engineGate';
  return '';
});
const isAwaitingInput = computed(() => liveStatus.value === 'awaiting_input');
const canStop = computed(() => isRunning.value || isAwaitingInput.value);
const completed = computed(() => liveStatus.value === 'completed');
const failed = computed(() => liveStatus.value === 'failed' || liveStatus.value === 'stopped');
const score = computed(() => run.value?.score ?? null);
const verdict = computed(() => run.value?.judge_verdict ?? null);
const reportPath = computed(() => run.value?.report_path ?? null);
const errorMsg = computed(() => run.value?.error_message || '');
const missingRunId = ref(null);
const currentQuestion = computed(() => {
  const question = snapshot.value?.currentQuestion || null;
  if (!question) return null;
  return dismissedQuestionId.value === question.questionId ? null : question;
});
const pendingHil = computed(() => snapshot.value?.pendingHil || null);
const hilSubmitting = ref(false);
const hitlRequest = computed(() => snapshot.value?.hitlRequest || null);
const hitlPending = computed(() => !!hitlRequest.value);
const hitlId = computed(() => hitlRequest.value?.hitlId || null);
const hitlCommand = computed(() => hitlRequest.value?.command || '');
const hitlRisk = computed(() => hitlRequest.value?.riskLevel || '');
const hitlRiskLabel = computed(() => {
  const risk = hitlRisk.value || 'HIGH';
  const key = { HIGH: 'riskHigh', MEDIUM: 'riskMedium', SERIOUS: 'riskSerious' }[risk];
  return key ? t(`diagnosis.${key}`) : risk;
});
const hitlDesc = computed(() => hitlRequest.value?.riskDesc || '');

const turnCount = computed(() => {
  const latest = [...events.value].reverse().find(ev => ev.type === 'stats');
  return latest?.data?.numTurns || 0;
});

const toolCount = computed(() => events.value.filter(ev => ev.type === 'tool_use').length);
const msgCount = computed(() => events.value.filter(ev => ev.type === 'message').length);
const eventsTotal = computed(() => snapshot.value?.eventsTotal ?? events.value.length);
const eventsTruncated = computed(() => snapshot.value?.eventsTruncated === true);

const latestToolName = computed(() => {
  const latest = [...events.value].reverse().find(ev => ev.type === 'tool_use');
  return latest?.data?.name || '';
});

const latestTaskStep = computed(() => {
  const latest = [...events.value].reverse().find(ev => ev.type === 'task_progress');
  return latest?.data?.currentStep || latest?.data?.status || '';
});

const statusDotClass = computed(() => {
  if (completed.value) return 'dot-green';
  if (failed.value) return 'dot-red';
  if (isAwaitingInput.value) return 'dot-purple pulse';
  if (isRunning.value) return 'dot-blue pulse';
  return 'dot-gray';
});

const statusLabel = computed(() => {
  if (isHydrating.value && !completed.value && !failed.value) return t('diagnosis.syncing');
  if (isRunning.value) return connected.value ? t('diagnosis.diagnosing') : t('diagnosis.reconnecting');
  if (isAwaitingInput.value) return t('diagnosis.waitingAnswer');
  if (liveStatus.value === 'pending') return t('diagnosis.pending');
  return getRunStatusLabel(liveStatus.value);
});

const phaseIcon = computed(() => {
  const p = currentPhase.value;
  if (p.includes('等待用户') || p.includes('等待回答') || /wait/i.test(p)) return '?';
  if (p.includes('读取') || p.includes('数据') || /read|data/i.test(p)) return '▤';
  if (p.includes('执行') || p.includes('分析') || /exec|analy/i.test(p)) return '▸';
  if (p.includes('生成') || p.includes('输出') || /generat|output/i.test(p)) return '▣';
  if (p.includes('规划') || /plan/i.test(p)) return '☰';
  if (p.includes('诊断') || p.includes('技能') || /diagnos|skill/i.test(p)) return '◎';
  if (p.includes('探索') || /explor/i.test(p)) return '◌';
  if (p.includes('检索') || p.includes('网页') || /search|web/i.test(p)) return '⌕';
  if (p.includes('图') || p.includes('可视化') || /visual|chart/i.test(p)) return '▦';
  return '▸';
});

const verdictClass = computed(() => {
  if (failed.value) return 'banner-fail';
  const tone = getVerdictTone(verdict.value);
  return { green: 'banner-pass', yellow: 'banner-warn', red: 'banner-fail' }[tone] || '';
});

const resultBannerTitle = computed(() => {
  if (completed.value) return t('diagnosis.diagnosisComplete');
  if (liveStatus.value === 'stopped') return t('diagnosis.diagnosisStopped');
  return t('diagnosis.diagnosisFailed');
});

const resultBannerIcon = computed(() => {
  if (completed.value) return '✓';
  if (liveStatus.value === 'stopped') return '■';
  return '✗';
});

function detectPhase(toolName) {
  const map = {
    Read: t('messageStream.phase_read'),
    Bash: t('messageStream.phase_bash'),
    Write: t('messageStream.phase_write'),
    Edit: t('messageStream.phase_edit'),
    TodoWrite: t('messageStream.phase_todo'),
    Task: t('messageStream.phase_task'),
    Skill: t('messageStream.phase_skill'),
    Glob: t('messageStream.phase_glob'),
    WebSearch: t('messageStream.phase_webSearch'),
    WebFetch: t('messageStream.phase_webFetch'),
    NotebookEdit: t('messageStream.phase_notebook'),
  };
  return map[toolName] || (toolName ? t('messageStream.phase_executeTool', { name: toolName }) : '');
}

function startElapsed() {
  stopElapsed();
  elapsedTimer = setInterval(() => {
    const start = run.value?.created_at ? parseTimestamp(run.value.created_at).getTime() : Date.now();
    const diff = Math.max(0, Math.floor((Date.now() - start) / 1000));
    elapsed.value = formatDuration(diff);
  }, 1000);
}

function stopElapsed() {
  if (elapsedTimer) clearInterval(elapsedTimer);
  elapsedTimer = null;
}

function formatDuration(totalSeconds) {
  if (!Number.isFinite(totalSeconds)) return '—';
  const diff = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(diff / 60)}:${String(diff % 60).padStart(2, '0')}`;
}

/* A terminal run has no clock anymore — show its real duration
   (created → completed) instead of a frozen 0:00. */
function setElapsedFromRun() {
  const r = run.value;
  if (!r?.created_at) { elapsed.value = '0:00'; return; }
  const start = parseTimestamp(r.created_at).getTime();
  const end = r.completed_at ? parseTimestamp(r.completed_at).getTime()
    : (r.updated_at ? parseTimestamp(r.updated_at).getTime() : Date.now());
  elapsed.value = formatDuration((end - start) / 1000);
}

function formatSize(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function toggleCharts() {
  showCharts.value = !showCharts.value;
}

// Normalize once for both chart requests and Markdown downloads. The API takes
// the run directory name, never the host's full path.
const reportDirectory = computed(() => reportDirectoryName(
  reportPath.value, run.value?.workspace_path || run.value?.run_dir,
));
let chartRequest = 0;
async function loadCharts() {
  const dirName = reportDirectory.value;
  if (!dirName) { chartData.value = {}; return; }
  const request = ++chartRequest;
  chartFailed.value = false;
  chartLoading.value = true;
  try {
    const data = await api.getChartData(dirName);
    if (request === chartRequest) chartData.value = data || {};
  } catch {
    if (request === chartRequest) chartFailed.value = true;
  } finally {
    if (request === chartRequest) chartLoading.value = false;
  }
}

// Completed snapshots may arrive without an event history. Fetch once per
// completed run, ignore any late responses from a previous selection.
watch([viewingRun, runId, completed, reportDirectory], () => {
  chartRequest++;
  chartData.value = null;
  chartFailed.value = chartLoading.value = false;
  showCharts.value = true;
  if (viewingRun.value && completed.value && reportDirectory.value) loadCharts();
});

watch(viewingRun, () => workbench.value?.closest('main')?.scrollTo(0, 0), { flush: 'post' });

async function start() {
  if (!canCreate.value) return;
  creatingRun.value = true;
  createError.value = '';
  runActionError.value = '';
  const target = props.analysisTarget;
  const payload = {
    userQuestion: userQuestion.value,
    sceneName: sceneName.value || undefined,
    reportLanguage: reportLanguage.value,
    harness: props.harness || 'claude',
    analysisIntent: analysisIntent.value,
    ontologyMode: ONTOLOGY_INTENTS.includes(analysisIntent.value)
      ? ontologyMode.value : undefined,
    ontologyScene: ONTOLOGY_INTENTS.includes(analysisIntent.value)
      && (ontologyMode.value === 'reuse' || ontologyMode.value === 'extend')
      ? (sceneName.value || undefined) : undefined,
    enhancement: analysisIntent.value === 'deep-diagnosis' ? enhancement.value : 'off',
  };
  startedHarness.value = payload.harness;

  if (maxTurns.value > 0) payload.maxTurns = maxTurns.value;
  if (modelSel.value) payload.model = modelSel.value;
  if (permSel.value) payload.permissionMode = permSel.value;
  if (useOnlineSource.value && selectedOnlineSources.value.length > 0) {
    // The backend pulls the named source(s) first; no data path is sent.
    const { range } = onlineRange.value;
    if (selectedOnlineSources.value.length > 1) {
      if (range && selectedOnlineSources.value.some((source) => !source.time_range)) {
        // Table tools reject a time range. Only send it to windowed sources.
        payload.sources = selectedOnlineSources.value.map((source) => ({
          sourceId: source.source_id, range: source.time_range ? range : undefined,
        }));
      } else {
        payload.sourceIds = selectedOnlineSources.value.map((source) => source.source_id);
      }
      // Multiple sources on a stability report must be time-axis merged, not
      // silently reduced to one primary table.
      if (analysisIntent.value === 'stability-report') payload.preprocessingMode = 'integrate_merge';
    } else {
      payload.sourceId = selectedOnlineSources.value[0].source_id;
    }
    if (range && !payload.sources) payload.sourceRange = range;
  } else if (target?.mode === 'multi') {
    payload.dataPaths = target.files.map(f => (typeof f === 'string' ? f : f.path));
  } else if (target?.mode === 'folder') {
    payload.folderPath = target.path;
  } else if (target) {
    payload.dataPath = target.file.path;
  }

  if (lineId.value) {
    const asRef = ({ asset_id, version }) => ({ asset_id, version });
    payload.lineId = lineId.value;
    payload.knowledgePolicy = {
      mode: knowledgeMode.value,
      own_line: knowledgeMode.value === 'on_demand' && ownLine.value,
      references: effectiveReferences.value.map(asRef),
      ...(knowledgeMode.value === 'on_demand' && sharedRetrieval.value
        ? { shared: { enabled: true, kinds: ['experience', 'memory_excerpt'], limit: 5 } } : {}),
    };
    payload.datasetRefs = datasets.value.map(asRef);
  }

  try {
    const data = await api.startDiagnosis(payload);
    viewingRun.value = true;
    started.value = true;
    currentPhase.value = '';
    progressPct.value = 0;
    setRunStatusLocally(data.runId, {
      name: data.name,
      scene_name: data.name,
      harness: payload.harness,
      line_id: payload.lineId ?? null,
      knowledge_policy: payload.knowledgePolicy ?? null,
      dataset_refs: payload.datasetRefs ?? [],
      status: 'pending',
      engineStatus: 'pending',
    });
    // The WebSocket subscription only observes snapshots/events. The legacy
    // SSE stream starts pending runs, so do not use it for this preview flow.
    subscribeRun(data.runId);
    emit('started', data.runId);
    try {
      await hydrateRun(data.runId);
    } catch (err) {
      runActionError.value = runErrorText(err);
    }
    if (!payload.lineId) await executePending();
  } catch (err) {
    createError.value = runErrorText(err);
  } finally {
    creatingRun.value = false;
  }
}

function runErrorText(err) {
  const messages = {
    KNOWLEDGE_SOURCE_UNAVAILABLE: 'lines.runSourceUnavailable',
    KNOWLEDGE_ISOLATION_REQUIRED: 'lines.localGate',
    KNOWLEDGE_UNAVAILABLE_ON_HARNESS: 'lines.engineGate',
    KNOWLEDGE_RESUME_UNSUPPORTED: 'lines.resumeUnsupported',
    LINE_FORBIDDEN: 'lines.actionUnavailable',
    LINE_INPUT_UNAVAILABLE: 'lines.inputUnavailable',
  };
  // A refused online pull carries its own safe message and correction hint.
  if (typeof err?.code === 'string' && err.code.startsWith('LINEAPI_') && err.message) {
    return err.hint ? `${err.message} — ${err.hint}` : err.message;
  }
  const base = t(messages[err.code] || 'lines.runActionError');
  return err?.hint ? `${base} — ${err.hint}` : base;
}

async function executePending() {
  if (executing.value || executionGate.value || !pending.value || !run.value?.run_id) return;
  const id = run.value.run_id;
  executing.value = true;
  runActionError.value = '';
  try {
    await api.executeDiagnosis(id);
    await hydrateRun(id);
  } catch (err) {
    if (runId.value === id) runActionError.value = runErrorText(err);
  } finally {
    executing.value = false;
  }
}

async function stop() {
  const id = runId.value;
  if (!id) return;
  runActionError.value = '';
  try {
    await api.stopDiagnosis(id);
    setRunStatusLocally(id, { status: 'stopped', engineStatus: 'stopped' });
  } catch (err) {
    if (runId.value === id) runActionError.value = runErrorText(err);
  }
}

async function retryDiagnosis() {
  const id = runId.value;
  if (!id || sharedRun.value) return;
  runActionError.value = '';
  try {
    await api.continueDiagnosis(id);
    if (runId.value === id) markRunContinuing();
  } catch (err) {
    if (runId.value === id) runActionError.value = runErrorText(err);
  }
}

function respondHITL(approved) {
  if (hitlId.value) api.respondHITL(hitlId.value, approved).catch(() => {});
}

function openReport() {
  if (reportPath.value) emit('view-report', reportPath.value);
}

async function downloadReportMD() {
  if (!reportPath.value) return;
  const currentRunName = reportDirectory.value;
  if (!currentRunName) return;
  runActionError.value = '';
  try {
    const data = await api.getReport(encodeURIComponent(currentRunName));
    if (!data?.content) throw new Error('Missing report');
    const blob = new Blob([data.content], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `diagnostic-report-${currentRunName}.md`;
    a.click();
    URL.revokeObjectURL(url);
  } catch {
    if (reportDirectory.value === currentRunName) runActionError.value = t('diagnosis.reportDownloadError');
  }
}

async function onAnswer({ questionId, toolUseId, answers }) {
  const id = runId.value;
  if (!id) return;
  dismissedQuestionId.value = questionId || currentQuestion.value?.questionId || null;
  runActionError.value = '';
  try {
    await api.submitAnswer(id, questionId, toolUseId, answers);
  } catch (err) {
    if (runId.value !== id) return;
    dismissedQuestionId.value = null;
    runActionError.value = runErrorText(err);
  }
}

function onSkipQuestion() {
  dismissedQuestionId.value = currentQuestion.value?.questionId || null;
}

async function submitHilResponse(response) {
  const hil = pendingHil.value;
  const id = runId.value;
  if (!id || !hil) return;
  hilSubmitting.value = true;
  runActionError.value = '';
  try {
    await api.submitRunHil(id, hil.hilId, response);
  } catch (err) {
    if (runId.value !== id || pendingHil.value?.hilId !== hil.hilId) return;
    if (err?.status === 404 || err?.code === 'HIL_NOT_FOUND') clearPendingHil(id);
    runActionError.value = t('hil.submitFailed', { error: err?.message || String(err) });
  } finally {
    hilSubmitting.value = false;
  }
}

function onHilSubmit(response) {
  return submitHilResponse(response);
}

function onHilCancel() {
  return submitHilResponse({ cancelled: true });
}

async function onSendMessage(message, resume = false) {
  const id = runId.value;
  if (!id) return;
  runActionError.value = '';
  try {
    await api.sendChat(id, message);
    if (resume && runId.value === id) subscribeRun(id);
  } catch (err) {
    if (runId.value === id) runActionError.value = runErrorText(err);
  }
}

function markRunContinuing() {
  if (!runId.value) return;
  setRunStatusLocally(runId.value, {
    status: 'running',
    engineStatus: 'running',
    score: null,
    judge_verdict: null,
    report_path: null,
    error_message: '',
  });
  subscribeRun(runId.value);
}

let runRequest = 0;
async function openRun(rid) {
  const request = ++runRequest;
  runActionError.value = '';
  viewingRun.value = true;
  started.value = true;
  try {
    await hydrateRun(rid);
  } catch (err) {
    if (request !== runRequest) return;
    // The run was deleted (or never existed) — go back to the task list
    // instead of leaving a zombie "Pending" detail page open.
    console.warn('Run not hydratable, returning to task list:', rid, err?.message || err);
    missingRunId.value = rid;
    goBack();
    return;
  }
  if (request !== runRequest) return;
  missingRunId.value = null;
  subscribeRun(rid);
}

function goBack() {
  runRequest++;
  emit('close-run');
  clearActiveRun();
  runActionError.value = '';
  viewingRun.value = false;
  started.value = false;
  currentPhase.value = '';
  progressPct.value = 0;
  stopElapsed();
}

function onViewReport(path) {
  emit('view-report', path);
}

function goToData() {
  emit('go-data');
}

watch(() => props.analysisTarget, (target) => {
  runRequest++;
  viewingRun.value = false;
  started.value = false;
  currentPhase.value = '';
  progressPct.value = 0;
  createError.value = '';
  clearActiveRun();
  // The line picker serves the online-source path too, so it loads without a data target.
  loadProductionLines();
  if (target?.mode === 'file' && !sceneName.value) {
    sceneName.value = target.file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9]/g, '_');
  } else if (target?.mode === 'folder' && !sceneName.value) {
    sceneName.value = target.name || '';
  }
}, { immediate: true });

watch(() => props.autoRunId, (newRunId) => {
  if (newRunId && (!viewingRun.value || run.value?.run_id !== newRunId)) openRun(newRunId);
}, { immediate: true });

watch(events, (nextEvents) => {
  const latestQuestion = [...nextEvents].reverse().find(ev => ev.type === 'question');
  const latestQuestionResult = [...nextEvents].reverse().find(ev => ev.type === 'question_result');
  const latestComplete = [...nextEvents].reverse().find(ev => ev.type === 'complete');
  const latestError = [...nextEvents].reverse().find(ev => ev.type === 'error');
  const phaseFromStep = latestTaskStep.value;
  const phaseFromTool = detectPhase(latestToolName.value);

  if (latestQuestion && latestQuestion.data?.questionId !== dismissedQuestionId.value) {
    dismissedQuestionId.value = null;
  }
  if (latestQuestionResult) {
    dismissedQuestionId.value = null;
  }

  if (latestComplete || latestError) {
    currentPhase.value = '';
    progressPct.value = 100;
  } else if (phaseFromStep) {
    currentPhase.value = phaseFromStep;
    progressPct.value = Math.min(92, Math.max(progressPct.value, 65));
  } else if (phaseFromTool) {
    currentPhase.value = phaseFromTool;
    progressPct.value = Math.min(90, progressPct.value + 3);
  } else if (isAwaitingInput.value) {
    currentPhase.value = t('diagnosis.waitingUserAnswer');
    progressPct.value = Math.max(progressPct.value, 75);
  } else if (isHydrating.value) {
    currentPhase.value = t('diagnosis.syncingState');
    progressPct.value = Math.max(progressPct.value, 15);
  } else if (isRunning.value) {
    currentPhase.value = t('diagnosis.waitingNext');
    progressPct.value = Math.min(88, Math.max(progressPct.value, 20));
  }

  const questionStillPending = latestQuestion
    && (!latestQuestionResult || (latestQuestionResult._seq ?? -1) < (latestQuestion._seq ?? -1))
    && !latestComplete
    && !latestError
    && isAwaitingInput.value;

  if (questionStillPending) {
    currentPhase.value = t('diagnosis.waitingUserAnswer');
    progressPct.value = Math.max(progressPct.value, 75);
  }
}, { deep: true, immediate: true });

// Only a genuinely running run needs a per-second clock. Awaiting-input and
// terminal views are static, and re-rendering them once a second made the page
// look frozen to automation and wasted frames. Terminal runs show their real
// duration once instead.
watch([isRunning, () => run.value?.created_at], ([running]) => {
  if (running) startElapsed();
  else {
    stopElapsed();
    setElapsedFromRun();
  }
}, { immediate: true });

onMounted(() => {
  // connect/disconnect is managed centrally by App.vue
  // Only refresh catalog data when entering this page
  refreshCatalog();
  refreshOntologyScenes();
  loadDataSources();
});

async function refreshOntologyScenes() {
  try {
    const store = await api.listOntologyStore();
    ontologyScenes.value = Object.keys(store?.scenes || {});
  } catch { ontologyScenes.value = []; }
}

onUnmounted(() => {
  runRequest++;
  chartRequest++;
  stopElapsed();
});
</script>

<style scoped>
.line-scope { display: grid; gap: .55rem; padding: .8rem; border: 1px solid var(--border-strong); border-radius: 7px; background: var(--surface); }
.line-scope :is(h3, p) { margin: 0; }
.line-scope p { color: var(--text2); font-size: .85rem; }
.scope-head { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .45rem; }
.scope-head-actions { display: flex; flex-wrap: wrap; gap: .35rem; }
.scope-field { display: grid; gap: .3rem; font-size: .85rem; }
.scope-field select { width: 100%; min-width: 0; }
.scope-check { display: flex; align-items: center; gap: .4rem; font-size: .85rem; }
.online-source-list { display: grid; gap: .3rem; padding: .45rem .55rem; border: 1px solid var(--border); border-radius: 6px; background: var(--surface2); }
.line-scope, .scope-field, .online-source-list { grid-template-columns: minmax(0, 1fr); overflow-wrap: anywhere; }
.online-window {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 225px), 1fr));
  align-items: end; gap: 10px;
}
.online-window input { min-width: 0; color-scheme: dark; }
.scope-check input { flex: none; }
.online-source-item { cursor: pointer; flex-wrap: wrap; align-items: center; }
.online-source-item > span:first-of-type { flex: 1 1 140px; min-width: 0; }
.online-source-bound { font-size: .72rem; padding: .05rem .35rem; border-radius: var(--radius-xs); border: 1px solid var(--accent); color: var(--accent); }
.line-scope .hint.warn { color: var(--accent); }
.line-scope .scope-warning { color: var(--accent); }
.run-knowledge-region { flex-shrink: 0; min-height: 0; max-height: 48%; overflow: auto; }
.run-knowledge-pending { flex: 1; max-height: none; }
.pending-controls { margin-bottom: .65rem; }
.pending-controls .btn { justify-self: start; }
.run-knowledge-disclosure[open] :deep(.knowledge-panel) { margin-top: .45rem; }
.diagnosis-view {
  display: flex;
  flex-direction: column;
  gap: 14px;
  /* List mode: grow with content and let the page (main) scroll. A fixed
     100% height here collapsed the task table inside tiny windows and hid
     the ACTIVE rows behind the sticky group label. */
  min-height: 100%;
  height: auto;
  overflow: visible;
  padding-right: 2px;
}

.diagnosis-view-run {
  height: 100%;
  flex: 1;
  /* Keep a usable workspace in short windows: the page scrolls instead of
     collapsing the stream to zero height. */
  min-height: 480px;
  overflow: hidden;
  padding: 0;
}

.run-layout {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  gap: 12px;
  overflow: hidden;
}

.run-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.run-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  gap: 8px;
  /* A completed run can include the stream, report actions and multiple
     charts. Let them scroll together while the live controls stay in view. */
  overflow-y: auto;
  overflow-x: hidden;
}

.run-message-region {
  flex: 1;
  min-height: 200px;
  display: flex;
  overflow: hidden;
}

.run-message-region :deep(.message-stream) {
  flex: 1;
  min-height: 0;
}

.run-support-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.run-footer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
  max-height: 45%;
  overflow-y: auto;
  padding-bottom: 12px;
}

.run-input-dock {
  margin-top: 0;
  flex-shrink: 0;
}

/* Nav */
.dv-nav {
  display: flex; align-items: center; gap: 12px;
  margin-bottom: 2px;
}
.dv-nav button { flex: none; }
.dv-nav-title { font-size: 14px; font-weight: 600; color: var(--text); min-width: 0; white-space: nowrap; text-overflow: ellipsis; overflow: hidden; }
.dv-nav-id { font-size: 11px; color: var(--text2); font-family: monospace; background: var(--surface2); padding: 2px 8px; border-radius: 4px; }

/* ========== Data Source ========== */
.ds-card {
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 18px; margin-bottom: 0;
  box-shadow: var(--shadow-sm);
}
.ds-card-header { display: flex; align-items: center; gap: 12px; }
.ds-info { min-width: 0; overflow-wrap: anywhere; }
.ds-icon { font-size: 22px; }
.ds-title { font-size: 14px; font-weight: 600; }
.ds-sub { font-size: 12px; color: var(--text2); margin-top: 2px; font-family: monospace; }

/* ========== Control Bar ========== */
.ctrl-bar { margin-bottom: 2px; }
.ctrl-form {
  container-type: inline-size;
  display: flex; flex-direction: column; gap: 10px;
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 18px;
  box-shadow: var(--shadow-sm);
}

/* ========== Agent Workbench: intent cards ========== */
.wb-block { display: flex; flex-direction: column; gap: 8px; }
.wb-label { font-size: 12px; font-weight: 600; color: var(--text2); letter-spacing: .3px; }
.wb-intent-grid {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px;
}
.wb-intent-card {
  display: grid; grid-template-columns: 18px minmax(0, 1fr); align-items: center; align-content: start; gap: 5px;
  min-width: 0; overflow-wrap: anywhere;
  text-align: left; cursor: pointer;
  background: var(--surface-soft); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 12px 14px;
  transition: border-color .15s, background .15s, transform .15s;
  font-family: inherit; color: var(--text);
}
.wb-intent-card:hover { border-color: color-mix(in srgb, var(--accent) 45%, var(--border)); transform: translateY(-1px); }
.wb-intent-card.active {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, var(--surface));
  box-shadow: inset 3px 0 0 var(--accent);
}
.wb-intent-icon { font-size: 16px; color: var(--accent); line-height: 1; text-align: center; }
.wb-intent-name { font-size: 13px; font-weight: 600; }
.wb-intent-card.active .wb-intent-name { color: var(--accent); }
.wb-intent-desc { grid-column: 1 / -1; font-size: 12px; line-height: 1.5; color: var(--text2); }
.wb-note { margin: 0; font-size: 12px; line-height: 1.6; color: var(--text2); }
.wb-selection { display: none; color: var(--text); }
@container (max-width: 810px) {
  .wb-intent-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@container (max-width: 500px) {
  .wb-intent-grid { gap: 6px; }
  .wb-intent-card { min-height: 46px; align-content: center; padding: 8px; }
  .wb-intent-desc { display: none; }
  .wb-selection { display: block; }
  .ctrl-btn-go { width: 100%; justify-content: center; }
}
.wb-advanced { border: 1px dashed var(--border); border-radius: var(--radius); padding: 0; }
.wb-advanced summary {
  cursor: pointer; padding: 8px 12px; font-size: 12px; color: var(--text2);
  user-select: none; list-style-position: inside;
}
.wb-advanced summary:hover { color: var(--text); }
.wb-advanced[open] summary { border-bottom: 1px dashed var(--border); }
.ctrl-row.wb-advanced-row {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 175px), 1fr));
  padding: 10px 12px;
}
.ctrl-input, .ctrl-textarea {
  background: var(--surface-soft); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 10px 13px; color: var(--text);
  font-size: 13px; font-family: inherit; width: 100%;
}
.ctrl-input:focus, .ctrl-textarea:focus { outline: none; border-color: var(--accent); }
.ctrl-textarea { resize: vertical; min-height: 60px; }
.ctrl-row { display: flex; gap: 10px; align-items: flex-end; }
.turns-control { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.turns-label { font-size: 11px; color: var(--text2); text-transform: uppercase; letter-spacing: .5px; }
.ctrl-select {
  min-width: 0; appearance: none; text-overflow: ellipsis;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' fill='%238b949e' viewBox='0 0 16 16'%3E%3Cpath d='M8 11L3 6h10z'/%3E%3C/svg%3E");
  background-repeat: no-repeat; background-position: right 10px center; padding-right: 28px;
}
.ctrl-btn {
  display: inline-flex; align-items: center; gap: 6px;
  padding: 10px 20px; border: none; border-radius: var(--radius);
  font-size: 14px; font-weight: 600; cursor: pointer; transition: all .15s;
}
.ctrl-btn-go { background: var(--accent); color: var(--bg); }
.ctrl-btn-go:hover { opacity: .9; transform: translateY(-1px); }
.ctrl-btn-go:disabled { opacity: .4; cursor: not-allowed; transform: none; }

/* ========== Status Bar ========== */
.status-bar {
  display: flex; align-items: center; gap: 16px;
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 14px 18px; margin-bottom: 0;
  box-shadow: var(--shadow-sm);
}
.status-left { display: flex; align-items: center; gap: 8px; }
.status-dot { width: 8px; height: 8px; border-radius: 50%; flex-shrink: 0; }
.status-dot.dot-green { background: var(--green); }
.status-dot.dot-red { background: var(--red); }
.status-dot.dot-blue { background: var(--accent); }
.status-dot.dot-blue.pulse { animation: dotPulse 1.5s infinite; }
.status-dot.dot-gray { background: var(--text2); }
.status-label { font-size: 14px; font-weight: 600; }
.status-run-id { font-size: 11px; color: var(--text2); font-family: monospace; background: var(--surface2); padding: 2px 8px; border-radius: 4px; }
.status-metrics { display: flex; flex-wrap: wrap; gap: 4px 16px; flex: 1; justify-content: center; }
.smetric { display: flex; align-items: center; gap: 4px; }
.sm-val { font-weight: 600; font-size: 13px; font-variant-numeric: tabular-nums; color: var(--text); }
.sm-lbl { font-size: 10px; color: var(--text2); text-transform: uppercase; }
.sm-time .sm-val { color: var(--yellow); }
/* Bounded event window: amber signals "showing a slice, not everything". */
.sm-window .sm-val { color: var(--yellow); }
.sm-window { cursor: help; }
.stop-btn {
  padding: 6px 14px; background: color-mix(in srgb, var(--red) 10%, transparent); color: var(--red);
  border: 1px solid color-mix(in srgb, var(--red) 28%, transparent); border-radius: 10px; font-size: 12px;
  font-weight: 600; cursor: pointer; transition: all .15s;
}
.stop-btn:hover { background: color-mix(in srgb, var(--red) 16%, transparent); }

/* ========== Phase Bar ========== */
.phase-bar {
  display: flex; align-items: center; gap: 10px;
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 12px 16px; margin-bottom: 0;
  box-shadow: var(--shadow-sm);
}
.phase-icon { font-size: 16px; }
.phase-text { font-size: 12px; color: var(--text2); overflow-wrap: anywhere; }
.phase-progress-track {
  flex: 1; height: 3px; background: var(--surface2); border-radius: 2px; overflow: hidden;
}
.phase-progress-fill {
  height: 100%; border-radius: 2px; transition: width .5s ease;
  background: linear-gradient(90deg, var(--accent2), var(--accent));
}

@keyframes dotPulse {
  0%, 100% { box-shadow: 0 0 0 0 var(--accent); }
  50% { box-shadow: 0 0 0 4px transparent; }
}

/* ========== Completion Banner ========== */
.result-banner {
  display: flex; align-items: center; gap: 16px;
  padding: 20px; border-radius: var(--radius); margin-top: 8px;
  box-shadow: var(--shadow-sm);
}
.banner-pass { background: color-mix(in srgb, var(--green) 8%, var(--surface)); border: 1px solid color-mix(in srgb, var(--green) 22%, var(--border)); }
.banner-warn { background: color-mix(in srgb, var(--yellow) 8%, var(--surface)); border: 1px solid color-mix(in srgb, var(--yellow) 22%, var(--border)); }
.banner-fail { background: color-mix(in srgb, var(--red) 8%, var(--surface)); border: 1px solid color-mix(in srgb, var(--red) 22%, var(--border)); }
.rb-icon {
  flex: none;
  width: 40px; height: 40px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  font-size: 20px; font-weight: 700;
}
.banner-pass .rb-icon { background: color-mix(in srgb, var(--green) 16%, transparent); color: var(--green); }
.banner-warn .rb-icon { background: color-mix(in srgb, var(--yellow) 16%, transparent); color: var(--yellow); }
.banner-fail .rb-icon { background: color-mix(in srgb, var(--red) 16%, transparent); color: var(--red); }
.rb-title { font-size: 16px; font-weight: 700; }
.rb-info, .rb-error { min-width: 0; overflow-wrap: anywhere; }
.rb-meta { display: flex; flex-wrap: wrap; gap: 4px 16px; font-size: 13px; color: var(--text2); margin-top: 4px; }
.rb-score { color: var(--green); font-weight: 600; }
.rb-verdict { font-weight: 600; }
.rb-error { color: var(--red); font-family: monospace; font-size: 12px; }
.rb-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.rb-btn {
  padding: 8px 20px; border-radius: 6px; font-size: 13px;
  font-weight: 600; cursor: pointer; border: none; transition: all .15s;
}
.rb-btn-primary { background: var(--accent); color: var(--bg); }
.rb-btn-primary:hover { background: var(--accent-bright); }
.rb-btn-md { background: color-mix(in srgb, var(--accent) 10%, transparent); color: var(--accent); border: 1px solid color-mix(in srgb, var(--accent) 26%, transparent); }
.rb-btn-md:hover { background: color-mix(in srgb, var(--accent) 16%, transparent); }
.rb-btn-retry { background: color-mix(in srgb, var(--red) 10%, transparent); color: var(--red); border: 1px solid color-mix(in srgb, var(--red) 26%, transparent); }
.rb-btn-retry:hover { background: color-mix(in srgb, var(--red) 16%, transparent); }
.rb-hint { font-size: 12px; color: var(--text2); margin-top: 8px; font-style: italic; }

/* ========== HITL Overlay ========== */
.hitl-overlay {
  position: fixed; inset: 0; background: rgba(0,0,0,.45);
  display: flex; align-items: center; justify-content: center;
  z-index: 1000; backdrop-filter: blur(4px);
}
.hitl-dialog {
  background: var(--surface); border: 1px solid var(--border);
  border-radius: var(--radius); padding: 24px;
  max-width: 560px; width: 90%; max-height: 90dvh; overflow: auto; overflow-wrap: anywhere; box-shadow: var(--shadow-lg);
}
.hitl-header { display: flex; align-items: center; gap: 12px; margin-bottom: 16px; }
.hitl-icon { font-size: 28px; }
.hitl-title { font-size: 16px; font-weight: 700; }
.hitl-risk {
  display: inline-block; padding: 3px 10px; border-radius: 4px;
  font-size: 11px; font-weight: 700; letter-spacing: .5px; margin-bottom: 12px;
}
.risk-HIGH, .risk-SERIOUS { background: color-mix(in srgb, var(--red) 14%, transparent); color: var(--red); }
.risk-MEDIUM, .risk-WARN { background: color-mix(in srgb, var(--yellow) 14%, transparent); color: var(--yellow); }
.hitl-desc { font-size: 13px; color: var(--text); margin-bottom: 12px; line-height: 1.5; }
.hitl-dialog pre {
  background: var(--surface-soft); color: var(--red); padding: 12px; border-radius: 10px;
  font-size: 12px; font-family: 'SF Mono', monospace; white-space: pre-wrap;
  word-break: break-all; margin-bottom: 20px; border: 1px solid color-mix(in srgb, var(--red) 24%, var(--border));
}
.hitl-actions { display: flex; flex-wrap: wrap; gap: 12px; justify-content: flex-end; }
.hitl-btn {
  padding: 10px 24px; border: none; border-radius: var(--radius);
  font-size: 14px; font-weight: 600; cursor: pointer; transition: all .15s;
}
.hitl-deny { background: color-mix(in srgb, var(--red) 12%, transparent); color: var(--red); border: 1px solid color-mix(in srgb, var(--red) 50%, var(--border)); }
.hitl-deny:hover { background: color-mix(in srgb, var(--red) 20%, transparent); }
.hitl-approve { background: var(--accent); color: var(--bg); }
.hitl-approve:hover { opacity: .9; transform: translateY(-1px); }

.chart-dashboard { margin: 0; }
.chart-dashboard .card-title { flex-wrap: wrap; font-size: 12px; letter-spacing: .04em; color: var(--text2); }
.chart-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 12px;
}
.chart-cell { min-height: 300px; min-width: 0; }
.chart-cell-full { grid-column: 1 / -1; }
.chart-cell-half { grid-column: span 1; }

@media (max-width: 900px) {
  .diagnosis-view-run {
    padding: 0;
  }

  .status-bar {
    flex-wrap: wrap;
    justify-content: space-between;
  }

  .status-metrics {
    order: 3;
    flex-basis: 100%;
    justify-content: flex-start;
    flex-wrap: wrap;
    gap: 4px 12px;
  }

  .phase-bar {
    flex-wrap: wrap;
  }

  .chart-grid {
    grid-template-columns: 1fr;
  }

  .chart-cell-half {
    grid-column: 1 / -1;
  }
}
@media (max-width: 560px) {
  .ctrl-form, .result-banner, .status-bar, .chart-dashboard { padding: 10px; }
  .status-bar, .dv-nav, .run-layout, .diagnosis-view { gap: 8px; }
  .dv-nav-id { display: none; }
  .result-banner { align-items: flex-start; gap: 8px; }
  .rb-icon { width: 24px; height: 24px; font-size: 15px; }
  .rb-btn { padding: 9px 12px; }
  .chart-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
