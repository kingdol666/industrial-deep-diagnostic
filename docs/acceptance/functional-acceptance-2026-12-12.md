# 验收报告：全功能验收（对外 API / HITL 记忆操控 / Watchdog 闭环 / Agent 记忆检索）— 2026-12-12 第二轮

- **HEAD**：main `f18d6cd`（= `724e496` + 实机热修 #39/#39b，见 §4）
- **环境**：后端 3210（`IDD_TRUSTED_KNOWLEDGE_RUNTIME=1` 受信单租户开发模式）+ 前端 5180 + RAG 8764（managed）全部在线；真实公网 gist 源 `acc_line_a`（SSRF 合规：https + 公网 DNS）；`omp` + `ustc/qwen-flash` 真实 provider
- **现场**：产线 `7d8ae867…`（值守验收甲线）；watch 策略 enabled、cadence 60min、knowledge_policy `{mode:'on_demand', own_line:true}`；值守会话 90 条起
- **方法**：门禁测试 → 对外 API 全量实测 → HITL 记忆操控（token 403 门 + 人工会话 review）→ 检索生效证明（与 Agent 同一 `searchForRun` 代码路径）→ 真实 watchdog 新窗口闭环 → computer use 前端实机两轮演示 → 实机发现缺陷当场热修并回归

## 1. 门禁与静态验收

| 门禁 | 结果 |
|---|---|
| 后端全量测试（修前） | **628/628 pass，0 fail**（135 suites，含 watchdog e2e T1–T5、import-drift 守卫、WS 隔离、多 harness 假 CLI 电池） |
| 前端生产构建 | ✓ built in 4.22s |
| 守卫 | `sync-harness-skills --check`：`.agents/.hermes` 镜像 647 files identical |
| 后端全量测试（修后，含新增守卫） | **635/635 pass，0 fail**（+7 条 #39/#39b 守卫） |
| 启动验收 | 后端重启（Kill + detached `node src/index.mjs`）后 health ok：`rag ok (managed, 新 pid)`、`scheduler ok, watch armed:1, auto_paused:0`、Realtime Connected —— **全新启动一次通过** |
| Mimosa | 深扫随验收轮执行（见 §6） |

## 2. 对外 API 全量验收（21/21）

严格校验（status===200/401/403/409 + 响应字段）：

| 分组 | 实测项 |
|---|---|
| 认证 | login→`data.session_token`；`POST /api/auth/tokens` 签发 `idd_` token（明文仅一次）；`/auth/me` session→`auth_type=session`、token→`auth_type=api_token`+`token_id`；匿名 401 |
| capabilities | token/session 双通道 200，暴露 intents + `session_resume` |
| 数据源 | `/data/sources` 列出命名源；`/data/pull` 对 loopback URL **400 DATA_SOURCE_ID_INVALID**（源 id 白名单拒绝，SSRF 防线生效） |
| watchdog | `/watch/policies?line_id=`（enabled/cadence/task_brief）、`/watch/overview`（布防）、`/watch/session`（34.9KB 条目）、`/watch/run-now`（真实 202 启动 + duplicate_window 护栏两种路径都实测） |
| 结果库 | `/results`（105 行）、`/results/:id` 详情、`/results/categories`、`/tasks` |
| **HITL 403 门** | API token 对记忆提案 **PATCH/approve/reject → 403 `HUMAN_SESSION_REQUIRED`**（读 OK 写必须人工会话） |

## 3. 人类交互记忆操控（HITL）与检索生效

3 条 pending 提案全路径操控（run fb7fd3c3 watch 轮 2 条 + 前次 online-diagnosis 1 条）：

