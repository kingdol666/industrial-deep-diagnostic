# R11 三系统完整测试与仓库合并验收报告（2026-12-21）

## 0. 结论摘要

| 系统 | 版本 / 关键提交 | 分开测试 | 集成作业 | 默认主分支同步 | 结论 |
|---|---|---|---|---|---|
| rag_knowledge | 2.3.1 / `1016822f` | 单元 29 + 96 通过；在线接口/检索/Agent 通过 | 通过 | `master` 已快进到 `1016822f` 并推送 | 通过（含负载下偶发超时观察项） |
| AgentWorkShop | 0.34.2 / `9183b14c`（`main` 另有测试修复 `e10da6c8`） | 8 文件 57/57、host-tools 6/6、docs 119/119、md-lint 通过 | 通过 | `main` 已快进推送至 `e10da6c8`；tag `v0.34.2` 已发布 | 通过 |
| industrial-deep-diagnostic | 1.0.1 / `10850b7`（本报告提交在此之后） | sentinel 193/193、镜像一致；后端全量 759 中 753 通过 + 4 个时序敏感文件单独重跑 54/54 | 通过 | `main` 已推送 | 通过（全量并发下存在计时 flaky，单独重跑全绿） |

- R11 未改动任何运行时业务代码；仅修正 AgentWorkShop 2 条未随 R10 行为更新的测试断言（`e10da6c8`），并完成三仓库合并核验、全量分开测试与集成实机作业。
- rag 仓库没有 `main` 分支，默认主分支是 `master`；R10 提交已合并至 `master` 并推送至远端。
- R11 最终运行配置保持：`upload_folder=aw-snapshots-r10`、`agent_harness=omp`、`line_map={"ln-f6341404":"06e8ee95-dee9-4111-9888-02750429038b"}`。

## 1. 仓库合并与推送核验

| 仓库 | 本地分支 / HEAD | 远端默认分支 / HEAD | 推送 / 标签 |
|---|---|---|---|
| IDD `D:\codes\myskills\idd-doe-impl` | `main` / `10850b7`（报告提交后前进） | `origin/main` = `10850b7`（报告提交后同步） | 已推送；版本 `1.0.1` |
| rag `D:\codes\ClaudeGPT\rag_project\rag-knowledge` | 工作分支 `paper/hmrs-final-polish-20261127` @ `1016822f`；本地 `master` @ `1016822f` | `origin/master` @ `1016822f` | `git push origin 1016822f:refs/heads/master` 快进 `5b9f2e61..1016822f` |
| AgentWorkShop `D:\tmp\aw-r10-src` | `fix/r10-three-system-20261221` @ `e10da6c8` | `origin/main` @ `e10da6c8` | `9183b14c` 为 R10 修复提交并推 `main`，打 tag `v0.34.2`；`e10da6c8` 为测试断言修复并快进推 `main` |

说明：
- rag 工作树存在 162 个与本轮修复无关的历史脏文件（paper-kbs、.claude、review、web 等），未做 `add -A`，R10 涉及文件工作区状态干净，运行代码即提交 `1016822f`。
- AWS 源码 worktree 无 `node_modules`；测试在构建 worktree `D:\tmp\aw-portable-0303`（同提交 + 依赖）执行。GitHub Release v0.34.2 资产：`agentworkshop-0.34.2.tgz`（60,058,464 B）、`AgentWorkShop-Setup-0.34.2-win-x64.exe`（438,731,466 B）、`SHA256SUMS.txt`；链接 https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.34.2 。
- tag `v0.34.2` 指向 `9183b14c`；其后 `e10da6c8` 仅修改测试文件，不涉及运行时逻辑或构建产物，故未重新打包。

## 2. 分开测试（单系统）

### 2.1 rag_knowledge

