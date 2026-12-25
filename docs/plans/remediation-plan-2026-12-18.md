# 遗留问题核实与修复计划（2026-12-18）

- Status: 已实施（2026-12-18，用户批准执行全部项含 CI 变更）；验收见 §7
- Date: 2026-12-18
- Scope: backend（watchdog / 路由 / 回写 / 本体服务）、skills（data-processor / vlm / reporter / orchestrator / diagnostician）、tests、CI
- Related: `AGENTS.md`、`docs/acceptance/production-readiness-round5-2026-12-13.md`、`docs/ontology-management.md`、`docs/human-review.md`

## 0. 核实结论（逐条代码 / 运行实证）

| # | 问题 | 核实结论 | 关键证据 |
|---|---|---|---|
| 1 | 深度诊断在弱模型下因 HtmlVisualizer 子代理停滞无法终态 | **真实**（机制比原描述更具体） | run `9257ab5a`：`wait` 结果 `HtmlVisualizer [task] — 28m4s · 60 req · no output since launch`；最后事件 19:16:10 / 19:20:18 / 19:23:24 全是 `wait`；`--max-time=7200` 到点。看门狗 `diagnosis-engine.mjs:26`（10 分钟阈值）只看**父流** `lastEventTs`，而 `wait` 轮询每 ~4 分钟刷新它 → 永不触发；且 `:100` 只发 informational `run_stalled`，**不中止**。协议 F2 只规定"轮询时检查产物"，**没有子代理停滞处置规则** |
| 2 | 质量门 2 个 critical（dual-drive 投影 + VLM 降级署名），Judge 仍 92 | **真实**（两处根因 + 一处放大器） | `02_processed/anomaly_report.json`：`dual_drive_analysis.cross_domain_links = []`；线索在 `summary.dual_drive_drift_links`（2 条，**无脚本产出者**，LLM 写入）与 summary 文本。`data-processor-finalize.mjs:919-940` `projectDualDrive()` 只投影 `dual_drive_diagnostic_layer.linkage`（本 run 不存在）→ 投影为空。`03_figures/visual_analysis.json`：`observation_mode=metadata_backed_inference`、`analysis_provenance.source_agent=vlm-visual-analyzer`、`vlm_dispatched` **字段缺失**；gate 把 metadata 模式一律按"未派发 VLM"要求 `source_agent=data-processor`。诊断者写了 `04_diagnostics/quality_gate_conflicts.md` 后继续，Judge 给 92；CP-5 的 "quality-check" 只是 prompt 约束，**后端不校验** |
| 3 | 事件日志缺 reporter `agent_complete` | **真实**（且隐藏 1 个误报） | `pipeline-log-check.mjs` 对 run `9257ab5a`：3 个 critical `AGENT_START_MISSING`（context-builder / reporter / report-reviewer）+ 2 个 warning `MANIFEST_LOG_COMPLETION_MISMATCH`（context_builder / reporter）。**context-builder 是误报**：本 run 走了确定性 fast-reuse（事件流 seq 61 `ontology_store.mjs reuse`），根本没有派发 context-builder；但 `01_ontology/ontology.json` 存在 → 检查器要求 agent_start。reporter 被 `task` 派发却 `agent_start/agent_complete` 全缺（其 `SKILL.md:48-61` 标了 MANDATORY）。事件是 agent 手工调 `append-pipeline-event.mjs` 追加，后端不校验 |
| 4 | `/api/ontology/candidates` 是 O(workspace) 扫描（2684 目录 → 14.5s） | **真实** | `app/backend/src/services/ontology.service.mjs:1315` `listCandidates`：`readdirSync(RUNS_DIR)` 后对每个目录 `statSync + readFileSync + JSON.parse + hashOf(sha256) + manifest 读取`，无缓存、无限流。实测 14.5s（2684 目录）；并发压测时越 30s 超时（`ontology-api.e2e.test.mjs:203`，单独跑通过） |
| 5 | 经验沉淀只覆盖 quick-screen/online-diagnosis/stability-report；深度诊断与 DOE 不产出 observation | **真实，但原表述需修正** | `app/backend/src/services/knowledge-writeback.service.mjs:10-13` `deterministicArtifact` **只有 2 项**：`quick-screen`、`stability-report`。**`online-diagnosis` 不在 SQLite 观测通道**（只在产线记忆文件层，靠已修的 EXTRACTORS 别名覆盖）。`deep-diagnosis`/`doe-analysis` 无映射。DOE 的 `02_analysis/effect_table.json` 是脚本产物（`analyze.py`）→ 可安全纳入；深度诊断结论是 LLM 产物，按设计只能走 `memory_propose` → HITL，但当前协议**不要求**深度诊断调用 propose（run `9257ab5a` 只 search 未 propose） |
| 6 | 本体 HTTP 读取面无产线隔离 | **真实** | `app/backend/src/routes/ontology.routes.mjs` 全文无 `line_id/lineId/sceneVisibleToLine/requireLine`；`ontology.service.mjs` 的 `overview/assets/candidates` 无过滤；只有工具层 `app/backend/src/tools/modules/ontology.mjs:98-99` 调 `sceneVisibleToLine`（`knowledge-promote.service.mjs:55-65`：无主 legacy 场景对所有线可见，有主场景仅本线可见）。即：任意登录用户可经 HTTP 读到其它线的有主本体 |
| 7 | 增强链路（E0–E8）本轮未覆盖 | **真实** | `app/backend/src/services/diagnosis.service.mjs:2189-2198` `triggerEnhancement` 要求 `status==='completed'` 且有 `report.md`；本轮 3 个 deep-diagnosis run 终态是 stopped/failed；库中 5 个 completed deep-diagnosis 工作区**都只有 report.md**（验收占位），无基线产物 → 未触发。增强技能自带 python 电池 `industrial-analysis-enhance-auto/tests/run_tests.py` 未在验收中运行 |
| 8 | CI 不跑 Python 电池 | **真实（数量需修正为 21）** | `.github/workflows/ci.yml` 只有 3 个 job：`backend`（node --test）、`scripts`（4 个 node 守卫）、`secret-scan`。`scripts/run-all-tests.mjs:40-58` 的 `RUNTIME_BATTERY_ALLOWLIST` 共 **21 条**（18 个 `run_tests.py` + 3 个独立 `test_*.py`）——此前口头说的 "26" 不准确。另有本机阻塞：**23 个** skill 测试文件用 `subprocess.run(..., text=True)` 捕获 node 的 UTF-8 输出，在 GBK Windows 控制台抛 `UnicodeDecodeError`（`industrial-sentinel/tests/run_tests.py` 已在本轮修复为 `encoding='utf-8', errors='replace'`，其余 22 个未修） |