| 操作 | 实测 |
|---|---|
| 人工修订 | 会话 PATCH `MP-37f036ad` subject → 「甲线 SPC 基线口径敏感（人工复核修订）…」200 生效 |
| 批准（修订+意见） | approve → run 复核 `status=confirmed, reuse_enabled=true`，takeaway 合并修订内容 |
| 批准（原文） | `MP-fa3dec91`（压力-厚度联合慢漂移 r=-0.9975）→ confirmed/reuse_enabled=true |
| 拒绝 | `MP-a9600cac`（同窗口重复签名）→ rejected（理由入库） |
| 幂等护栏 | 已批准提案再 approve → **409 `MEMORY_PROPOSAL_REVIEWED`** |
| 审计 | `/:id/audit`：`propose→edit→approve` / `propose→approve` / `propose→reject`，actor_username 全落库 |
| **检索生效** | 与 Agent 工具同路径 `searchForRun`：query「SPC 基线 过触发」「压力 厚度 漂移」各命中 **local_review / human_review=confirmed / source_version=1.1**；`memory_get` 回全 detail；`knowledge_retrievals` 审计同步 |
| UI 生效 | Results 复核面板显示人工意见、合并 takeaway、修订历史 2 版（actor+时间与 API 审计逐位一致），截图 `.tmp-screens/accept2/03-review-history.png` |

## 4. 真实 Watchdog 新窗口闭环 + 实机热修 #39/#39b

### 4.1 异常发现（真实增量数据）

向公网 gist 追加 240 行（2026-12-02T06:30 起台阶：line_speed −4% / temp +4℃ / thickness +0.8µm / pressure 持续上行）。`POST /watch/run-now` 真实启动 run **`cc9721d4`**（480 行全量重摄取窗口 00:00–07:59）：

- 增量拉数：`acc_line_a-…000000_075900000.csv (480 rows, sha256=b2c200529a26…)`，OMP 真实 spawn（`--only-mcp=idd_ontology,idd_memory,idd_linedata`）
- 快筛执行：**69 条告警（40 high / 29 warn）**；马氏离群 d²=176.4（限 18.7）；agent 量化「压力 +8.33%、温度 +1.62%、线速 −3.40%、厚度 −0.81%」——**台阶异常全部抓住**
- `watch_conclusion.json`（协议 W 契约）+ `report.md` + `quick_screen_report.html` + 69/69 告警全解释

### 4.2 RSI 结果复用（记忆 → 先验）

`watch_conclusion.json.prior_experience` 引用 **3 条已批准经验**并逐条核验，其中两条是**当天 15:14 刚人工批准**的（含人工修订版标题）：

| 既往经验 | 本轮核验 |
|---|---|
| 「甲线 SPC 基线口径敏感（人工复核修订）」 | 确认：四参数 sigma_within_mr/sigma_overall=0.034–0.070 逐位核验，R1×12 过触发属口径敏感 |
| 「甲线压力-厚度联合慢漂移签名（r=−0.9975）」 | 确认（同向签名延续）：pressure +8.33%/thickness −0.81%，r=−0.8811 强共线，row411 d²=4513.1 末段放大模式复现 |
| e6ed31d6 冷启动 self 基线案例 | 确认（机制复现） |

**人类批准的记忆在 9 分钟后即成为下一轮无人值守分析的先验** —— RSI 闭环（本线已验证独立观测 → 人工确认 → 回注先验）实测生效。

### 4.3 Agent 记忆入库（真实工具调用）

- run `cc9721d4`：OMP 会话内真实 `memory_propose` 调用 → **`MP-1ae8cb23` pending**（观察：480 行窗口漂移量化 + C3 变点 idx 73/88/99/341 + 69 条告警摘要）
- 派单 run `1c747a4a`（协议 D）：seq 181/182 真实 `mcp__idd_memory_memory_search -j '{"query":"pressure_bar NELSON_R1 sigma_within_mr 基线口径",…}'` → `Knowledge retrieval (see retrieval audit)`，与 `knowledge_retrievals` 审计行互证；全 run 96 事件引用记忆工具

### 4.4 实机发现并修复：#39 / #39b（commit `f18d6cd`）

