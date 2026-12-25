# Round 49 实机验收报告：原生 HIL 人机交互 + 全链路实机演示（2026-12-25）

- 执行日期：2026-12-25（北京时间；后端时钟 2026-12-25 04:21–04:56 UTC）
- 目标：
  1. 原生 HIL（Human-in-the-Loop）真正可用：OMP 原生 HIL（`extension_ui_request` / `ask` 工具）与其他 Harness 原生 HIL 消息块即时消费，前端提供对应交互选项并实时作业；覆盖对话集成、诊断任务集成与外部 API 集成；
  2. 再次启动真实项目做实机演示与端到端测试：多 API 在线接入、定时作业、Skill 集成（Auto）、产线隔离、会话诊断与继续对话、前端渲染与双语；
  3. 测试→修复→复测，全部无误后提交推送。
- 结论：**全部功能实机通过**。原生 HIL 在真实 OMP 诊断运行、OMP 独立对话、诊断会话续聊三条链路均完成实时 UI 问答并原生续跑（同一进程，无重启）；真实 OMP Auto 多源在线任务 42.1 / D 级完成；真实 OMP 定时在线快筛任务完成（370 告警）；产线隔离 / i18n / 12 页签渲染 / 回归测试全绿。共 **95/95 实机检查项通过**；合并 `origin/main`（4 commits）并完成生产化复核（重启恢复 / 干净启动 / 跨卷上传）后，后端全套串行 **809/809**、Auto router **61/61**、sentinel **200/200**、RAG 引擎合并用例 **8/8**，前端构建、i18n 审计、skill 镜像与文档门禁全通过。
- 实机证据目录：`.runtime/acceptance/round49-live-hil-20261225/`

---

## 1. 原生 HIL 设计与实现

### 1.1 统一 HIL 协议（`engine/hil-protocol.mjs` + `services/hil.service.mjs`）

引擎原生交互统一归一为 7 种 canonical kind：`question` / `form` / `confirm` / `select` / `input` / `editor` / `approval`。
每个待答请求在 `hil.service` 中登记（`hilId`、scope=`run`|`chat`、targetId、native id/method），服务向 run/chat 流发 `hil_request`，用户回答后解析 `resolveScopedHil` 并回写原生响应，同时发 `hil_result`。请求/事件 shape：

- 事件：`hil_request`（含 kind/harness/fields/questions/options 等）→ `hil_result`（status=`answered`|`cancelled`|`timeout` + response）。
- API：
  - 诊断：`POST/GET /api/diagnosis/hil/:runId`（兼容旧 `/api/diagnosis/answer/:runId`；重启后无 live 进程时可回落 follow-up 续跑）；
  - 对话：`POST/GET /api/chat/hil/:chatId`；
  - 外部 v1：`GET /v1/analyze/:runId` / `/v1/tasks/:taskId` 返回 `pending_hil`，`POST /v1/analyze/:runId/hil` 作答（文档 `docs/api-external.md` v1.6 §19）。
- 超时：`config.hil.timeout_minutes`（默认 0=等待；引擎回合超时仍兜底），HIL 等待期间暂停引擎回合超时与 chat-turn idle 计时。
- 无人值守（watch / 定时 / 派单）run：任何原生 HIL 立即自动取消（`hil_request.unattended=true` → `hil_result.status=cancelled`、`response.reason=unattended`），记录 `system/subtype=hil_unattended`，绝不停泊阻塞。

### 1.2 各 Harness 原生适配