| 检查项 | 结果 | 说明 / 证据 |
|---|---|---|
| GHR 单元测试 `pytest kb-mcp/tests/test_ghr_v24.py -q` | **29 passed** | `logs/rag-pytest-ghr.log` |
| harness 注册表单测 `pytest backend/tests/test_harness_registry.py -q` | **96 passed** | `logs/rag-pytest-harness.log` |
| `/api/kb/agent/meta` | 200，48ms，`defaults.harness=omp` | `evidence/r11-rag.json` |
| `/api/harnesses` | 缓存热态 39–91ms；手测冷态 3771ms 可达 count=15 default=omp；脚本连续运行时冷探测出现 45068/45295ms 超时后降级 14 项 | 降级响应本身 200 且 `omp` 可用；见 §5 观察项 |
| `/api/health/stats` | 脚本内 5s 探针偶发 `degraded`（vector 0/2655、graph 0/0）；静息后多次复测 `healthy`（vector 2655/2655、coverage 100%、graph 5214/17705） | 属后端高负载期探针超时，见 §5 |
| `/api/kb/catalog` | 200，53ms，count=54，含 `aw-industrial`、`aw-docs` | `evidence/r11-standalone.json` |
| GHR 探针 P1 / N1 / N2 / N3 / C1 / C2 | 均 200；P1 正向高置信 abstain=false top=0.7942；N1 abstain=true low `answerability_below_floor` top=0.5491；N3 abstain=true low top=0.4461；C1/C2 高置信 | 见 `evidence/r11-rag.json`、`r11-standalone.json` |
| KB Agent 默认路径 `/api/kb/agent/chat` | 200，4948ms，success=true，engine=omp，num_turns=1，reply=pong | `evidence/r11-rag.json` |

### 2.2 industrial-deep-diagnostic（IDD）

| 检查项 | 结果 | 说明 / 证据 |
|---|---|---|
| industrial-sentinel 全量测试 | **193/193 ALL GREEN**（91.7s） | `logs/sentinel-all.log` |
| 技能镜像同步 `node scripts/sync-harness-skills.mjs --check` | OK，`.hermes\skills: 647 files identical` | 所有镜像一致 |
| 后端全量 `npm test`（node v24.19.0） | tests 759，pass 753，fail 2，cancelled 3，skipped 1（94.8s） | `logs/idd-backend-npm-test.log` |
| 时序敏感文件单独重跑 | `engine-timeout` 12/12、`enhance-trigger` 2/2、`mock-e2e` 31/31、`registry` 9/9（合计 54/54 通过） | `logs/idd-retest-*.log`；全量失败/取消项均因并行负载下 40s 超时或子进程握手时序，单跑全绿，非代码回归 |
| `/api/health` | 200 ok | `evidence/r11-standalone.json` |
| 产线列表与成员 | user1 `GET /api/lines` count=1，目标线 `06e8ee95-dee9-4111-9888-02750429038b` role=`run`；user21（manage）`GET /api/lines/:id/members` 200，含 user1 run、user21 manage | `evidence/r11-idd-members.json`（user1 无 manage 权限返回 403 为设计预期） |
| 前端 :5180 | 200 | `evidence/r11-standalone.json` |
| 托管 RAG :8764 `/health` | 200 healthy，46ms | `logs/` 与在线快照 |

### 2.3 AgentWorkShop（AWS）

