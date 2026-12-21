# R10 三系统问题修复报告（rag_knowledge / AgentWorkShop / IDD）

- 日期：2026-12-21
- 依据：`docs/acceptance/round9-issue-inventory-2026-12-21.md`、`docs/plans/round9-three-system-fix-plan-2026-12-21.md`
- 原则：先复现（基线取证）→ 最小改动修 bug → 单测/回归 → 三系统在线联动验收 → 提交推送/版本更新/打包发布
- 证据目录：`.runtime/acceptance/round10-fix-20261221/`（`before/`、`after/`、`evidence/`、`logs/`、`backup/`）

## 1. 结论摘要

R9 清单中确认的代码级缺陷已全部按最小改动修复并在线验证；三项存在设计取舍的条目按用户拍板执行：

| 拍板项 | 采用方案 | 落地 |
|---|---|---|
| P-13 产线权限语义 | 保持 404 + 成员授权（不改错误码） | 给 bridge token 属主（user1 / `e2e_1792243672`）在验收线 `06e8ee95-…` 授予 `run` 成员角色；联动打通，IDD 业务错误码未动 |
| P-03 快照表头 | 表头改节点名 + sidecar | `snap-*.csv` 表头为节点名（重名加 `#2`，空名回退节点 id），同目录上传 `snap-*.report_context.json`（`report_context/1.0`：line_id、time_column、window、row_count、columns[{column,node_id,name,unit,range}]） |
| P-05 rag 并发卡死 | 只做最小止血，不改架构 | stats/graph 路由改 `asyncio.to_thread` 不阻塞事件循环；`/api/health/stats` 探针并行 + 5s 超时；未改单 worker/Chroma 架构，冷启动 BM25 预热时长问题单列（见 §6） |

三仓库版本均 patch +1：rag_knowledge `2.3.0 → 2.3.1`、IDD `1.0.0 → 1.0.1`、AgentWorkShop `0.34.1 → 0.34.2`（tag `v0.34.2`）。

## 2. 修复前基线（复现）

脚本 `r10-baseline.mjs`，证据 `before/before.json`：

- rag meta `defaults.harness=claude`；默认 chat 探针 27s 超时；`/api/harnesses` 20060ms；`/api/v1/health` 15s 超时；`/api/health/stats` degraded（indexed_docs 0/2655）。
- GHR：负向问题 N1 0.5491 未 abstain（假阳性）、N3 0.4455 未 abstain；C1（`kb=''`）count=1 错配（跨库 discovery 未生效）。
- IDD：admin `GET /api/lines/06e8ee95-…` 404（该路由本身不存在）；`/api/knowledge/stats` 404。
- AWS：`line_context` 输出无 `dn-` 节点 id；`schedule_list` 返回 `REQUESTER_UNRESOLVED` 且描述未声明限制；`diag_run` 未传 `lineId`、快照落旧目录且表头为原始列名。

## 3. 改动清单（按系统）

### 3.1 rag_knowledge（commit `1016822f`，分支 `paper/hmrs-final-polish-20261127`）

| 项 | 文件 | 改动 |
|---|---|---|
| P-04 默认 harness | `web/server/utils/kb-agent-defaults.ts`（新增）、`web/server/api/kb/agent/chat.post.ts`、`meta.get.ts` | 默认 harness 改 `omp`（env `KB_AGENT_DEFAULT_HARNESS` 可覆盖）；chat 失败 catch 增加 engine 错误 hint（ECONNREFUSED + claude → 提示代理或改 harness=omp） |
| P-10/P-20 harness 探测 | `backend/app/services/harness_registry.py`、`web/server/api/harnesses/index.get.ts` | 探针缓存 TTL 30s→120s；探针锁按 `(event_loop, harness_id)` 隔离（避免跨 loop 锁死）；`list_harnesses`/`startup_probe_all` 改 `asyncio.gather` 并行；web 端超时 45s + 60s 正缓存 / 5s 负缓存 + single-flight |
| P-05/P-15 健康与统计 | `web/server/api/health/stats.get.ts`、`backend/app/api/routes/search.py`、`graph.py` | 4 个后端探针 `Promise.allSettled` 并行、各自 5s 超时，单点失败仅降级该 facet；优先读本地 `.tree-fs.json`；`search_stats`/`graph_health`/`graph_stats` 改 `asyncio.to_thread` |
| P-07/P-08 GHR 假阳性与跨库 | `kb-mcp/server.py`、`kb-mcp/tests/test_ghr_v24.py` | `_GHR_ANSWERABILITY_FLOOR=0.05`；低置信新增 reasons `answerability_below_floor` / `top_similarity_below_threshold` / `adaptive_z_below_min` 及 `gate_block`/`confidence_block` 字段；`discovery_top_k` 默认 3→8（两处）；测试新增 2 个 answerability floor 用例并修 fixture |