| Harness | 原生 HIL 通道 | 处理 |
|---|---|---|
| **OMP 19.8.4** | `--mode=rpc-ui -p` 的 `extension_ui_request`（原生 `ask` 工具输出 `method=form` HTML；另有 `ask` / `confirm` / `select` / `input` / `editor` / `cancel`） | `engine/omp-client.mjs` 即时消费：服务端安全解析表单 HTML 为结构化字段（radio/checkbox/select/textarea/input/number/booldeck/legend/required/hidden 等，**不向页面注入原始 HTML**），经 `hil.request` 等待回答；收到 `extension_ui_response` 原路写回**同一存活进程**（`answers` / `data` / `confirmed` / `value` / `cancelled`），流不断、不重启。`--mode=rpc-ui` 下 MCP 工具异步加载：启动验证改为有界轮询 `get_state`（500ms×8，约 4s；保留 `omp_tools_unavailable` / `omp_knowledge_tools_unavailable` 语义）。 |
| **Claude Agent SDK** | `canUseTool` 回调：`AskUserQuestion`（`updatedInput.answers`）+ 权限审批 | `claude-client.mjs` 为诊断与 session-chat 注入 `canUseTool`：AskUserQuestion 等待 UI 后返回 `{behavior:'allow', updatedInput:{questions, answers}}`（answers 以完整题面为 key，多选逗号合并；取消返回 deny）；权限审批同样经 HIL。 |
| **ACP（dsh/hermes/qwen）** | `session/request_permission` | `acp-client.mjs`：`auto_approve=false` 且有 HIL 通道时发 `approval` 请求，按用户选择回 `selected optionId` / `rejected` / `cancelled`。 |
| **Codex app-server** | `*/requestApproval` | `codex-client.mjs`：非自动放行时经 HIL 审批，映射 `accept` / `decline`。 |
| **OpenCode** | `permission.asked` / `question.asked` | `opencode-client.mjs`：权限经 HIL 后 POST `once/reject`；`question.asked` 映射为 `question` HIL，回答后 POST `/question/{id}/reply`（answers 为按题序的标签数组，含自定义输入），取消则 `/reject`。 |

### 1.3 前端交互

新增共享组件 `app/frontend/src/components/diagnosis/HilPrompt.vue`，按 kind 渲染真实可操作控件：
- `question`：选项卡片（单选/多选）、Other 自定义输入、选项预览（markdown）、必答提示；
- `form`：fieldset 分组、radio/checkbox 组、select、textarea、typed input、`<booldeck>` 卡片（Yes/No/跳过）、必填校验；
- `confirm` / `select` / `input` / `editor` / `approval`（含工具名、入参预览、允许/拒绝/选项选择）。
- 集成：诊断运行页（`DiagnosisView` run-footer，替换/兼容旧 AnswerBar）、对话页（`ChatView` 输入框上方）、实时 store（`diagnosisRealtimeStore.pendingHil`）、WS `run_snapshot`/`chat_snapshot`、chat history 重放（`hil_request`/`hil_result` 持久化）。
- 双语：新增 `hil.*` key（zh/en 对齐，共 1728 keys）；截图实测中英文 HIL 标题/按钮/徽标随语言切换即时更新；暗色主题令牌与对比度检查通过。

### 1.4 回归测试新增

- `test/hil-protocol.test.mjs`（6）：表单 HTML 解析（live OMP 表单/checkbox/select/number/hidden/booldeck）、`ask`/`confirm`/`select`/`input`/`editor` 归一与响应映射、Claude answers 映射与 canUseTool、HIL manager、答案摘要。
- `test/hil-omp-query.test.mjs`（4）：OMP `extension_ui_request` 实时响应回写（不中断流）、取消、ask 方法、rpc-ui MCP 启动轮询。
- `test/hil-e2e.test.mjs`（3）：真实后端（假 OMP RPC）诊断 run 暂停→`/api/diagnosis/hil`→恢复；无人值守自动取消；独立 chat HIL 往返 + 历史持久化。
- `test/hil-engines.test.mjs`（4）：ACP 权限允许/拒绝/取消、Codex `accept/decline`、OpenCode question/permission 事件分流。
- `test/hil-frontend-contract.test.mjs`（3）：HilPrompt 全 kind/testid/i18n、Diagnosis/Chat/store/API 接线、`hil.*` 双语与无中文泄漏。
- `mock-e2e.test.mjs`：保留 OMP 非法 permissionMode 400 门禁（`plan`），通用 `default` 不再误拒。
- `omp-binary-chain.test.mjs` / `tool-runtime.test.mjs`：适配 rpc-ui 异步 MCP 加载的有界轮询及失败语义。
- 测试卫生：`config/loader.mjs` 支持 `RAG_AUTOSTART` 环境变量；`health.test.mjs` / `human-review.test.mjs` 关闭 RAG 自动启动，避免测试进程被 managed RAG 子进程挂住。

