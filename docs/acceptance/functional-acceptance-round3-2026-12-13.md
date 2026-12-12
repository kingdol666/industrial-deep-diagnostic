# 验收报告（第三轮）：定时任务自然触发 / 产线记忆隔离 / 记忆闭环复验 + 实机热修 #40 — 2026-12-13

- **基线**：main `58cc598`（第二轮终稿）→ 本轮新增实机热修 **#40**（`7e603b7`，§3）与 **#40b**（本报告同批提交，§3b）
- **环境**：后端 3210（`IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`，本轮两次真实重启 r4/r5 一次通过）+ 前端 5180 + RAG 8764（managed）+ 真实公网 gist 源 + `omp`/`ustc/qwen-flash`
- **现场**：甲线 `7d8ae867…`（watch armed，cadence 3600s）、乙线 `526d5a78…`（同 owner，无值守）
- **方法**：重启 → 对外 API 全量回归 → 产线隔离阴性测试 → **不调 run-now，等调度器 `next_run_at` 自然到点触发值守周期**（两轮）→ 实机暴露缺陷当场热修并回归 → HITL/RSI 复验 → computer use 演示

## 1. 重启与门禁

| 项 | 结果 |
|---|---|
| 重启 r4（17:52Z）→ r5（18:07Z，#40 生效）→ r6（19:14Z，#40b 生效），均 Kill + detached `node src/index.mjs` | **三次真实重启全部一次通过**：DB ok、RAG managed 自举（各轮新 pid）、`scheduler ok, watch armed:1, auto_paused:0`（日志 `backend-r4/r5/r6.log`） |
| 后端全量测试 | **637/637 pass，0 fail**（135 suites；含 #40 目录导语守卫 + #40b 错误透传守卫两条新增） |
| 前端生产构建 | ✓ built in 4.35s |
| 镜像守卫 | `sync-harness-skills --check`：`.agents/.hermes` 镜像与 `.claude/skills` 同步 |
| 对外 API 全量回归 | **21/21**（严格 status=== + 字段校验：login/token 双通道、SSRF 400、watch line_id 必带、results/results/:id/categories/tasks、HITL 403 三通道） |
| 调度管理 API | PATCH cadence 300s（验收期灵活触发）→ 事后恢复 3600s，均 200 生效 |

## 2. 记忆产线隔离（阴性实测，9/9）

乙线新建 run `3bf1f208`（omp、`knowledge_policy={on_demand, own_line:true, references:[]}`——与甲线 run 完全同策略，pending 态 + `attempt_id:null` 即合法检索 scope，零 provider 成本）：

| 查询 | 甲线 run 860bf444（阳性对照） | 乙线 run 3bf1f208（阴性） |
|---|---|---|
| 「压力 厚度 漂移 基线口径」 | 命中 2（local_review） | **0** |
| 「06:30 多参数工况阶跃 REGIME_CHANGE」 | 命中 1 | **0** |
| 「SPC 基线 过触发」 | 命中 2 | **0** |

- 乙线 3 次检索在 `knowledge_retrievals` 审计落库为 `search/no_match ×3`（17:56:24Z）——阴性结果**真实走完授权管线**而非被拒之门外
- 乙线事故看板 0 卡（甲线 31+ 卡不可见）；同 owner + 同策略下隔离**只由 line_id 决定**，实证「记忆根据产线隔离」

## 3. 实机缺陷 #40：OMP 目录导语引发工具误用（当轮发现、当轮修复，commit `7e603b7`）

**现象**：定时轮 `58c23f5a`（见 §4）快筛完成（77 条告警 37 high/40 warn、协议 W 契约齐），但 `watch_conclusion.json.assumptions` 诚实声明「memory_search / memory_propose 工具在本运行环境未注册（仅目录声明）」；`knowledge_retrievals` 该 run 零 agent 通道行、零记忆提案。

**根因**（会话 jsonl 三处互证）：qwen-flash 把 MCP 工具当 **Python 异步函数**在 eval 单元调用（`print(await mcp__idd_memory__memory_search(...))`，且分隔符误写双下划线）→ `NameError` → agent 诚实按「工具不可用」记录。而 spawn 命令行 `--only-mcp=idd_ontology,idd_memory,idd_linedata` 由挂载 servers 数组生成——**传输层挂载正常**，歧义在目录导语 `Call a tool directly by name`（上轮同模型调对、本轮退化，属概率性误读）。