**#39**：agent 把 run 目录建成 `run_<epoch>` 而非给定的 `iddline_<runId>` scene —— 完成对账 `findLatestRunDir(exact)` 只认 scene 后缀目录 → 采用 null → **尽管产物齐全仍被 false-success 门判 failed**（fb7fd3c3 恰好合规命名所以上轮未暴露）。修复：exact 轮共享"单一新目录"回退，但**候选必须携带该意图全部必需产物**（否则仍拒绝；≥2 候选仍拒绝）。
**#39b**：两个 false-success 分叉（缺产物/缺 report）不写 reconcile + 值班会话 → `last_status` 卡 `started`、失败轮值守会话不可见。修复：两分叉补齐 `reconcileRunOutcome` + `appendCycleFromRun`。
守卫：`run-dir-adoption.test.mjs` 6 例（采纳/拒绝/后缀优先/多候选拒绝/非 exact 不变/无产物拒绝）+ `watch-run-reconcile.test.mjs` 源级守卫；全量 635/635。
**遗留记账**：`cc9721d4` 本体保持 failed（诚实记录命名缺陷）；其提案 `MP-1ae8cb23` 因"只有 completed run 可确认"设计而暂不可批 —— 修复后的下一轮（§4.5）可完整走通批准链。

### 4.5 修复后重启复跑（完整闭环，全部通过）

后端重启（#39 生效）→ gist 追加 240 行（2026-12-02T08:00–11:59，台阶状态持续）→ `run-now` 真实启动 run **`860bf444`**（窗口 00:00–11:59，720 行全量重摄取）。同一秒，**重启排队排空机制自动启动了上一轮排队中的派单 run `c03f3eee`**（派单并发上限 2 的两个槽位同时被真实 run 占用）：

| 环节 | 实测 |
|---|---|
| 快筛执行 | run `860bf444` **completed**（177 事件）；agent 本轮正确使用规范目录 `202612121557329_iddline_860bf444`（#39 命名兜底为安全网，6 条守卫测试覆盖偏离场景） |
| 完成对账 | workspace_path 正确采用；调度行 `last_status=completed`；值守会话「第 7 轮快筛（860bf444）」入库 |
| **RSI 复用（审计通道）** | agent 真实调用 MCP `memory_search` ×4（`knowledge_retrievals` 审计：search/ok ×4，命中 2/2/2/1 条），命中 **`local_review fb7fd3c3 v1.2`**（当天 15:14 人工批准的记忆）；报告「既往经验检索」逐条核验并给出 confirmed 判定 |
| **异常定位** | 报告定位 **06:30:00Z（第 390 行）四参数同刻阶跃**：temp 181.99→186.05 / pressure / line_speed / thickness，与注入数据逐位一致；`REGIME_CHANGE_NEW` 变点 |
| 派单 run 结果 | run `c03f3eee`（排空自动启动）**completed** —— 首次 qwen-flash 协议派单真实完成：58 条告警（30 high/28 warn）、真实信号 temp 182→186 / pressure 4.31→4.87 / speed 42.10→40.20、REGIME_CHANGE_NEW ×4，结论引用既往人工确认经验（ref b41fab49/5885cfe4） |
| **R6 记忆复用抑制** | 两个 run 的 chokepoint 共产生 **51 条派单决策全部 `none → suppressed`**，理由=`R6 既往人工确认经验已可解释：本线人工确认` —— 人工批准的记忆在路由层直接抑制冗余派单（预算保护生效） |
| 新事故 | INC-20261212-305f/ad90/0224/d587/bce8（第 6 轮）+ INC-8594/e65c/932c 等（第 7 轮）open，事故看板 31 卡 |
| **Agent 记忆入库 → HITL → 可检索** | run 内真实 `memory_propose` → **`MP-84e59bdd`（06:30Z 多参数工况阶跃，pending）** → 人工会话 approve（comment 入库）→ **`diagnosis_review_revisions(860bf444, rev1, confirmed, reuse_enabled=1)`** → `searchForRun` 检索命中 local_review —— 完整走通「Agent 按实际情况入库 → 人类操控 → 生效使用」 |
| 遗留修复验证 | 人工对 `cc9721d4` 补跑 `reconcileRunOutcome`（failed）+ `appendCycleFromRun`（seq 91 失败轮入库）—— #39b 对存量卡死行的修复效果实测 |

## 5. Computer use 前端实机操作演示

**第一轮（10/10 PASS，Playwright Chrome `--channel=chrome`，截图 `.tmp-screens/accept2/`）**：
1. 登录 → 工作台；2. 值守页会话线程 27 条；3. 事故看板 23 卡（21 待处理/2 已忽略，NELSON/MAHALANOBIS 徽章）；4. 结果库 50 行；5. HumanReviewPanel 渲染（有效版本 2 · acc3_mxjviiio）；6. 记忆提案区显示「甲线压力-厚度联合慢漂移签名」已批状态；7. **人工修订后记忆可见**（含 v1.1 核验数值）；8. 复核修订历史 2 版展开；9. Memory 页渲染；10. 调度布防 next_run_at 正确。