---

## 2. 实机环境

- 真实项目栈：
  - 后端 `http://127.0.0.1:3211`（pid 180776；`IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`、`DATABASE_PATH=.runtime/acceptance/round44-lekai-online-api-20261224/runtime/diagnostic.db`、`MAX_CONCURRENT_RUNS=2`、`FRONTEND_PORT=5181`）
  - 前端 `http://127.0.0.1:5181`（pid 191216，Vite dev；`npm run build` 成功）
  - 模拟乐凯真实产线 API v2 `http://127.0.0.1:55395`（pid 191800，25,921 行 × 45 列 SCADA；trend/temp/drive 三包）
  - RAG `http://127.0.0.1:8764`（managed pid 204448，健康 ok）
- 实机数据：线 A `bd9f3f79…`（1 工具 `lekai_fw3_mdo`）、线 C `271f19c9…`（2 工具 `lekai_fw3_md_temp` + `lekai_fw3_md_drive`）、线 B `bb55c9c5…`（隔离用户 B，1 工具 `lekai_fw3_mdo_b`）；用户 A=`r44_lekai_accept`（admin），用户 B=`r45_line_b`（user）。

---

## 3. 实机验收结果（95/95）

### 3.1 原生 HIL 实机：诊断运行（UI 实时交互 + 真实 OMP Auto 多源任务）

**证据**：`evidence/ui-real-hil.json`（9/9）、`evidence/live-verify-real.json`（17/17）、`screens/r49-01..05`。

- 工作台选线 C：自动勾选在线取数 + 两枚产线默认工具（`lekai_fw3_md_temp` / `lekai_fw3_md_drive`），Auto 卡片默认激活；填写需要「先调用 ask 工具」的真实任务并创建执行（run **`f3b519f7`**）。
- OMP 原生 `ask` 工具触发 `extension_ui_request(method=form)`：后端安全解析为 `field view: radio（全部融合/仅温控/仅传动，默认 checked 全部融合）` + `field notes: textarea（备注（可选），placeholder 等）`；前端 `HilPrompt` 实时可见（截图 `r49-03-hil-form-zh.png`）。
- 在页面中选择「全部融合」、填写备注并提交 → `POST /api/diagnosis/hil/f3b519f7` 返回 `200 answered`；提示消失，run 在同一 OMP 进程中恢复（`has_hil_request → awaiting_input → hil_result → running`），模型收到 `- view: 全部融合 / - notes: R49 live HIL via UI...`。
- 真实 Auto 任务结果（`f3b519f7`）：
  - 创建/完成：`2026-12-25 04:26:01 → 04:36:41`（约 10 分 40 秒）；`harness=omp`、`analysis_intent=auto`、`line_id=线 C`。
  - 双在线 API 预拉取：`lekai_fw3_md_temp` 1441 行 + `lekai_fw3_md_drive` 1441 行（12h 窗口）；组合目录 `data/ingest-lekai_fw3_md_temp-u1/c_1bc5060ed6034be69921/`（2 CSV + `sources.json` + 合并上下文）；2 条 `prepull` 审计 `rows=1441, ok=1, run_id=f3b519f7`。
  - Auto 路由：`stability-report` / `industrial-line-stability-report`，confidence `high`，`suggested_preprocessing_mode=integrate_merge`，多源画像 2 文件。
  - 产物：`auto_route_decision.json`、`line_report/stability_report.json`、`line_report/line_stability_report.html`、`report.md`（18,475 B，含路由/评分/参数）；融合 45 列，44 参数入评，**42.1 / D · 不稳定**。
  - 结果库行：`result_id=f3b519f7, intent=auto, score=42.1, verdict=D · 不稳定`；线 C 记忆为本 run 新增 **53** 条 findings（线 C 总 1602）；`session_id=omp:run:f3b519f7`。
  - History/Results 页面正确显示该 run（`r49-13/18/19`）。