### 3.2 AgentWorkShop（commit `9183b14c`，tag `v0.34.2`）

| 项 | 文件 | 改动 |
|---|---|---|
| P-01/P-03 快照 | `server/plugins-builtin/diag-bridge/host/snapshot.mjs` | 表头节点名（重名 `#2`、空回退 id）；生成 `report_context/1.0` sidecar 并与 CSV 同 multipart 上传；上传前幂等 `POST ${base}/api/files/data/folder` 自动建目录（修复原误写 `/api/data/folder` 404，R10 复测发现后修正） |
| P-02 产线映射 | `host/helpers.mjs`、`snapshot.mjs`、`diagnosis.mjs`、`plugin.mjs` | `upload_folder`、`line_map` 设置；`diag_run` v1 body 带 `lineId`，kv meta 记录 `lineId`/`contextPath`；`diag_status` parts 输出 `IDD lineId=…` 或未映射提示 |
| P-04/P-06 检索口径 | `host/deposit.mjs`、`rag-bridge/index.mjs` | 检索自查主路径统一 GHR v2 `POST /api/search/hier`（20s，3×5s 重试，`searchMode='ghr-v2'`）；仅 GHR 失败回落 two-stage → keyword；`kb_doc_search`/`kb_agent` 降级走 hier，空结果直接 ok hits=0 附 abstain/confidence；`agent_harness` 默认/回退 `omp`；`READ_TIMEOUT_MS` 默认 45000 |
| P-11 节点 id | `server/services/workshop/agents/industrial/ops-tools.ts` | `line_context` 节点输出 `名称(id)` |
| P-18 调度工具描述 | `.AgentWorkShop/prompts/host-tools.json`（中英） | 7 个 `schedule_*` 描述声明仅限人类请求、无会话上下文返回 `REQUESTER_UNRESOLVED`（设计如此，非故障） |
| P-14/P-19 文档 | `docs/plugin-idd-rag-contract.md`、`docs/{cli,cli.en,plugins,plugins.en,sdk,sdk.en}.md`、`README*.md`、`changelog.md`、`docs/site/**` | §9 新增 diag-bridge 快照契约（`upload_folder` 必须属 bridge token 属主、`line_map`、成员授权 PUT API）；external token 结果可见范围＝token 属主说明；版本与 changelog 0.34.2 同步 |

### 3.3 IDD（commit `dd2bd16`，分支 `main`）

| 项 | 文件 | 改动 |
|---|---|---|
| P-09 quick-screen 窗口越窗 | `.claude/skills/industrial-sentinel/scripts/sentinel.py`、`scripts/quality_gate.mjs`、`schemas/alert.schema.json`、`templates/alert_report_template.md`、`tests/run_tests.py`（及 `.agents/.hermes` 镜像） | `check_projection` 改为返回 `(alerts, summary, census)`：新增 `WINDOW_OUT_OF_RANGE` 告警、窗口普查（`rows_out_of_window/rows_total/pct_out/max_exceed`、`factors_out_of_window` 列表）、`ontology_declared` 封顶 warn；报告模板新增 `{{DECLARED_WINDOW_LINE}}`；quality gate 新增 `S6_report_consistency`（报告含否定性窗口表述即 FAIL）；alert schema 补新字段；F10 扩展 4 条断言；已 `sync-harness-skills.mjs` 同步镜像（`--check` 0 drift） |
| P-22 状态回写与心跳 | `app/backend/src/services/diagnosis.service.mjs` | 新增 `syncRunManifestStatus(runId, status, workspacePathArg)` 并在 8 个终态/异常/停止调用点回写 run_manifest（status/updated_at/completed_at、pipeline.last_status/last_status_at、analysis_intent，非 deep-diagnosis 时 current_step 置 done/status；不抛异常）；`agent_turn` 心跳事件每 15s 发 `heartbeat:true`（`activity:false`），turn 完成发 `heartbeat:false` + `duration_ms` |
| P-13/P-02 配置（不改代码） | IDD DB | user1 加入验收线 `06e8ee95-dee9-4111-9888-02750429038b` 成员（role `run`）；新建 owner_user_id=1 的快照目录 `aw-snapshots-r10`（及自动建目录验证用 `aw-snapshots-r10v`） |