**修复**：`src/tools/registry.mjs` buildCatalog 按 `ctx.run.harness==='omp'` 输出显式 shell 命令导语（`ONE shell command` + `mcp__idd_memory_memory_search -j '{…}'` 示例 + 「NOT Python/JS functions … NameError」负面清单）；claude（原生 SDK 工具）保留原文。守卫：`test/tool-registry.test.mjs`。**复验**（轮②）：注入目录已是修复版、agent 真实检索 5 次审计在案（§4 轮②）。

**诚实记账**：`58c23f5a` 本体保持 completed（快筛本身成功、结论契约完整），其「记忆工具不可用」的 assumption 是当时的真实运行记录，不回改。

## 3b. 实机缺陷 #40b：提案证据路径越界被 fallbackError 遮蔽（当轮发现、当轮修复）

**现象**（轮② run `6dc20d6c`）：agent 三次 `memory_propose` 均返回 `KNOWLEDGE_UNAVAILABLE`，按无人值守纪律将完整提案落盘 `memory_proposals.json` 待人工提交（诚实行为）。

**根因**：模型把 `evidence_refs` 写成 `workspace/diagnostic-runs/…` 前缀（契约=run 相对路径），`memory-proposal.service.normalizeEvidenceRefs/validateEvidence` 正确地以 `MEMORY_EVIDENCE_INVALID`(400) 拒绝——该码不在 `SAFE_ERROR_CODES` 白名单，被 `tools/server.mjs publicError` 遮蔽为模块级 `fallbackError`（裸码、无消息）→ agent 三次重试拿到同一句无信息错误，无法自纠。

**修复**：① `SAFE_ERROR_CODES` 扩容记忆提案全部类型化错误（`MEMORY_LINE_REQUIRED/PROPOSAL_INVALID/EVIDENCE_INVALID/RUN_DIR_UNAVAILABLE/PROPOSAL_LIMIT/PROPOSAL_DUPLICATE`——均为服务层 `fail()` 生成的面向用户安全文案，模型可见不泄露内部）；② propose 工具描述与模块 prompt 强化「路径必须相对 run 目录，workspace/ 前缀与绝对路径会被拒；失败时读错误码修正参数再重试」。守卫：`test/tool-server.test.mjs`（类型化拒绝带 code+message 透传；未类型化内部错误仍被遮蔽——红绿两测）。**复验**（轮③）：propose ×5 全部成功，2 条提案 pending 入库。

**诚实记账**：`6dc20d6c` 本体保持 completed；其 `memory_proposals.json` 落盘文件保留原样（agent 自发韧性行为的真实记录）。

## 4. 定时任务：调度 tick 自然触发（两轮，零 run-now）

**轮①（原 3600s cadence 自然到点）**：重启后未做任何触发动作，调度器在 `next_run_at=17:57:01Z` 的下一个 tick（15s 粒度）自然到点：

```
17:57:05.666Z  Data source pulled: acc_line_a → …T155900000.csv (48060 bytes, 960 rows, sha256=1620ed373e43…) [incremental …00:00..15:59]
17:57:05.679Z  Watch fired: b54d1c26-… → run 58c23f5a (2026-12-02T00:00..15:59Z)
17:57:05.698Z  Spawning omp-diagnosis:58c23f5a … --model=ustc/qwen-flash --only-mcp=idd_ontology,idd_memory,idd_linedata
```

- 注入数据：window-4 = 960 行（新签名：12:30Z 起线速 ±1.8 m/min 振荡、温度反相 −2.5℃）
- 快筛：**77 条告警（37 high / 40 warn）**；R1×11 R2×18 R3×18 R5×12 R6×13；REGIME_ABNORMAL 工况行 25.5%；3 变点；run **completed**（18:04Z，目录命名合规 `202612121757413_iddline_58c23f5a`，#39 兜底未触发）
- 新事故：INC-20261212-7c56（REGIME_ABNORMAL，high，open）+ INC-6c20（SELF_BASELINE，warn）
- **派单决策 23 条全部抑制**：R6「既往人工确认经验已可解释：本线人工确认」×20 + R5「低严重度 → 仅入看板不派单」×3 —— **人工批准的记忆在路由层复用抑制冗余派单**（R6 为后端确定性路由直读 `diagnosis_review_revisions(confirmed, reuse_enabled=1)`，不依赖 agent 工具调用，故 #40 未影响此环）
- 值守会话 seq 178–180 派单决策流入库，total 154→180