### 3.2 原生 HIL 实机：独立对话（OMP Chat + 双语切换 + 持久化）

**证据**：`evidence/ui-chat-hil.json`（10/10）、`screens/r49-06..09`、`evidence/ui-verify-runs.json`。

- Chat 页 OMP 引擎新建会话，发送要求先调用 `ask` 工具的表单问题；`HilPrompt` 在 ChatView 内实时出现（表单 `detail` radio + `extra` textarea）。
- **实时语言切换**：提示待答时切换 EN，标题变为 `Please complete the form`、按钮 `Submit answer` / `Cancel request`、徽标 `OMP native prompt`；切回中文 `请填写交互表单` / `提交回答` / `取消请求` / `OMP 原生交互`（截图 `r49-06/07`）。
- 在 UI 选「详细」+ 填自定义备注并提交 → `POST /api/chat/hil/chat_1798173281887_pctx8a` 返回 `200 answered`；OMP 在回复中带回用户答案，提示消失（`r49-09`）。
- 历史持久化：刷新后会话仍在侧栏，回答可见、无 pending 提示；`/api/chat/history/:chatId` 含 `hil_request` / `hil_result`（`status=answered`）且 `pendingHil=null`，`hil_chat_...` 记录完整。

### 3.3 原生 HIL 实机：诊断会话继续对话（session resume + HIL）

**证据**：`evidence/ui-continue-hil.json`（7/7）、`screens/r49-14..17`。

- History 打开已完成 run `f3b519f7` → 点击「继续对话」→ 发送要求先调用 ask 工具的续聊消息；`POST /api/diagnosis/chat/f3b519f7` 返回 `mode=session, resumed=true`。
- 恢复的 OMP 会话再次触发 ask 表单（`depth` radio + `extra` textarea）；在运行视图 UI 选择「简要三点」并提交 → `POST /api/diagnosis/hil/f3b519f7` `200 answered`。
- 助手给出真实三句话总结（Auto 路由 `industrial-line-stability-report`、`integrate_merge`、42.1/D 与关注参数、report 路径）；run 状态保持 `completed`，无 pending HIL；`session_chat` stats 与 `hil_result` 事件均落库。

### 3.4 多 API 在线接入与产线默认注入（回归）

**证据**：`evidence/backend-defaults.json`（17/17）。

- 线 C 两工具 `auto_default=true`；仅 `lineId=线 C` 创建 run 自动预拉取 2 工具并落组合目录；线级停用传动工具后默认集合收窄为单源；恢复后回到双源；单任务显式 `sourceIds=[drive]` 仅拉 drive；线 A 只拉自己工具；外部 `/v1/analyze` 仅 `lineId` 自动注入 + 默认 intent `online-diagnosis`。多源 mock 执行全部 completed。
- 本次真实 run `f3b519f7` 进一步验证了 UI 默认全选双工具 → 2×1441 行 → 组合目录 → Auto 路由 42.1/D 的完整真实链路。

### 3.5 定时作业（真实 OMP + 在线 API 取数）

**证据**：`evidence/schedule-real.json`（5/5）、`evidence/schedule-verify.json`（7/7）。