> 非本轮 8 项但已定位的历史问题（可在同一批顺手处理，见 §5 可选）：`METADATA_BACKED_SOURCE_MISSING`（与 #2 同源）、`/candidates` 性能（#4）、`diagnostic-quality-check.mjs` 中 `PRODUCT_STRATIFICATION_MISSING` 已于 2026-12-17 修复。

---

## 1. 修复方案

### P0-1 子代理停滞：可观测 + 可处置（问题 #1）

**根因**：子代理停滞对后端不可见（omp 内部）；看门狗只看父流且仅告警；协议无“停滞→止损”规则；弱模型放大停滞概率。

**改动**
1. `app/backend/src/engine/diagnosis-engine.mjs`
   - `classifyStall` 增加“进展事件”判定：把纯 `wait` 类事件（`payload.type === 'tool_use' && data.name === 'wait'` 及其 `tool_result`）从 `lastProgressTs` 计算中排除；保留 `lastEventTs` 用于诊断信息。
   - 新增 `stallAbortMinutes`（默认 = `max(3 × stallWarnMinutes, 30)`，可由 `config.diagnosis.stall_abort_minutes` 覆盖）：达到后对 run 执行 `stopRun(reason='RUN_STALLED')`，写入 `error_code: 'STALLED'` 与 `run_stalled_abort` 事件；终态为 `failed`（诚实，不伪造完成）。