**第二轮（新窗口闭环后，7/7 PASS）**：
1. 登录；2. 值守会话 **153 条（修复前 91）**，最新条目为 R6 抑制决策流；2b. 线程分页渲染 30 条；3. 事故看板 **31 卡**（含新窗口事故）；4. 新窗口事故卡片可见；5. **History 含新 watch run `860bf444`**；6. **Results 顶部即新窗口快筛结果**。截图 `10-watch-after-cycle.png`（顶栏显示上次状态 **completed**、29 张待处理卡带 00:11:50 新时间戳）、`11-history-after-cycle.png`、`12-results-new-window.png`。

## 6. 安全

- SSRF：`/data/pull` 源 id 白名单拒 loopback（实测 400）；数据源 URL 仅 https+公网 DNS
- HITL：token 写记忆 → 403（3 通道全测）；approve 落 `diagnosis_review_revisions(reuse_enabled=1)` 是 `memory_search` 唯一可检源；审计完整
- Mimosa：深扫 **0 findings** ×2（① 修后代码 seal `sha256:c707bc15…`；② 本报告 HEAD 终扫 seal `sha256:4f4d1196382956c117e76717268c01fec15ed58c005f4a2d6ed0171d6361b501`，scan-2026-12-12T16-15-18Z，1122 包离线通告，含实机 run 工作区与全部验收改动）

## 7. 结论

**全部验收项通过，系统可启动、可投入正常使用。**

| 验收项 | 结果 |
|---|---|
| 代码优化完整 + 可启动 | 635/635 测试、前端构建、镜像守卫、**真实重启一次成功**（RAG managed 自举、watch armed） |
| 异常 watchdog 发现 | 真实增量数据两轮：69 条告警（480 行窗）+ 58 条告警（720 行窗），台阶/regime change 定位到行号与数值 |
| 派单自动分析诊断 | 排队派单重启自动排空并 **completed**（qwen-flash 首次协议派单完成）；51 条冗余决策被 R6 正确抑制 |
| RSI 结果复用 | 人工批准记忆（v1.2）→ 下一轮无人值守 run 经审计 MCP `memory_search` 检索 → 报告逐条核验采纳 → R6 路由抑制复用 —— **三处生效铁证** |
| 人类交互记忆操控 | API token 403 门 ×3、人工修订/批准/拒绝/幂等护栏、UI 复核面板 + 修订历史、审计轨迹完整 |
| 记忆生效使用 | approve → `reuse_enabled=1` → `searchForRun` 检索命中 → 下一轮 run 采纳为先验；R6 路由抑制 51 次 |
| Agent 按实际情况入库/检索 | 两个真实 run 内 `memory_propose`（MP-1ae8cb23 / MP-84e59bdd）+ 审计 `memory_search` ×4（含 96 事件引用的派单 run `1c747a4a`） |
| computer use 实机演示 | 两轮 Playwright Chrome 实操：10/10 + 7/7 PASS，截图 `.tmp-screens/accept2/` |

**生产建议（沿上一轮报告追加）**：
1. 派单模型：qwen-flash 本轮首次完成协议派单（720 行窗 + 明确 incident 上下文），但 480 行 watch 轮曾出现 agent 命名偏离（#39 已兜底）。生产仍建议派单槽配更强模型。
2. 运行审计：`workspace/.omp-sessions/` 与 run 工作区按既有约定不入库；扫描器保持忽略 `workspace/`。
3. 公网源缓存：raw CDN 超时过期时可给源 URL 加版本参数（本次 `?v=20261212w3`）。

**HEAD**：`f18d6cd`（= `724e496` + #39/#39b 热修；实测证据 run `860bf444` completed、`c03f3eee` completed、值守会话 153 条、事故 31 卡、记忆提案 18 条（10 approved / 2 rejected / 6 pending）、检索审计 133 次）。