| 检查项 | 结果 | 说明 / 证据 |
|---|---|---|
| 初始定向单测 | 发现 `tests/rag-bridge-doc-tools.test.ts` 2 条断言未随 R10 GHR v2 行为更新 | 已修正：空结果直接 abstain 场景改为同时注入 ghrFail；权限墙降级场景提供 `ghrResults` fixture 并断言走 `/api/search/hier` 且不调用 two-stage |
| 修正后重跑 8 个测试文件（rag-bridge/diag-bridge/idd-bridge 等） | **57/57 pass**（10.5s） | `logs/aws-bridge-tests2.log`；提交 `e10da6c8` 已推 `main` |
| `host-tools-quality.test.ts`（tsx + `.nuxt/tsconfig.server.json`） | **6/6 pass** | `logs/aws-host-tools-quality.log` |
| 文档同步 `scripts/check-docs-sync.mjs` | **119 通过 / 0 失败** | `logs/aws-docs-check.log` |
| `scripts/ui/md-lint.mjs README.md README-zh.md` | 全部通过 | `logs/aws-readme-lint.log` |
| 在线 `/api/health` | 200，3ms，workshop ready、daq ok | 安装目录为 R10 文件级热补丁，运行时 package 版本仍报 0.34.1，实际含 R10 修复 |
| `/api/system/settings` | 200，`hasLineMap/hasUploadFolder/hasAgentHarness` 均 true | `evidence/r11-standalone.json`、`r11-final-health.json` |
| `/api/workshop/agent-tools/list` | 200，count=105，scheduleCount=7，7 条描述均含“仅限人类请求”限制 | `evidence/r11-standalone.json` |

## 3. 集成实机作业测试

| 场景 | 结果 | 关键证据 |
|---|---|---|
| 配置联动 | settings 三项 true | `evidence/r11-linkage.json` |
| `line_context` | 200，52ms，返回产线 R73 (`ln-f6341404`) 全景与 14 个 `dn-*` 节点绑定 | `r11-linkage.json` |
| `kb_doc_search` | 200，1712ms，`mode=ghr-v2 hits=3`，命中 `aw-docs/BOPET-验收记录-bopetpbide.md` score 0.5928 | `r11-linkage.json` |
| `diag_run` + 快照 + sidecar（P-03） | 200，1067ms，runId `998c566a`；快照 721 行 × 14 节点；表头为节点名（`R73·MeltTemp` 等）；sidecar schema `report_context/1.0`，rowCount 721，含 node_id/unit/range | `r11-linkage.json` |
| `diag_status` | 4 次轮询均 status=running 且输出 `IDD lineId=06e8ee95-...` | `r11-linkage.json` |
| `diag_stop` | 200，1029ms，stopped；DB 行 status=stopped、line_id 正确、`workspace_path=null`（quick-screen 停止前未创建运行目录）；manifest 为空 | `r11-linkage.json` |
| `kb_agent` 异步 | 提交 200 143ms，task_id `kbt_mxwtpkl1_98f8b789`，轮询完成 | `r11-linkage.json` |
| P-22 心跳/耗时（`agent_turn`） | runId `d4d55aa8`；停止前事件 agent_turn=19、message=1、status=1、thinking=3、tool_result=12、tool_use=12、user_message=1；含 `heartbeat:true`（如 seq2 turn0 elapsed 15009ms、seq13 turn2 elapsed 30018ms）与 `heartbeat:false + duration_ms`（seq3 18309、seq9 9241、seq14 5196、seq18 8312） | `r11-p22.json` |
| 自动建目录 + 联动（首次） | PATCH `upload_folder=aw-snapshots-r11v` 200，自动建目录并上传 CSV 38563B + sidecar 3136B，`data_folders.owner_user_id=1`；该次 `diag_run` 返回 isError：omp 8s 探测瞬时超时，未生成 runId | `r11-autocreate.json` |
| 自动建目录 + 联动（重试） | PATCH→`diag_run` 200 runId `d1cd3d10`，新目录 `aw-snapshots-r11w` 自动创建并上传 CSV 38453B + sidecar 3110B，owner=1；`diag_stop` 200；恢复 `upload_folder=aw-snapshots-r10` 200 | `r11-autocreate2.json` |

## 4. 本轮发现并闭环的问题

1. **AgentWorkShop 测试漂移（已修复并推送）**
   - 位置：`D:\tmp\aw-r10-src\tests\rag-bridge-doc-tools.test.ts`
   - 原因：R10 将 rag-bridge 检索主路径改为 GHR v2，GHR 成功返回空结果时直接 abstain，不再回落 two-stage；原测试仍按旧回退语义断言。
   - 修复：两条断言按新契约更新（不改变运行时逻辑）。
   - 提交：`e10da6c8 test(r10): align rag-bridge doc tests with GHR v2 default fallback`，已推送 `origin/main`。