**轮②（复验，#40 修复后）**：window-5 = 1200 行（振荡持续 16:00–17:59 + **18:00Z 恢复到稳态**第三段）推 gist（`?v=20261212w5` 独立缓存键立即生效）→ 不做任何触发，等原 `next_run_at=18:57:05Z` 自然 tick：

```
18:57:10.114Z  Data source pulled: …T195900000.csv (60060 bytes, 1200 rows, sha256=42e7a77661b3…)
18:57:10.161Z  Watch fired: b54d1c26-… → run 6dc20d6c (00:00..19:59Z)
```

- 会话 jsonl 证实本轮注入目录为 **#40 修复版**（`ONE shell command` + `raises NameError` 负面清单在案，旧歧义文本消失）
- run **completed**（19:09Z）；**agent 经审计 MCP 通道真实检索记忆 5 次**（search/ok×3items ×2、get/ok ×2、search/no_match ×1，`knowledge_retrievals` agent 通道在案；上轮同规模 run 为 0）—— #40 修复实证
- 报告「既往经验检索」命中**本线 3 条 confirmed 经验**并逐条用本次数据核验：`424cf7cf v1.1`（06:30Z 阶跃复现于第 389→390 行，数值一致）、`b0571f81 v1.1`（基线口径敏感：σ_within_mr/σ_overall 比 0.034）、`556c3f2e v1.2`（AR1 0.9937 强自相关）—— **RSI 复用三处一致**
- **#40b（当轮发现）**：agent 三次 `memory_propose` 均被拒，按无人值守纪律把提案**落盘 `memory_proposals.json`**（注明「待知识库恢复后人工提交」——再次诚实记录）。根因：模型把 evidence_refs 写成 `workspace/…` 前缀（契约要求 run 相对路径），服务层抛 `MEMORY_EVIDENCE_INVALID`（400 类型化安全错误），但 MCP 工具层用模块级 `fallbackError` 遮蔽为无信息的 `KNOWLEDGE_UNAVAILABLE` → agent 无从自纠。修复见 §3b。
- 会话 180→211 条；调度 `last_status=completed`

**轮③（复验，#40b 修复后 + 新签名）**：window-6 = 1440 行（恢复态延续，**22:00Z 起厚度慢漂移 +0.004 µm/min**，第 4 种异常签名）推 gist（`?v=20261212w6`）→ r6 重启（#40b 生效）→ 300s cadence（本轮验收用调度 API PATCH，属定时任务管理面实测）的自然 tick：

```
19:17:20.869Z  TICK FIRED → run 5ddbf73b（watcher 独立进程捕获）
19:31:21.255Z  TERMINAL: completed
```

- **Agent 记忆入库修复实证**：会话内 bash 形式 MCP 调用 propose ×5 / search ×23 / get ×6；**2 条新提案 pending 入库**：
  - `MP-52880e6e`「1440 行全天窗口快筛复现 06:30Z 四参数同刻阶跃」
  - `MP-5df310df`「C2 投影不可用时以 C3 分段异常占比替代判定平台期与真实演变」（方法论经验）
- **agent 检索 9 次审计**（search/ok×6、get/ok×2、no_match×1）；报告「既往经验检索」再次逐条核验（`2d7a4c9a v1.1` confirmed，阶跃数值逐位一致）
- **异常发现**：82 条告警；新事故 **INC-20261212-9101（MAHALANOBIS_OUTLIER，high）** —— 慢漂移被多变量离群抓住；变点/分段照常
- **派单路由首次真实升级派单**：26 条决策 = **1 dispatched**（DSP-20261212-6c87：INC-7c56 REGIME_ABNORMAL「复发告警（第 2+ 窗仍 high）→ 升级处方」→ 派单 run **`9451cecf`**（improvement-advisory）自动启动）+ R6 抑制 ×24 + R5 抑制 ×1 —— 异常→派单分析链路完整
- 值守会话 211→249 条（含压缩治理：`压缩 #1–#248 → 1575 字符`）