2. `.claude/skills/industrial-analysis-auto/SKILL.md`（Token & Wait Discipline / F2）
   - 增加“Subagent stall rule”：`wait` 结果出现 `no output since launch` 且累计 ≥ 10 分钟 → 立刻 `stop` 该子代理；**最多重派 1 次**（缩小作用域）；仍失败 → 记录 `execution_policy.audit.skipped_stages`（`{stage, reason:'subagent_stalled'}`）并走降级路径：
     - Step 8 html-visualizer 停滞 → 写 `00_input/html_opt_out`（或 `skipped_stages` 记录）+ 在 `report.md` 明示“HTML 可视化因模型子代理停滞降级未生成”，然后继续 Step 9 finalize；
     - 其它子代理停滞 → 按对应 CP 的 fail 处置，不得静默跳过。
3. 模型档位（配置化，避免写死）：
   - `config/default.yaml` 增加 `omp.intent_models`（示例注释）与 `claude.intent_models`；`omp-client.mjs` / `claude-client.mjs` 在 spawn 时 `model = intentModels[analysisIntent] ?? model`。`diagnosis.service.mjs` 已有 `runIntent`，传给 `startDiagnosis`（若未传，补 `analysisIntent` 参数）。
   - `config/local.yaml`（未入库）建议为 `deep-diagnosis` 配更强模型；文档标注“弱模型不应用于 deep-diagnosis/派单”。

**验收**
- 单测（`engine-stall-watchdog.test.mjs` 扩展）：wait-only 事件流不刷新进展时间；`stallAbortMinutes` 到点触发 abort 并落 `error_code=STALLED`；正常事件流不触发。
- 协议测试（`test-skills.mjs` 或 skill 契约测试）：SKILL.md 含 subagent stall rule 关键词。
- 实机：用弱模型跑一次 deep-diagnosis，确认在阈值内自动 failed（STALLED）而不烧满 2h；用合格模型跑一次确认正常完成（如条件允许）。

---

### P0-2 修复两个质量门 critical 的根因（问题 #2）

**根因 A（dual-drive 投影）**：`data-processor-finalize.mjs:919-940` `projectDualDrive()` 只投影 `dual_drive_diagnostic_layer.linkage`；本 run 该层不存在，漂移通道线索只在 LLM 写的 `summary.dual_drive_drift_links`。
**根因 B（VLM 降级署名）**：VLM 子代理被派发但失败回退时，`visual_analysis.json` 未写 `vlm_dispatched` / 失败原因；gate 把 metadata 模式一律视为“未派发”，要求 `source_agent=data-processor`。
**放大器**：CP-5 的 quality-check 无机器强制；backend 完成钩子不跑质量门。

**改动**
1. **漂移通道确定性投影**（数据侧）
   - 在 `dp_toolkit.py` / `data-processor-finalize.mjs` 中，把**已确定性计算**的分布漂移相关性（`02_processed/expert_drift_regime_analysis.json` 或 `deep_drift_analysis.json` 中的 `pressure↔thickness` 等）投影为 `dual_drive_analysis.cross_domain_links` 的标准条目（含 `link`、`channel: 'drift'`、`projected_from`、统计量）。规则：
     - 仅在 `cross_domain_links` 为空时投影；
     - 条目字段固定：`{link, channel:'drift', statistic:{r_raw, r_baseline?, ccf_lag?, partial_r?}, projected_from}`；
     - 不读 LLM 文本（不解析 `summary`），只读确定性 JSON。
   - 若确定性漂移结果不存在 → 维持现状（gate 仍会报 critical，提示数据不足），不得伪造。