## 4. 验证结果

### 4.1 单元/回归测试

- rag：`kb-mcp/tests/test_ghr_v24.py` 29 passed；`backend/tests/test_harness_registry.py` 96 passed。
- IDD：sentinel `tests/run_tests.py all` 193/193 ALL GREEN（首次 192/193 为并发负载下 F3 时延偶发，单跑 F3 13/13、全量重跑 193/193）；镜像同步 `sync-harness-skills.mjs --check` 通过（647 files identical）；IDD backend `npm test`（nvm node v24.19.0）：757 pass / 1 skipped，唯一超时项 `enhance-trigger.test.mjs` 单跑 2/2 pass。
- AWS：`docs:check`、`readme:lint` 等文档闸门纳入版本同步。

### 4.2 rag 在线验证（`after/rag.json`、`r10-verify-rag.mjs --with-agent`）

| 指标 | 修复前 | 修复后 |
|---|---|---|
| `GET /api/kb/agent/meta` | harness=claude | 200 / 38ms / harness=omp |
| `GET /api/harnesses` | 20060ms | 第 1 次 3.9s（count=15, default=omp, backend_reachable=true），第 2 次 7ms（缓存） |
| `GET /api/health/stats` | degraded，indexed 0/2655 | 362ms healthy，backend :8770 healthy，neo4j true，kb 114 / doc 2655，vector indexed 2655（coverage 100%），graph 5214/17705 |
| GHR 正向 P1 | — | count=6 high top 0.694 |
| GHR 负向 N1 | 0.5491 未 abstain | abstain low top 0.5491，reasons=`[answerability_below_floor]` |
| GHR 负向 N3 | 0.4455 未 abstain | count=1 abstain low top 0.4461，reasons=`[top_similarity_below_threshold, answerability_below_floor]` |
| GHR 跨库 C1（kb=''） | count=1 错配 | count=5 high top 0.6537 |
| KB Agent chat 默认路径 | 27s timeout | 200 / 4931ms，engine=omp，success，reply=pong |

### 4.3 AWS↔IDD/rag 联动（`evidence/r10-linkage.json`、`r10-diagflow.json`、`r10-p22.json`、`r10-autocreate.json`）

- 设置热生效三项校验通过（`upload_folder`、`line_map`、`rag-bridge.agent_harness=omp`）。
- 工具目录 105 项、7 个 `schedule_*` 描述均含人类请求限制说明。
- `line_context`：200 / 31ms，输出含 `dn-*` 节点 id（`hasDnIds=true`）。
- `kb_doc_search`：200 / 1995ms，`mode=ghr-v2`，hits=3；`kb_agent` 默认 omp 提交任务 `kbt_…` 正常完成。
- `diag_run`（runId `7ac69680`）：快照 716 行 × 14 节点，表头为节点名（`R73·MeltTemp` 等），sidecar `report_context/1.0`（row_count=716, columns=14）；`diag_status` 5 次轮询均带 `IDD lineId=06e8ee95-…`；`diag_stop` 200 stopped；DB run `line_id=06e8ee95-…`、`owner_user_id=1`、`data_path=data/aw-snapshots-r10/snap-…csv`。
- 自动建目录（`r10-autocreate.mjs`，runId `61f35daa`）：新目录 `aw-snapshots-r10v` 由插件自动创建（owner_user_id=1），CSV+sidecar 上传成功、diag_stop 200；验证后恢复 `upload_folder=aw-snapshots-r10`。
- P-22 心跳（`r10-p22.mjs`，runId `ef86dd44`）：`agent_turn` 事件 10 条，心跳 `heartbeat:true` 每 15s（seq 2/7/8/9），turn 完成 `heartbeat:false` 带 `duration_ms`（23605、38595）；diag_stop 后 stopped。
- manifest 回写：对 R9 遗留 stopped run `858deac2` 的真实目录调用 `syncRunManifestStatus("858deac2","stopped")` 返回 true，`run_manifest.json` 由 `status=initialized` 更新为 `stopped`，pipeline 增加 `last_status=stopped/last_status_at/current_step=stopped`（该 quick-screen run 在 omp 下 120s 内未建 run 目录，故以直接调用 helper 验证）。

## 5. 部署与运行时配置