2. **rag R10 提交未在远端 `master`（已合并推送）**
   - 默认分支为 `master`；原 `origin/master=5b9f2e61` 为 `1016822f` 祖先，已快进推送 `master=1016822f`。

## 5. 观察项与说明（未改代码，不影响验收结论）

- **rag 后端高负载下偶发慢响应**：单 worker 在连续测试/并发探测期间 `/api/harnesses` 冷探测曾达到 45s web 超时（web 自动降级为本地 PATH 扫描，`count=14`，仍为 200 且默认 omp 可用），`/api/health/stats` 5s 探针曾返回 `degraded`，`/api/v1/health` 曾耗时 7.8s。静息后复测 `/api/harnesses` 冷态 3771ms 可达（count=15）、热态 7ms；`/api/health/stats` 多次恢复 `healthy`（vector 2655/2655、graph 5214/17705、neo4j true）。属于 R10 最小止血口径下的性能边界，未重启正在服务、未扩大改动。
- **IDD omp 8s 探测偶发超时**：自动建目录首次探针恰逢高负载，`diag_run` 报 `Harness "omp" is not usable: timeout after 8000ms`；随后复测 `/api/harness/availability` 590ms omp available=true，重试 `diag_run` 成功（`d1cd3d10`）。未改代码。
- **IDD 后端全量并发测试时序 flaky**：759 条中 2 fail + 3 cancelled 均为 40s 超时/子进程握手时序；涉及的 4 个测试文件单独重跑 54/54 全绿。
- **残留旧进程（未处理）**：检测到 2026-12-18 启动的便携开发服务（pid 140768，`D:\tmp\aw-portable-0303`）与 2026-12-20 启动的旧 AWS 实例（pid 164556，PORT 59970，AW_HOME `D:/tmp/aw-r72/home`），非当前活动服务（当前 AWS :59990 pid 194964）；未擅自停止，仅记录。
- **rag / AWS 工作树历史脏文件**：均为先前遗留、与本轮无关，未清理未提交。
- **AWS 运行时版本显示**：在线安装目录为 R10 文件级热部署，`/api/health` 报 version 0.34.1，但已加载 R10 补丁（settings 三项生效、工具与联动验收均通过）；正式 0.34.2 安装包/源码包已发布在 GitHub Release v0.34.2。

## 6. 证据索引

- 目录：`D:\codes\myskills\idd-doe-impl\.runtime\acceptance\round11-fulltest-20261221\`
- 脚本：`r11-verify-rag.mjs`、`r11-standalone.mjs`、`r11-linkage.mjs`、`r11-p22.mjs`、`r11-autocreate.mjs`、`r11-autocreate2.mjs`
- 证据 JSON：`evidence\r11-rag.json`、`r11-standalone.json`、`r11-linkage.json`、`r11-p22.json`、`r11-autocreate.json`、`r11-autocreate2.json`、`r11-idd-members.json`、`r11-final-health.json`
- 日志：`logs\rag-pytest-ghr.log`、`rag-pytest-harness.log`、`sentinel-all.log`、`idd-backend-npm-test.log`、`idd-retest-{engine-timeout,enhance-trigger,mock-e2e,registry}.log`、`aws-bridge-tests.log`、`aws-bridge-tests2.log`、`aws-host-tools-quality.log`、`aws-docs-check.log`、`aws-readme-lint.log`、`rag-verify.log`、`rag-verify2.log`、`r11-standalone.log`、`r11-linkage.log`、`r11-p22.log`、`r11-autocreate.log`、`r11-autocreate2.log`
- 上一轮修复报告：`docs\acceptance\round10-three-system-fix-report-2026-12-21.md`