- 创建真实 `pull_analyze` 调度（线 C / `lekai_fw3_md_temp` / OMP / `online-diagnosis` / cadence 3600s / `startNow=true`）：schedule `a8b882f9-b771-47c4-9ccf-0733257bd6c1`。
- 调度器定时 tick 自动触发：**2.03s** 后拉起 run **`cc30ba73`**（`2026-12-25 04:27:13 → 04:39:22`，约 12 分 9 秒），与 HIL 真实 run 并发（2 slot）。
- 在线拉取 2881 行并绑定 `purpose=schedule, run_id=cc30ba73`；输出 `sentinel/alert.json`、`sentinel/quick_screen_report.html`、`report.md`（5,979 B），状态 **completed**（`alert · 370 alerts`）；调度行 `last_run_id=cc30ba73, last_status=completed, last_error=null`。
- 验证后删除测试调度（DELETE 200），不再触发。

### 3.6 产线隔离 / Skill 集成

**证据**：`evidence/isolation.json`（10/10）、Auto router tests 61/61。

- 用户 A 可见线 A/C，用户 B 只见线 B；B 访问线 C/A 工具均 404；B 读取 A 的 run snapshot/status/HIL/stop 全部 404；B 无法在线 C 创建调度；B 的 Results 库不含 A 的 run；B 无法读取/回答 A 的 chat HIL/历史（全部 404）。A 的 `auto_default` 覆盖 3 个自身工具，B 仅自身 1 个。
- Auto router 确定性矩阵 6/6（stability-report / online-diagnosis / doe-analysis / deep-diagnosis / improvement-advisory / experience-mining）+ 多源 `integrate_merge` 选择，共 61/61 checks passed；真实 run 由 `industrial-auto-router` 路由到 `industrial-line-stability-report` 并产出完整门禁产物。

### 3.7 前端渲染 / 双语走查

**证据**：`evidence/ui-walk.json`（9/9）、`evidence/ui-verify-runs.json`（4/4）、`evidence/i18n-audit.json`、`screens/r49-10..12`、`r49-walk-en-*`。

- 中文工作台选线 C 自动默认双工具；复选框固有宽度 13px（全局 CSS 回退修复有效）。
- English 模式：工作台默认提示/产线绑定徽标、API 工具页 `Task default` 徽标（2 枚）均英文；API 工具选中产线为暗色令牌（sRGB≈60,51,31）且文字 `rgb(237,232,216)` 对比度通过。
- 12 个页签在英文下全部渲染、无 `.app-fatal`；控制类文本扫描仅剩动态数据（用户名/产线名/run 标题/记忆内容等）与语言切换按钮「中」，无固定中文残留；切回中文正常。
- i18n 全量审计：zh **1728** / en **1728** 键树完全一致，模板硬编码中文 **0**，en 中文泄漏 **0**。
- 刷新后 History/Results/Chat 状态正确（真实 HIL run 42.1/D、定时 run completed/alert、Chat HIL 已保存）。

---

## 4. 实机验收中发现并修复的问题

1. **OMP `--mode=rpc-ui` MCP 工具列表异步加载竞态（首轮真实 run `e83f60da` 失败 `omp_tools_unavailable`）**
   - 现象：`--mode=rpc-ui` 下 `ready` 早于 MCP 服务器连接完成，紧随其后的首个 `get_state` 尚无 `mcp__idd_*` 工具命令，启动校验立即失败。
   - 修复：`omp-client.mjs` 启动校验改为有界轮询 `get_state`（500ms 间隔、最多 8 次约 4s；实测真实 MCP 约 1.4–3.1s 就绪），成功即放行；若始终缺失则按原错误码失败（`omp_tools_unavailable` / `omp_knowledge_tools_unavailable`；无响应则 startup_timeout）；测试补充 `hil-omp-query` 轮询用例并适配 `omp-binary-chain` 期望。
   - 复测：真实 Auto 任务 `f3b519f7` 与定时任务 `cc30ba73` 均顺利启动并完成；`omp-binary-chain` / `tool-runtime` 全过。