2. **VLM 降级署名契约**（技能侧 + gate）
   - `vlm-visual-analyzer` 的降级路径必须写：`vlm_dispatched: true`、`vlm_failure_reason: <code>|<text>`、`analysis_provenance.source_agent: 'vlm-visual-analyzer'`、`stage: 'metadata_backed_inference'`（或 `metadata_fallback`）。
   - 未派发 VLM 的路径（data-processor 自产）必须写：`vlm_dispatched: false`、`source_agent: 'data-processor'`。
   - `diagnostic-quality-check.mjs` 判定改为：
     ```
     vlmDispatched = visual.vlm_dispatched === true || (stage ∈ metadataModes && source_agent==='vlm-visual-analyzer' && !!vlm_failure_reason)
     vlmNotDispatched = visual.vlm_dispatched === false || (stage ∈ metadataModes && !vlmDispatched)
     if vlmNotDispatched → require source_agent==='data-processor'
     if vlmDispatched → require source_agent==='vlm-visual-analyzer' && vlm_failure_reason 非空
     ```
   - `pipeline-log-check.mjs` 的 `METADATA_BACKED_SOURCE_MISSING` 采用同一判定（抽成共享函数或将两条规则同步）。
   - 技能协议同步：`industrial-data-processor/SKILL.md`（降级产物必须写 `vlm_dispatched:false`）、`industrial-diagnostician` 的 `BUILD` 指引（vlm 派发前先看 `VISION_API_KEY` 是否可用，不可用时在派发 prompt 里要求记录失败原因）。
3. **CP-5 机器可见**（不改变阻塞语义，先可观测）
   - 完成钩子（`diagnosis.service.mjs` 完成分支）对 `deep-diagnosis` 调 `diagnostic-quality-check.mjs`（若存在 `04_diagnostics/diagnosis.json`），将 `{status, criticals, warnings}` 写入 `run_manifest.execution_policy.quality_gate` 与 `run_summary`（不阻断，等价于把现在只在 prompt 里的 CP-5 变成可审计字段）。
   - `diagnostic-quality-check.mjs` 的 `quality_gate_conflicts.md` 契约保留：若 main 决定豁免，必须写出 override 记录（`{code, reason, run_id}`）并在 `run_summary` 中披露；后续再决定是否升级为阻断。

**验收**
- 单测：`diagnostic-quality-check` 新判定（4 种组合：派发成功 / 派发失败回退带原因 / 未派发 / 缺字段缺原因 → 对应 pass/critical）；`projectDualDrive` 对漂移通道投影（fixture：cross_domain_links 空 + 漂移 JSON 存在 → 非空；两者都空 → 不写）。
- 回归：用本轮 run `9257ab5a` 的产物补齐 `vlm_dispatched:true`+原因（模拟）后，gate 不再报 `VLM_METADATA_SOURCE_INVALID`；补齐漂移投影后不再报 `DUAL_DRIVE_OUTPUT_WITHOUT_INPUT`。
- 实机：跑一次 quick-screen 的 dual-drive 场景（或直接对旧 run 重算 finalize 投影）确认 gate 通过。

---

### P0-3 流水线事件日志：消除误报 + 补齐强制点（问题 #3）

**根因**：(a) fast-reuse 路径无 context-builder，但日志检查按“有 ontology.json 就要 agent_start”判 → 误报；(b) reporter / report-reviewer 手工日志缺失；(c) 后端完成钩子不跑 `pipeline-log-check`，日志只是自检。

**改动**
1. `ontology_store.mjs` 的 `reuse()`：向 run 的 `01_ontology/` 写 `ontology_reuse.json`（`{contract_version:'ontology-reuse/1.0', reused_from: <store path>, scene_key, version, at}`），**确定性产物、不依赖 LLM**。
2. `pipeline-log-check.mjs`：当 `01_ontology/ontology_reuse.json` 存在（或 `ontology.json.provenance.reused_from` 存在）时，`context-builder` 改判为 `AGENT_START_EXEMPT_FAST_REUSE`（warning，不计 critical）；仅有 ontology.json 且无 reuse 标记时维持原判。
3. 编排器 dispatch prompt（`industrial-analysis-auto/SKILL.md` 的 Dispatch 段 + `references/orchestration-steps.md`）：在每个 `Agent({...})` prompt 顶部固定加两行：
   ```
   FIRST: node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" --event agent_start --agent <agent> --step <step>
   LAST:  node "$SHARED_PATH/scripts/append-pipeline-event.mjs" "$RUN_DIR" --event agent_complete --agent <agent> --step <step> --files <outputs>
   ```
   （与各子技能 SKILL.md 的 MANDATORY 段一致，消除“子代理没读到自己 SKILL”的漏记。）