- rag_knowledge：代码改后已重启 web(:6789)/kb-mcp(:8000)/backend(:8770) 并完成验证；**注意** backend 冷启动 BM25 prewarm 3562 docs 实测约 20+ 分钟，期间 `/api/v1/health`、search/graph stats、GHR 会慢或超时，预热完成（`keyword_index.ready=true`）后恢复；后续避免不必要重启（有 Chroma segment 风险）。
- IDD：backend 重启后 pid 160272（nvm node v24.19.0，cwd `app/backend`，env `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1` 必带，否则 diag_run 报按需记忆引擎未受信）；frontend :5180；托管 RAG :8764。
- AWS：worktree `D:\tmp\aw-r10-src` 为源码；已部署到安装目录 `C:\Users\87287\AppData\Local\Programs\agentworkshop\resources\backend`（6 个插件 `.mjs`、两处 `host-tools.json`、热补丁 `.output/server/chunks/_/nitro.mjs` 与 `ops-tools.ts`，备份在 `backup/`）；运行时 `D:\tmp\aw-r74\home\runtime-settings.json` overrides 已加 `plugins.diag-bridge.{upload_folder,line_map}`、`plugins.rag-bridge.agent_harness=omp`（备份 `.bak-r10`）；重启用 `AW_DESKTOP_HOME=D:\tmp\aw-r74\home` 启动 Electron（:59990）。
- IDD 规则备忘：带 `line_id` 的 run 要求数据输入位于 run owner 拥有的 data folder，否则 404 `LINE_INPUT_UNAVAILABLE`；因此 `upload_folder` 必须为 bridge token 属主目录（已写入 AWS docs §9）。

## 6. 边界与遗留

- P-05 仅最小止血：rag backend 仍为单 worker 同步架构，冷启动 BM25 prewarm 长耗时属架构级问题，未在本轮改动；建议后续在部署层常驻预热或异步化预热。
- P-22 ③④（quick-screen 默认模型评估、`--max-time` 合理值）按约定仅评估记录，未改代码。
- P-17：IDD 无 `/api/knowledge/stats` 路由，已在文档注明（未新增路由）。
- AWS 安装目录采用文件级部署热补丁（未覆盖用户桌面安装）；0.34.2 标准安装器在隔离目录构建，升级需用户显式确认。

## 7. 提交、版本与发布产物

- rag_knowledge：`1016822f` @ `paper/hmrs-final-polish-20261127`，已推送 `origin`；`VERSION=2.3.1`。
- IDD：`dd2bd16` @ `main`，已推送 `origin`；`package.json 1.0.1`。
- AgentWorkShop：`9183b14c` @ `main`（同时保留分支 `fix/r10-three-system-20261221`），已推送；tag `v0.34.2` 已推送。
- 发布产物见下文 §7.1（构建完成后回填）。

### 7.1 发布产物（隔离构建目录 `D:\tmp\aw-r10-release`）

| 文件 | 大小 | SHA-256 |
|---|---:|---|
| `agentworkshop-0.34.2.tgz`（npm/CLI 包） | 60,058,464 B | `0706226b761a0e1f11f99c0c0860bd2d7515da0ac2064f10b1e48909be9df62f` |
| `AgentWorkShop-Setup-0.34.2-win-x64.exe`（Windows NSIS 安装器） | 438,731,466 B | `b8c86600df89b400a707f06266c96d1203839086e015a0d87b21415910fa7652` |
| `SHA256SUMS.txt` | — | 上述两文件校验和 |
| `release-notes.md` | — | 0.34.2 发布说明 |

- 构建流程：`aw-portable-0303`（干净 worktree @ `9183b14c`，复用 node_modules）`pnpm build` → `npm pack --ignore-scripts` → `npm install -g --ignore-scripts --prefix D:\tmp\aw-r10-release\prefix <tgz>` → `desktop/build.mjs --backend <prefix>\node_modules\agentworkshop --out D:\tmp\aw-r10-release\desktop`（electron 45.4.1，NSIS x64）。日志：`logs/aws-build.log`、`logs/aws-desktop-build.log`。
- 产物核验：`win-unpacked\resources\backend\package.json` 与 `.output\server\package.json` 版本均为 `0.34.2`；打包内 `server\plugins-builtin\diag-bridge\host\snapshot.mjs` 含 `/api/files/data/folder` 与 `reportContextOf` 修复。
- 安装器未安装/未覆盖用户已安装桌面（未签名本地候选）；升级需用户显式确认。