2. **OMP Chat 误带 Claude-only `permissionMode=default` 被 400 拒绝**
   - 现象：ChatView 对非 Claude 引擎仍发送 `permissionMode: "default"`，后端目录校验报 `harness "omp" does not support permission mode "default"`。
   - 修复：ChatView 仅对 `claude` 引擎发送 permissionMode；后端对非 Claude 忽略通用 `default`，但仍拒绝非法模式（如 OMP + `plan` → 400 `PERMISSION_NOT_SUPPORTED`）。复测：`mock-e2e` 通过；OMP 独立 Chat HIL 实机 10/10。
3. **HIL 表单字段标题与 fieldset 分组标题重复显示（UI 打磨）**
   - 修复：`HilPrompt.vue` 中 radio/checkbox 字段标签与所属 fieldset legend 相同时不重复渲染；重新构建前端通过。
4. **测试进程卫生：健康检查测试挂住**
   - 现象：`health.test.mjs` 在进程内启动后端时若未 adopt 到外部 RAG，会 spawn managed RAG 子进程且测试清理未回收，导致串行全套在 health 测试处挂住。
   - 修复：`config/loader.mjs` 支持 `RAG_AUTOSTART` 环境变量；`health.test.mjs` / `human-review.test.mjs` 显式关闭 RAG 自动启动。修复后 health 测试 1.2s 退出，全套串行稳定通过。
5. **合并 `origin/main` 后暴露的跨卷上传 EXDEV（`abs-data-dir-upload.test.mjs` 500）**
   - 现象：远端 R21 绝对 `DATA_DIR` 支持在 Windows 下用临时目录作绝对数据根时，multer 暂存目录与 `DATA_DIR` 分属 C:/D: 两个卷，`fs.rename` 跨卷报 `EXDEV`，HTTP 500。
   - 修复：`files.routes.mjs` 上传落盘对 `EXDEV` 回退为 `copyFile`（仍由 finally 清理暂存文件）；保留同卷 `rename` 路径与其他错误原样抛出。
   - 复测：`abs-data-dir-upload.test.mjs` 5/5 通过；合并后后端全套串行 **807/807** 通过。

---

## 5. 自动化测试与门禁

| 门禁 | 结果 |
|---|---|
| 后端全套（串行 `--test-concurrency=1`，`IDD_TEST_PORT=3971`，合并 `origin/main` 并含生产化复核新增用例） | **809/809 pass** |
| 新增 HIL 测试（protocol 6 / omp-query 4 / e2e 3 / engines 4 / frontend-contract 3） | **20/20 pass** |
| `industrial-sentinel` tests（含远端合并用例） | **200/200 pass** |
| RAG 引擎合并用例（`test_injection_metadata` + `test_storage_stats`） | **8/8 pass** |
| Auto router tests | **61/61 pass** |
| 前端 `npm run build` | 成功（4.13s） |
| Skill 镜像 `sync-harness-skills --check` | `.agents` / `.hermes` 654 files identical |
| `scripts/audit/skill-design.mjs` | failures=0 |
| `scripts/check-doc-numbers.mjs` | OK（28 skills · 17 agents · 14 engines） |
| i18n 审计 | pass=true（1728/1728、模板 CJK 0、en 泄漏 0） |
| 实机检查项汇总 | **95/95**（defaults 17 + 真实 run 校验 17 + UI HIL 9 + Chat HIL 10 + 隔离 10 + 定时建/验 5+7 + 续聊 HIL 7 + 走查 9 + UI 复核 4） |

> 说明：合并 `origin/main`（`a9b3ace` 等 4 commits）时只有 `migrations.mjs` / `migrations.test.mjs` 的 v19 `line_api_tools` 迁移命名冲突，已统一采用上游 `line-api-tools-and-calls`（两表 DDL 完全一致），并在合并后重新同步 `.agents` / `.hermes` 镜像（`industrial-sentinel` 6 个文件）。测试环境用 `IDD_TEST_PORT=3971` 避开外部占用的 3991/3995；`health.test.mjs` / `human-review.test.mjs` 显式关闭 RAG 自动启动以保证测试独立退出。

---

## 6. 证据索引（`.runtime/acceptance/round49-live-hil-20261225/`）