4. 后端完成钩子：对 `deep-diagnosis` 完成时运行 `pipeline-log-check.mjs`（只读），把 `{validation, issues}` 写入 `run_manifest.execution_policy.event_log_check` 与 `run_summary`；**不阻断**（先观测）。

**验收**
- 单测：log-check 在 `ontology_reuse.json` 存在时不报 context-builder critical；不存在时仍报。
- 对 run `9257ab5a` 复跑：context-builder 的 `AGENT_START_MISSING` 消失（需先补写 reuse 标记才能验证，或改用新 run 实机验证）。
- 实机：跑一次 deep-diagnosis（fast 模式 + 合格模型），检查 `pipeline-log-check` 无 `AGENT_START_MISSING` / `MANIFEST_LOG_COMPLETION_MISMATCH`。

---

### P1-4 `/api/ontology/candidates` 增量索引（问题 #4）

**改动**（`app/backend/src/services/ontology.service.mjs`）
1. 引入候选索引缓存（进程内 `Map` + 落盘 `data/ontology_candidates_index.json`）：
   - 键：run 目录名；值：`{ontology_mtime_ms, ontology_size, content_sha256, scene_key, proposed_scene, adoptable, parse_error, validation_ok, summary_signals, run_mtime_ms}`。
   - 刷新：只 `readdirSync(RUNS_DIR)` 取名 + 对每个目录 `statSync(ontology.json)`；`mtime+size` 未变 → 复用缓存；新增/变更 → 重解析；消失 → 删除。**冷启动**（无索引）时做一次全量并落盘。
   - `limit` 语义：按 `mtime desc` 取前 `limit` 条后再做重字段（解析已缓存，`adoptable` 用缓存 sha）。
2. 缓存失效：`adopt` / `clone` / `delete` / `PUT assets` 等写操作后调用 `invalidateCandidatesCache()`（或由写入口统一 bump 一个 `store_epoch`）。
3. 观测：返回 `{ total, cached, scanned }` 供前端/测试断言。

**验收**
- 单测：3000 个合成 run 目录 → 首次 < 5s、二次（无变化）< 200ms；新增 1 个目录 → 仅重算 1 条；删除目录 → 从索引移除。
- `ontology-api.e2e.test.mjs:203` 在 2684 目录 + 并发负载下不再超时（30s 阈值内）。

---

### P1-5 经验沉淀覆盖补齐（问题 #5）

**改动**
1. `knowledge-writeback.service.mjs` `deterministicArtifact` 增加：
   - `'online-diagnosis': ['sentinel', 'alert.json']`（与 quick-screen 同契约，哨兵产物是确定性的）
   - `'doe-analysis': ['02_analysis', 'effect_table.json']`（脚本产物；`extractDoe` 已产 L3 `factor_effect`，且 `subject !== '__line__'` 过滤已满足）
2. 深度诊断（LLM 产物）保持“不自动入观测”的设计；补协议要求：
   - `industrial-reporter/SKILL.md`（或 orchestrator Step 9 前）加一条：完成后若本 run 有 `idd_memory` 工具，调用 `memory_propose` 提交 1–3 条高置信结论（`evidence_refs` 用 run 相对路径），不要求成功、失败不阻塞。
3. 文档：`AGENTS.md` / `docs/line-knowledge-api.md` 写清各通道覆盖矩阵（哪个意图进 SQLite 观测 / 文件层产线记忆 / 仅 HITL 提案）。

**验收**
- 单测（`line-memory.test.mjs` 或新 `knowledge-writeback.test.mjs`）：online-diagnosis 与 doe-analysis 的 run 完成后 `knowledge_observations` 有对应行；非上述意图不写。
- 实机：跑一次 online-diagnosis（已有 run 可重放）确认观测入库且 `memory_search` 可检索到 `local_observation`。