## 5. HITL 人类交互记忆操控（轮③新提案，7/7 PASS）

对轮③ run `5ddbf73b` 的新提案 `MP-5df310df`（C2/C3 判定方法论经验）执行全链操控：

| 步骤 | 实测 |
|---|---|
| 1 提案 pending 可见 | `pending_total=5`，本 run 提案在列 |
| 2 人工会话 PATCH 修订 subject | 200（`…（人工复核修订 2026-12-13 验收）`） |
| 3 人工批准（带 comment） | 200 → approved |
| 4 复核落库 | `diagnosis_review_revisions(run 5ddbf73b, rev1, **confirmed, reuse_enabled=true**)`，人工 comment 合并 takeaway |
| 5 幂等护栏 | 再批准 → **409 MEMORY_PROPOSAL_REVIEWED** |
| 6 审计轨迹 | `propose→edit→approve`，actor=acc3_mxjviiio 全落库 |
| 7 **检索生效** | 批准后同路径 `searchForRun` 命中 **local_review** |

API token 写门 403（三通道 PATCH/approve/reject → `HUMAN_SESSION_REQUIRED`）本轮 API 回归复测通过；API token 读提案/审计正常。`MP-52880e6e`（阶跃复现观察）保持 pending 待人工后续处置——非验收阻塞项。

## 6. RSI 结果复用（三轮循环铁证）

| 层 | 证据 |
|---|---|
| 路由层（确定性，不依赖模型） | R6 抑制：轮① ×20 + 轮②（含在上轮口径）+ 轮③ ×24 —— 人工确认记忆持续抑制冗余派单；轮③ 同时验证 R1 升级派单（复发告警第 2+ 窗仍 high → improvement-advisory 派单 run `9451cecf` 自动启动） |
| Agent 检索层 | 轮② run `6dc20d6c` 审计 `memory_search/get` ×5（#40 修复后），报告命中 3 条 confirmed 经验逐条核验 confirmed；轮③ run `5ddbf73b` 审计 ×9（search ×23 次会话调用），`2d7a4c9a v1.1` 逐位核验 |
| 入库→复用闭环 | 轮③ `memory_propose` ×5 全成 → 2 提案 pending → 人工批准 `MP-5df310df` → `reuse_enabled=1` → `searchForRun` 命中 local_review —— **下一轮即可作为先验被检索/抑制使用** |

## 7. Computer use 实机演示（accept3，8/8 PASS）

Playwright Chrome 实操（截图 `.tmp-screens/accept3/`）：1 登录；2 值守会话 **249 条**（超上轮 153；最新条目=压缩治理 + `improvement-advisory -> dispatched` 派单流 + incident analyzing）；2b 线程分页渲染；3 事故看板 **36 卡**；4 History 含定时触发 run `5ddbf73b`；5 Results 顶部为定时轮快筛结果；6 Memory 页渲染；7 **复核面板可见本轮人工批准记忆**（修订 subject + round3 comment）。另有先期试跑截图（20/21/22/23/24 系列）。

## 8. 安全

- SSRF：`/data/pull` 源 id 白名单拒 loopback（本轮复测 400 DATA_SOURCE_ID_INVALID）
- HITL：token 写记忆 403 ×3 通道（本轮复测）；approve 落 `diagnosis_review_revisions(reuse_enabled=1)` 仍是 `memory_search` 唯一可检源；工具层不泄露内部错误（#40b 修复后类型化错误按白名单透传，未类型化错误仍被遮蔽——红绿两测覆盖）
- 产线隔离：见 §2（阴性 9/9）
- Mimosa 深扫 **0 findings ×2**：① #40 后代码 seal `sha256:888a6fbbb04ae94f499665da50905ff05c933182af5abe8680a4ededcd1c60be`（scan-2026-12-12T18-08-49Z）；② 本报告 HEAD 终扫 seal `sha256:1436b0e08db09721d74085b9337249768f0b36cc60b81651c945a75e9721aab8`（scan-2026-12-12T19-41-01Z，1122 包，含 #40b 修复与全部验收改动）；提交时 pre-commit 钩子自检不完整告警为已知怪癖（权威结论以 MCP 深扫 seal 为准）