| 文件 | 内容 |
|---|---|
| `evidence/ui-real-hil.json` | 真实 OMP Auto 多源任务 + UI 原生 HIL 表单问答（9/9） |
| `evidence/live-verify-real.json` | run `f3b519f7` 工件/路由/评分/审计/结果库/产线记忆校验（17/17） |
| `evidence/ui-chat-hil.json` | OMP 独立 Chat HIL + 中英实时切换 + 历史持久化（10/10） |
| `evidence/ui-continue-hil.json` | 诊断会话继续对话 + 会话内 HIL + 真实回复（7/7） |
| `evidence/backend-defaults.json` | 产线默认 API 注入/线级开关/任务子集/外部 API（17/17） |
| `evidence/schedule-real.json` / `schedule-verify.json` | 真实定时 OMP 在线快筛启动与完成校验（5/5 + 7/7） |
| `evidence/isolation.json` | 产线/工具/run/HIL/调度/结果/聊天隔离（10/10） |
| `evidence/ui-walk.json` | 12 页签中英走查、对比度、复选框尺寸、固定文案扫描（9/9） |
| `evidence/ui-verify-runs.json` | History/Results/Chat 刷新后持久化复核（4/4） |
| `evidence/live-runs.json` | 两个真实 run 状态时间线 |
| `evidence/i18n-audit.json` | 全量 i18n 审计 |
| `screens/r49-01..20-*.png`、`r49-walk-en-*.png` | 实机 HIL 表单（中/英）、填写、续聊 HIL、定时/结果/历史/Chat 持久化等截图 |
| `logs/backend-full-serial.log` | 合并前后端全套串行 759/759（另 24/24、6/6 端口隔离） |
| `logs/backend-full-serial-postrebase.log` | 合并 `origin/main` 并修复跨卷上传后后端全套串行 807/807 |
| `logs/backend-full-serial-prodcheck.log` | 生产化复核修复后后端全套串行 **809/809** |
| `logs/frontend-build.log` | 前端构建日志 |
| `scripts/r49_*.{mjs,py}` | 可复跑实机验收脚本 |

关键实机产物：
- `workspace/diagnostic-runs/202612250426470_iddline_f3b519f7/`（真实 HIL + Auto 多源 run）
- `workspace/diagnostic-runs/202612250428029_iddline_cc30ba73/`（真实定时 OMP 在线快筛 run）
- 组合数据目录：`data/ingest-lekai_fw3_md_temp-u1/c_1bc5060ed6034be69921/`（真实 run）、`data/ingest-lekai_fw3_md_temp-u1/c_8402b2daed9948f89166/`（定时 run）

---

## 7. 生产化复核与修复（第二轮，2026-12-25）

针对“生产服务器直接安装即可正常作业”的要求，再次审查启动、崩溃恢复与异常路径，并修复以下问题：