---

### P1-6 本体 HTTP 读取面产线隔离（问题 #6）

**改动**
1. `app/backend/src/services/ontology.service.mjs`：新增 `visibleScenesFor(actor)`（复用 `production-line.service` 的成员关系 + `knowledge-promote.service.sceneVisibleToLine`）：
   - admin → 全部；普通用户 → 其任一产线的 scene set ∪ 无主 legacy 场景（保持向后兼容，`sceneVisibleToLine` 同一语义）。
   - 返回 `{ visibleScenes: Set, ownsScene(sceneKey) }`。
2. `ontology.routes.mjs` 读取端点加过滤（`/overview`、`/assets`、`/candidates`、`/assets/:scene/:version`、`/assets/:scene/:version/{graph,metrics,provenance}`、`/diff` POST 等）；不在可见集内的 scene → 404（不泄露存在性）。写端点已 `adminOnly`，不动。
3. 前端本体管理页在过滤后自然只显示可见资产（无需改动；若有空态提示再加一句）。
4. 文档：`docs/ontology-management.md` 增加“可见性规则”一节。

**验收**
- 新单测（`ontology-api.e2e.test.mjs` 或 `tenancy-isolation.test.mjs` 扩展）：用户 A 的本体资产对用户 B 的 HTTP 读取返回 404；无主 legacy 场景仍可见；admin 全可见；B 用 `idd_ontology` 工具读取同样不可见（已有）。
- 回归：现有 `ontology-api.e2e.test.mjs` 25/25 仍通过（测试用单用户，场景无主或属自身）。

---

### P2-7 增强链路 E0–E8 验收补齐（问题 #7）

**改动**
1. 单测/电池：把 `industrial-analysis-enhance-auto/tests/run_tests.py` 纳入验收记录（本轮未跑；修完 §4 编码问题后本机可跑）。
2. E2E（backend）：新增 `app/backend/test/enhance-trigger.test.mjs`：
   - 构造 fixture run 目录（最小基线：`report.md` + `04_diagnostics/diagnosis.json` + `02_processed/data_analysis_conclusion.json` + `03_figures/` 一张 png，满足 enhance_orchestrator 的 E0 前置——以实现为准，先在实现时确认 E0 读取清单）。
   - 在隔离 DB 插入 `status='completed'` 的 run 行 → 调 `triggerEnhancement` → 等子进程退出 → 断言 `enhancement/` 产物（E1–E4 + physics bridge + enhanced html + review）生成且 `enhancement_triggered=1`。
3. 实机（可选，非 CI）：用合格模型跑一次 fast 模式 deep-diagnosis 至 completed，再 `POST /api/diagnosis/enhance/:runId` 验证。

**验收**
- 电池 ALL GREEN；新 e2e 通过；审计文档记录“E0–E8 已覆盖”。

---

### P2-8 Python 电池进 CI + 跨平台编码（问题 #8，CI 变更需用户批准）

**改动**
1. **编码修复（23 个文件）**：把 `.claude/skills/*/tests/*.py` 中的 `subprocess.run(..., text=True)` 统一改为 `text=True, encoding='utf-8', errors='replace'`（`industrial-sentinel/tests/run_tests.py` 已修）。可写一个一次性的 codemod 检查剩余文件；运行 `run-all-tests.mjs --no-backend` 本地验证 21 个电池。
2. **CI 新增 job**（`.github/workflows/ci.yml`）：
   - `python-batteries`（ubuntu-latest）：`actions/checkout` → `setup-node@v4 (24)` → `astral-sh/setup-uv@v5` → `node .claude/shared/scripts/uv_env_setup.mjs` → `node scripts/run-all-tests.mjs --no-backend`（或新增 `--batteries-only` 旗标只跑电池，避免重复 node 守卫），单步超时 30 min。
   - 与 `scripts` job 的 4 个 node 守卫不重复。