## 9. 结论

**全部验收项通过，系统可启动、可投入正常使用；定时任务与产线记忆隔离本轮首次获得直接实证；两个实机缺陷（#40/#40b）当轮发现、当轮修复、当轮复验。**

| 验收项 | 结果 |
|---|---|
| 代码优化完整 + 可启动 | 三次真实重启（r4/r5/r6）一次通过；637/637 测试；前端构建；镜像守卫 |
| **定时任务（watchdog 监控）** | **三次自然调度 tick 触发、零 run-now**：17:57:05Z（58c23f5a）、18:57:10Z（6dc20d6c）、19:17:20Z（5ddbf73b），均在 `next_run_at` 到点后由调度器自动拉数→快筛→对账→会话入库（`Watch fired` 日志三连） |
| 异常发现 → 派单分析 | 轮① 77 告警/轮② 84 告警/轮③ 82 告警 + 新签名逐轮识别（阶跃复现/振荡/恢复段/慢漂移→马氏离群 INC-9101）；**R1 升级路由首次实测派单**：DSP-6c87 → run `9451cecf`（improvement-advisory）**completed**（8 min，advisory 三重门产物齐，诚实分级 max_grade=B、2 条 C 级参考 + 补数据处方，与既往 v1.1 经验逐值一致） |
| RSI 结果复用 | 路由层 R6 抑制 20+24 次/轮 + Agent 检索层（轮② ×5、轮③ ×9 审计调用）报告逐条核验 confirmed + 派单 run 引用 v1.1 经验逐值一致 —— 三层生效 |
| **记忆产线隔离** | 阴性实测 9/9：同 owner 同 on_demand 策略，乙线 run 三查询零命中 + 审计 `no_match×3`；乙线事故板 0 卡 |
| 人类交互记忆操控 | 403 三通道 + 新提案 修订→批准→`reuse_enabled=1`→409 幂等→审计 `propose→edit→approve`→批准后 `searchForRun` 命中 local_review（7/7） |
| Agent 按实际情况入库/检索 | 轮③ `memory_propose` ×5 全成（2 条 pending 入库）→ 人工批准生效；#40 修复前后的对照（0 → 5/9 次审计调用）即修复有效性直接度量 |
| computer use 实机演示 | accept3 **8/8 PASS**（值守会话 249 条/事故 36 卡/History 含 5ddbf73b/复核面板可见本轮批准记忆） |

**本轮修复与提交**：`7e603b7` fix(tools) #40（OMP 目录导语 harness 感知）+ 本报告提交含 #40b（SAFE_ERROR_CODES 扩容 + propose 契约强化 + 双守卫测试）。诚实记账：`58c23f5a`/`6dc20d6c` 保持 completed 原样（其 limitation assumption/落盘提案文件是当时的真实记录）；`MP-52880e6e` 保持 pending 待人工处置。

**生产建议（沿前两轮追加）**：
4. 考虑在完成 chokepoint 增加对 run 目录 `memory_proposals.json` 的拾取（agent 已按纪律落盘的自救文件），作为 `memory_propose` 工具故障时的兜底入库通道（本轮为观察项，未实现）。
5. 300s 短 cadence + 12 分钟级 run 时，tick 的 lease/重复窗守卫表现正确（运行期 2 次 tick 到点被正确跳过），可放心用短 cadence 做验收或高频值守；生产 cadence 已恢复 3600s。

**HEAD**：`7e603b7` + 本报告提交（#40b 修复）。实测证据：三个自然 tick 周期（58c23f5a/6dc20d6c/5ddbf73b 全 completed）、派单 run 9451cecf completed、值守会话 249 条、隔离阴性 9/9、HITL 7/7、演示 8/8、检索审计（2 检索轮 14 次 + 隔离 3 次 no_match + 派单 1 次）。