| 问题 | 修复 | 验证 |
|---|---|---|
| `default.yaml` 注释中的示例 `${VAR}` 被配置加载器当成真实环境变量展开，每次启动都会打印缺变量警告 | `config/loader.mjs` 按 YAML 行拆分值/注释（尊重引号），注释中的 `${VAR}` 不再展开也不产生告警 | 新增 `config-loader.test.mjs`；全新目录启动 `err.log` 为空 |
| RAG 知识库为空时后端预热调用 `/retrieve` 会冷加载 embedding 模型并超时，每次启动最多打 3 条 warn | `rag-supervisor.mjs` 预热前先看 `/health` 的 `kb_ready/total_chunks`，空库时记录一条 info 并跳过真实检索 | 实机重启后日志为 info `skipping warmup retrieve`，无超时 warn |
| 后端在 HIL 等待期间崩溃/重启后：诊断 run 的持久化 `hil_request` 无法作答（404）；聊天行的 `active` 与 `hil_request` 残留会让前端复活一个永远答不了的提示 | `submitRunHil` 对无 live handler 的持久化 HIL 提供恢复路径（有 session 时按结构化答案续跑并标记 `recovered:true`，取消则关闭并停止 awaiting_input run）；`chat.service.mjs` 新增启动对账：重置 `active` 聊天行并把孤儿 `hil_request` 关闭为 `server_restart` | 新增 `hil-recovery.test.mjs`（真实后端 kill→重启→诊断恢复续跑 + 聊天孤儿清理） |
| 过期 `hilId` 提交可能误答当前更新的 HIL 提示 | `resolveScopedHil` 仅在未提供 `hilId` 时回退取最新待答；显式 `hilId` 必须精确匹配 | `hil-protocol.test.mjs` 增加 stale-id 断言 |
| 用户手动对 watch/定时 run 点“继续对话”时，`sessionChat` 被误判为无人值守导致原生 HIL 被自动取消 | `makeRunHil` 仅对非 `sessionChat` 的 run 应用无人值守自动取消 | 代码路径审查 + 全套回归 |
| 有持久化待答 HIL 时直接发新聊天消息会绕过提示 | `sendChatMessage` 同时检查 live 与持久化 pending HIL，返回 `RUN_AWAITING_INPUT` | `hil-e2e` / `hil-recovery` 覆盖 |
| 前端提交 HIL 遇到 404 `HIL_NOT_FOUND`（超时/另一标签已答）后提示残留 | 诊断页/聊天页清理本地 `pendingHil` 并记录错误；store 新增 `clearPendingHil` | `hil-frontend-contract.test.mjs` 标记校验 + 前端构建 |
| OMP `--mode=rpc-ui` 的 MCP 工具异步就绪在慢机器上可能超过原 ~4s 预算 | 启动 `get_state` 轮询预算 8→24 次（约 4s→12s），成功即放行，超时仍按真实错误码失败 | `hil-omp-query` / `omp-binary-chain` / `tool-runtime` 全过 |
| 启动日志 `Data dir` 硬编码显示 `PROJECT_ROOT/data`，绝对 `DATA_DIR` 部署时误导排障 | 改为输出实际解析后的 `READINESS_DATA_DIR` | 生产式启动日志核对 |

**生产式全新启动验证**：临时目录作为绝对 `DATA_DIR` + 全新 DB，`NODE_ENV=production`、`AUTH_ENABLED=1`、`RAG_AUTOSTART=0`，`/api/health` 200、`/`（构建后的前端 dist）200、`err.log` 为空、`out.log` 无 warn/error。

---

## 8. 边界

1. **Claude 真实 HIL 实机未执行**：Claude `AskUserQuestion` / 权限审批的 `canUseTool` 契约已按官方能力实现并有单元测试（含 `updatedInput.answers` 映射），但本轮实机时 Anthropic 端点持续返回 HTTP 502，未做真实 Claude LLM 的 HIL 实机；OMP 原生 HIL 为真实 LLM 实机验证。
2. **其他 Harness**：ACP/Codex 权限 HIL 用真实子进程 fake fixture 覆盖允许/拒绝/取消；OpenCode question/permission 路由与 API 映射已实现并单测，但未跑真实 OpenCode 模型 HIL。一次性引擎（gemini/copilot 等）无原生交互通道，不提供 HIL。
3. 定时任务/值守仍绑定单一 `sourceId`（产线默认注入只作用于诊断创建与外部 analyze）；无人值守 HIL 自动取消（不会等待人工）。
4. `hil.timeout_minutes` 默认 0（等待直到回答或引擎回合超时）；需要自动截止时在配置中设置正数分钟。
5. 动态/用户数据（产线名、工具名、run 标题、报告与记忆内容、OMP 表单中模型生成的文字/placeholder）保持录入或生成时语言；双语覆盖前端固定渲染文案。
6. 本轮新增与累计功能改动已提交并推送；未纳入的本地临时/无关目录（如 `.tmp-*`、`.qoder`、`ppt_workspace` 导出物、`.live-lineapi` 等）保持未提交，避免污染仓库。