3. **文档**：`AGENTS.md` / `ci.yml:9` 注释把“18 python runtime batteries”更正为 `RUNTIME_BATTERY_ALLOWLIST` 的准确条目数（18 skill batteries + 3 standalone = 21 entries）。

**验收**
- 本地：`node scripts/run-all-tests.mjs --no-backend` 全绿（21 电池 + 4 守卫）。
- CI：PR 触发 `python-batteries` 通过；`secret-scan` / `backend` 不受影响。

---

## 2. 执行顺序

| 阶段 | 内容 | 说明 |
|---|---|---|
| M1（P0） | #1 停滞处置 · #2 两个 critical 根因 · #3 日志误报+强制点 | 互相独立，可并行；每个改动都带单测 |
| M2（P1） | #4 candidates 索引 · #5 回写覆盖 · #6 本体 HTTP 隔离 | #5/#6 改动小；#4 有性能测试 |
| M3（P2） | #7 E0–E8 验收 · #8 CI 电池（需批准） | #8 是唯一改 CI 流水线的项 |

## 3. 验收矩阵（每项完成后必须跑）

- `cd app/backend && npm test`（648，期望 0 失败；注意 `/candidates` 单测在 2684 目录并发下会超时 → #4 修完后应稳定）
- `node scripts/run-all-tests.mjs --no-backend`（21 电池 + 4 守卫）
- `node scripts/sync-harness-skills.mjs --check` + `node scripts/check-doc-numbers.mjs`
- 证据留存：每个 M 阶段跑一次实机 run（omp/qwen-flash 的 quick-screen 或 online-diagnosis 走 API），把 run_id 与验收脚本输出写入 `docs/acceptance/`（可选）

## 4. 非目标 / 明确不做

- 不把 depth-diagnosis 的 LLM 结论自动写入 `knowledge_observations`（设计边界：只能 HITL）。
- 不把质量门 criticals 立刻改成硬阻断（先可观测，阻断另议）。
- 不给 `execution.required_runner` 沙箱适配器（多租户议题，独立计划）。
- 不改 RAG 引擎内部（其绑定修复已于 2026-12-17 完成）。

## 5. 风险与回退

- **#1 的 abort 阈值**：过激进会误杀长工具调用（如图表生成）；默认 30 min + 可配置，先只对 `stalled` 生效（只看非 wait 事件）。
- **#2 的漂移投影**：必须只读确定性 JSON，不解析 LLM 文本；投影字段结构要兼容现有 `dual_drive_analysis.cross_domain_links` 消费者（前端/报告未读取它，只有 gate 读）。
- **#3 的 reuse 标记**：只增文件，不改现有 ontology.json；旧 run 无标记时维持旧判（只影响新 run）。
- **#4 的索引**：索引损坏/缺失时回退到全量扫描并重建（fail-open），不阻塞接口。
- **#6 的向后兼容**：无主 legacy 场景继续可见（与工具层 `sceneVisibleToLine` 一致）；admin 全可见。
- **#8 的 CI 改动**：单 job 可能拖慢 PR；可设 `if: github.event_name == 'pull_request'` 或 nightly 先跑，待稳定再全量。

## 6. 附：本轮验收脚本（可直接复跑）

- `tmp/api-sweep.mjs`：55 端点 API 面扫描
- `tmp/intent-matrix.mjs`：7 意图矩阵（API 发起 + 契约判定）
- `tmp/accept-check.mjs`：9 步深度诊断逐项 CP 验收（含三态/置信帽/事件/记忆）
- `tmp/toolcall-check.mjs`：工具调用实测（idd_ontology / idd_linedata / idd_memory）
- `tmp/watch-final.mjs`：值守周期 → 事故 → 路由 → 派单 全链


## 7. 实施记录（2026-12-18）

| 项 | 状态 | 关键改动 | 测试 |
|---|---|---|---|
| P0-1 子代理停滞 | ✅ | `diagnosis-engine.mjs`（progress anchor 排除 wait 轮询 + `stall_abort_minutes` 升级中止）；`diagnosis.service.mjs` `abortStalledRun` + 注册 handler；`omp/claude.intent_models` 目录与 `createDiagnosisRun` 意图默认模型；`industrial-analysis-auto/SKILL.md` F2d 停滞规则 | `engine-stall-watchdog.test.mjs`（6）+ `intent-models.test.mjs`（3） |
| P0-2 质量门 critical | ✅ | `data-processor-finalize.mjs` `projectDualDriveFromLag()`（从 `time_lag_analysis.json.pair_analyses` 投影 lag_ccf 链接）；VLM 降级契约（`vlm_dispatched`/`vlm_failure_reason` + schema + 技能协议 + 两个 gate 同步判定）；完成钩子 `recordRunQualityGate()` → `run_manifest.execution_policy.quality_gate` | `skill-gate-contracts.test.mjs`（8）+ `quality-gate-manifest.test.mjs`（2） |
| P0-3 事件日志 | ✅ | `ontology_store.mjs reuse()` 写 `01_ontology/ontology_reuse.json`；`pipeline-log-check.mjs` 快路径豁免 context-builder；`industrial-analysis-auto/SKILL.md` dispatch 首尾日志契约；完成钩子 `recordRunEventLogCheck()`（仅 deep-diagnosis —— 专家意图有自己的事件协议，实机验收中发现并收紧） | 同上（skill-gate-contracts）+ `quality-gate-manifest`（3）+ 实机 `f11f59df` 验收 |
| P1-4 candidates 索引 | ✅ | `ontology.service.mjs` 持久化候选索引（mtime+size 失效、剪枝、`in_store` 实时计算）；冷 13s（134 本体）→ 热 55ms / 新进程 64ms | `ontology-candidates-index.test.mjs`（2） |
| P1-5 回写覆盖 | ✅ | `knowledge-writeback.service.mjs` 增 `online-diagnosis`、`doe-analysis`；深度诊断协议补 `memory_propose`（Step 9）；`docs/line-knowledge-api.md` 覆盖矩阵 | `knowledge-writeback-coverage.test.mjs`（3） |
| P1-6 本体 HTTP 隔离 | ✅ | `ontology.service.mjs` `sceneVisibility(actor)` + listAssets/storeOverview/listCandidates 过滤；`ontology.routes.mjs` 全部读取端点按线过滤（越权 404）；`docs/ontology-management.md` | `ontology-http-tenancy.test.mjs`（4）；现有本体测试 67/67 |
| P2-7 增强链路验收 | ✅ | 最小基线 fixture 跑通 E0→E7c（`enhancement_status.json=READY`）；修 `triggerEnhancement` 大写状态比较 bug（FAILED/BLOCKED 曾被记为 triggered=1）；`enhance_orchestrator` 电池 29/29 | `enhance-trigger.test.mjs`（2） |
| P2-8 CI 电池 | ✅ | 24 个测试文件 53 处 `text=True` → `encoding='utf-8', errors='replace'`；`run-all-tests.mjs` 新增 `--batteries-only`；`ci.yml` 新增 `python-batteries` job（21 条允许清单）；注释数量更正 18→21 | 增强电池 29/29；`--batteries-only` 实跑 |
| 测试中额外发现并修复 | ✅ | ① `ontology_store.mjs` `fingerprintFile` 的 `schema_fp` 未排除 `HX-*` 异构派生尾列 → 违反 hetero 契约 H2（`ws0-fingerprint` 电池红）已修；② `files.service.mjs listWorkspaceRuns` 在 run 目录被并发删除时 `stat` 抛错 → `/api/files/workspace` 500，改为跳过消失条目；③ `run-all-tests.mjs`：新增 `--batteries-only`、给 python 电池注入 `PYTHONUTF8=1/PYTHONIOENCODING=utf-8`（GBK 控制台打印 U+FFFD 报错）、Windows 下经 shell 调 `npm.cmd`（Node 24 EINVAL）；④ 测试文件编码修复覆盖面扩到 `tests/**/*.py`（8 文件 9 处，含 `industrial-hetero-preprocessor/tests/cases`） | 后端 674/674；hetero 电池 506/506；全量聚合 26/26 |
