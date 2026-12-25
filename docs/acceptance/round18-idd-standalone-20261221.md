# Round 18 独立验收报告 — omp + ustc/qwen-flash 全链路在线值守、自动派单与专家问答（2026-12-21）

> 验收对象：IDD（Industrial Deep Diagnostic，`D:\codes\myskills\idd-doe-impl`）独立运行（不接 AWS、不接外部系统）
> 执行引擎 / 模型：omp 19.8.4（`C:\Users\87287\.bun\bin\omp.exe`） + `ustc/qwen-flash`（`--thinking=medium --auto-approve`）
> 场景：BOPET 双拉一线（产线 `06e8ee95-dee9-4111-9888-02750429038b`）膜厚超上限（规格 49–51 µm）
> 证据根目录：`.runtime/acceptance/round18-idd-standalone-20261221/`（state.json、evidence/、logs/、scripts/）

---

## 0. 验收结论总览

| 能力维度 | 结论 | 关键事实 |
|---|---|---|
| 在线产线 API 接入（系统内置，无 AWS） | **PASS** | `r18_bopet_trend` 工具 test 200 / 146 ms，pull 201 / 149 ms；落盘 1441 行 × 9 列 / 112 527 B（GB18030、分号 CSV、含中文表头与合计行）；审计日志已脱敏 |
| 定时任务（watch 周期值守） | **PASS（末段异常）** | 30 min cadence 准点触发：run-now 首轮 `55023ca6`（13:38:00Z→13:55:09Z，17m08s，完成）；14:08:09Z 第 2 轮 `13cfedc7`（排队 21.6 min 后执行 14:29:46→14:46:41，执行 16m55s，**完成**，质量更高）；14:38:10Z 第 3 轮 `f92215ee` 排队后 14:46:41 起跑、14:54:23 在并发崩溃事件中被停（部分产物） |
| 值守快筛分析质量（Protocol W + industrial-sentinel） | **PASS** | 143 条告警（1 critical / 73 high / 69 warn）；膜厚越限 221 行（10:20–13:40、14:00–14:19 北京）识别正确；report.md / quick_screen_report.html / 基线 / quality_gate 齐全；写入 results 库（`55023ca6`，has_report=true, has_html=true） |
| 自动派单 / 自动分发 | **PASS（有噪声，终态回写有缺口）** | 第 1 轮快筛后生成 44 条 incident（累计 69 条：open 67 / analyzing 2）；R4→`improvement-advisory`（`c0ebe691`）、R1→`deep-diagnosis`（`fdd886dc`）两单派出，其余"执行上限 2 个活动派单"skipped 可重放；`c0ebe691` 失败后决策自动转 failed、incident `7e76` 回到 open；第 2 轮快筛新增 `INC-20261221-cc77`（MAHALANOBIS）→ R1 派 `deep-diagnosis`（`13a9e553`），`INC-20261221-d76e`（WINDOW_OUT_OF_RANGE）→ R4 skipped；低严重度 34 条 suppressed（R5）；**停止态（stopped）run 不触发决策/incident 回收**：`fdd886dc`、`13a9e553` 状态为 stopped 但决策仍为 dispatched、incident 仍 analyzing |
| 闭环优化建议（improvement-advisor） | **PARTIAL / FAIL（本轮）** | 引擎三闸门诚实返回 `not_actionable`（actions=0，prescriptions=8：要求补本体机制边/小试验证）；未产出 chapter.md / HTML / quality_gate；运行在 200 turns 上限被 OMP 客户端终止（`omp_process_exit:1`，耗时 33m44s） |
| 深度根因诊断（deep-diagnosis，自动派单） | **PARTIAL（超时截断）** | `fdd886dc`：run_mode=**full**、ontology mode=full；13:55:10Z 起跑（omp `--max-time=3600`），**59m12s 后于 14:54:21Z 被 max-time 终止**（omp 进程 exit 1，后端记 `stopped`，error_message 为空）；92 turns / 98 tools；完成到 Step 3 数据处理（含 `data_analysis_conclusion.json` 27 977 B、`validate_report`、`anomaly_report`、`visual_analysis`、`image_captions` 等），**未进入 Step 4 Diagnostician**，无诊断/证据链/report/HTML；子代理 spawn 在 Windows 宿主机出现 `exit 126`/stalled，主代理曾回退最小本体并重试；`13a9e553`（第 2 单深诊）spawn 2 秒后随并发崩溃事件退出，未建 run 目录 |
| 产线本体与知识 | **PARTIAL → 次轮改善** | 全局：72 scenes / 133 versions / reuse 196 / signals 1 212 / relationships 308 / broken 0，但 121/133 unvalidated；首轮快筛 `55023ca6` 的 `01_ontology/` 为空，**次轮快筛 `13cfedc7` 正常产出 `01_ontology/`（`ontology.json`、`ontology_brief.json`、`ontology_coverage.json`、`ontology_reuse.json`：复用 store `online_06e8ee95…/sentinel/v2`，含 thickness 窗口 [49,51]）并写 `04_diagnostics/watch_conclusion.json`（watch-conclusion/1.0）**；改进建议 run 生成最小本体（4.9 KB，**机制边 0 条**）并写入 `data/ontology_store/06e8ee95…/improvement/v1`，产线本体视图由此出现首个场景（v1，unvalidated，prior_knowledge） |
| 记忆与经验复用 | **PASS** | 快筛 run 调 `idd_memory.memory_search` 并命中既往同模式经验；两轮快筛后线记忆 findings 109→**142**、entries 41、**consensus 0→3**（`__line__` 场景级 regime 条目、`thickness_um`×2）；提交 4 条提案（两轮各 2 条），人工复核（session）批准 1 条 → 写入 CONFIRMED、reuse_enabled 的 review revision；**次轮快筛报告在"既往经验检索"表中把这条人工确认经验（ref ad7d06cf）逐项用新窗口数据复核为"确认"** |
| Skills / Agents | **PASS** | `.claude/skills` 27 个、`.omp/agents` 17 个；`scripts/audit/skill-design.mjs` failures=0；镜像 `.agents/skills`、`.hermes/skills` 各 647 文件与源逐字节一致 |
| 真实工艺专家在线提问（Q&A） | **PASS（延迟偏高）** | 新建真实身份用户 `process_expert_l18`（id 900318，产线 run 角色）；omp chat 17m36s / 27 turns / 28 tool calls / 70 messages；现场拉在线 API 并与落盘 CSV 240 行交叉核对 0 差异；结论文本 3 868 字，与独立真值复算一致 |
| 默认是否 Fast | **否（deep-diagnosis 默认 full）** | `deep-diagnosis`→`run_config.run_mode="full"`（fdd886dc）；`online-diagnosis`（值守 `55023ca6`）、`improvement-advisory`（`c0ebe691`）等非深诊意图→`fast` |
| 时间控制 | **PARTIAL** | 200 turns 上限（`claude.max_turns`）偏低，改进建议 run 正好撞线失败；派单 60 min = full 深诊 `--max-time=3600`，深诊在 59m12s 被截断、未进入 Step 4；qwen-flash 首响应 2.5–3 min，值守 17 min、问答 17.6 min，非"实时"级 |

**一句话结论**：在线 API→定时值守（周期触发）→快筛告警→规则派单→（处方/深诊/快筛）→记忆/本体沉淀 的链路已在本机 IDD 内独立跑通并可持续循环（30 min cadence 两轮完成、第 3 轮排上），数据与数值结论可信、记忆闭环真实生效（人工确认的经验在下一轮被检索并复核）；但"自动闭环优化建议"支线**未走通到可执行处方**（三闸门前置条件缺失 + maxTurns=200 截断），自动派单深诊因 full 模式 + 60 min 上限 + Windows 子代理 spawn 缺陷**只完成到 Step 3**，且末段出现**并发 OMP 进程级联退出**的稳定性缺陷（见 §5.3）。因此本轮结论为：**在线接入、值守、快筛、记忆、专家问答通过；闭环处方与自动深诊为部分通过，修复后需复验**。

---

## 1. 验收环境与配置事实

| 项 | 值 |
|---|---|
| 后端 | Express，端口 3210；本轮干净重启 pid **143080**（`.runtime/.../backend.pid`） |
| 模型配置 | `config/local.yaml`：`omp.model: "ustc/qwen-flash"`（其余保留）；`omp.thinking=medium`、`auto_approve=true` |
| 进程参数（日志实测） | `omp.exe --mode=rpc -p --model=ustc/qwen-flash --auto-approve --thinking=medium --max-time=2700`（值守 run）；chat：`--max-time=7200` |
| RAG | 由后端托管（8764）；日志存在周期性 `RAG warmup retrieve failed: timeout` 警告（不阻塞） |
| 模拟产线 API | `http://127.0.0.1:55390`（`GET /health` → `{"ok":true}`；pid 178828，token `r18-plant-secret`，环境变量 `LINE_API_R18_PLANT_TOKEN`） |
| 白名单 | `integrations.line_api.allow_hosts: ["127.0.0.1"]`（仅配置文件路径） |
| 登录身份 | admin API token（user 1）；session user 21 `e2e_ontology`（对产线 manage，用于工具/值守配置与提案人工复核）；工艺专家 `process_expert_l18`（id 900318，run 角色） |

**环境坑（必须记录）**：在 agent PowerShell 会话内直接启动后端会继承沙箱注入的 PATH，导致 omp 的 bash 工具调用 `node` 报"句柄无效"，第一轮 watch run `ac2b05d8` 空转被停。改用 `scripts/r18_restart_backend.mjs`（node detached spawn，清理 `CUA_*`/`DOUBAO_*`/`NPM_CONFIG_*` 等，PATH 取注册表 User+Machine 合并，设 `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`）后重启解决。干净重启后 bash 中 `node` 仍偶发句柄无效，各 agent 均自行改用 `eval` + Python `subprocess` 绕过（增加了 turn 与耗时）。

---

## 2. 在线产线 API 接入（IDD 内置 line API 工具，不依赖 AWS）

- **工具注册**：`POST /api/lines/{lineId}/api-tools` → `r18_bopet_trend`（"BOPET 双拉一线 DCS 实时趋势（在线产线 API）"），201。
  - `POST http://127.0.0.1:55390/api/v1/trend/query`；bearer `env:LINE_API_R18_PLANT_TOKEN`；参数 `beginTime / endTime / tagGroup(默认 TDO)`；`time_range default_hours=24`。
  - 响应：`csv_file`（自动探测 `gb18030`、分号分隔）、`header_row=2`（第 1 行中文说明）、`skip_footer_rows=1`（合计行）、时间格式 `YYYY/MM/DD HH:mm:ss`（北京时间）、8 列中文列名映射 → `preheat_temp_C / stretch_temp_C / tdo_stretch_temp_C / tdo_set_temp_C / md_speed_m_min / td_speed_m_min / die_pressure_bar / thickness_um`；dataset profile `window / quick-screen / min_rows 120`；规格限 `thickness_um 49–51`。
- **连通测试**：`POST …/r18_bopet_trend/test` → 200，146 ms，1441 行 × 9 列，112 527 bytes，识别 `gb18030` + `;`。
- **正式拉取**：`POST …/r18_bopet_trend/pull` → 201，149 ms，landing=cache，落盘 `data/ingest-r18_bopet_trend-u21/r18_bopet_trend-…csv` + `.report_context.json` + `.manifest.json`；`/calls` 审计正常，Authorization/body 脱敏为 `***`。
- **Agent 侧工具面**：`idd_linedata`（`list_sources` / `fetch_window` / `stage_to_run`）与 `idd_memory`（`memory_search` / `memory_get` / `memory_propose`）作为原生 MCP 工具注入 omp；值守 run 实际调用了 `idd_linedata.list_sources`。
- 旧工具 `r7_bopet_trend`（55374）仍在注册表但未启动，未参与本轮。

### 2.1 本轮数据真值（独立复算，自 `workspace/diagnostic-runs/202612211340155_iddline_55023ca6/00_input/watch_window.csv`）

- 窗口 `2026-12-20T13:38:00Z → 2026-12-21T13:38:00Z`，1 441 行（60 s 采样），9 列。
- 膜厚 > 51 µm（USL）共 **221 行**，分两段（UTC）：`02:20–05:40`（201 行）与 `06:00–06:19`（20 行）；换算北京时间 `10:20–13:40`、`14:00–14:19`。峰值 **52.208 µm @ 2026-12-21T02:39:00Z**（10:39 北京）。
- 事件段 `02:20–06:19Z`（n=240）对比基线其余段（n=1201）：

| 参数 | 事件段均值±sd | 基线均值±sd | Δ | Welch t |
|---|---|---|---|---|
| tdo_stretch_temp_C | 189.53 ± 1.34 | 185.10 ± 0.38 | **+4.43** | 50.7 |
| die_pressure_bar | 5.335 ± 0.206 | 4.610 ± 0.043 | **+0.73** | 54.3 |
| td_speed_m_min | 164.81 ± 0.82 | 167.99 ± 0.31 | **−3.19** | −59.5 |
| md_speed_m_min | 41.63 ± 0.11 | 42.00 ± 0.09 | −0.37 | −50.3 |
| thickness_um | 51.83 ± 0.51 | 50.02 ± 0.12 | **+1.81** | 54.7 |
| tdo_set_temp_C | 232.26 ± 0.18 | 232.06 ± 0.22 | +0.20 | 15.2（工程上可忽略，设定未变） |

- OLS：`thickness ≈ 38.57 + 2.484 × die_pressure`（全窗 n=1441，r=0.9958，残差 sd 0.065 µm；事件段 r=0.9928）。`corr(tdo_stretch_temp, die_pressure)=0.991`（强共线）。

---

## 3. 定时任务与值守

**策略**（session user 21 `PUT /api/lines/{LINE}/watch/policy`）：`source_id=r18_bopet_trend`、`harness=omp`、`cadence_minutes=30`、`window_rows=240`、`task_brief`（industrial-sentinel 快筛 / memory-first / `idd_memory` / `idd_linedata` / 纯分析建议 / memory_propose）、`validation_hints=[]`、escalation `{same_signature_window_h:24, max_dispatches:1, escalate_to:'improvement-advisory'}`。`POST …/watch/enable` 成功于 13:33:32Z。

| 时间（UTC） | 事件 |
|---|---|
| 13:33:32 | watch 启用 |
| 13:33:43 | 调度器首次 tick 自动触发 `ac2b05d8`（受宿主 PATH 污染空转，人工 stop） |
| 13:38:00.793 | 干净重启后 `POST …/watch/run-now` 触发 `55023ca6` |
| 13:55:08 | run `55023ca6` 完成（17m07.7s）；13:55:09.281 schedule_run finished（总 17m08.5s） |
| 13:55:08–09 | 自动生成 44 条 incident + 派单决策（见 §4） |
| 14:08:09.085 | **周期准点触发**第 2 轮 `13cfedc7`（next_run_at 14:38:09Z）；因并发 2/2 满（`fdd886dc`+`c0ebe691`）排队 |
| 14:28:58.7 | `c0ebe691` 失败让出执行槽 → `13cfedc7` 实际起跑（run 目录 14:29:46 建立） |
| 14:38:09.940 | **周期准点触发**第 3 轮 `f92215ee`（排队，位置 1） |
| 14:46:41.874 | `13cfedc7` 完成（schedule_run 计时 38m32s，含排队 21.6 min；实际执行 14:29:46→14:46:41 ≈ 16m55s）；随后 `f92215ee` 于 14:46:41.9 起跑 |
| 14:54:21–25 | `fdd886dc` 到 max-time 退出；系统连续起跑 `13a9e553`、`e01ee2d4`，随后 `f92215ee`（已跑 7m41s）、`13a9e553`（起跑 2 s）同秒以 code=1 退出，`e01ee2d4` 报 `OMP tool commands missing` 失败（详见 §5.3） |
| 15:08:09.940 | 下次 watch 触发时刻（next_run_at；后端 health ok，activeRuns 0） |

**快筛 run `55023ca6` 事实**：
- intent `online-diagnosis`，omp；397 事件 / 93 turns / 104 tool calls：`read 8, bash 43, eval 39, todo 9, write 1, idd_memory.memory_search 1, idd_linedata.list_sources 1, idd_memory.memory_propose 2`。
- 实际使用 skills：`industrial-watch-dispatch`（Protocol W）、`industrial-sentinel`、`industrial-analysis-auto`；脚本：`setup.mjs`、`sentinel.py`、`build_baseline.py`、`build_screen_report.py`、`quality_gate.mjs`、`sentinel_ontology_prepare.py`。`run_config.run_mode="fast"`。
- 产物：`.pipeline_events.jsonl`、`report.md`(9 618 B)、`run_manifest.json`、`00_input/`（`report_context.json`、`run_config.json`、`watch_window.csv` 112 527 B、`context/line_memory.json` 42 722 B）、`sentinel/alert.json`(160 428 B)、`watch_report.md`(28 717 B)、`quick_screen_report.html`(178 462 B)、`watch_baseline.json`、`watch_baseline_7param.json`；`01_ontology/` **为空**。
- 告警 143 条：`critical | window_projection | WINDOW_OUT_OF_RANGE` 1；`high`：MAHALANOBIS_OUTLIER 3、ROBUST_Z_OUTLIER 5、NELSON_R1 13、R5 20、R6 32；`warn`：REGIME_CHANGE_NEW 1、NELSON_R2 46、NELSON_R3 22。核心发现：膜厚越限 221 行 > 51 µm，持续约 4.2 小时。
- results 库已自动写入 `result_id=55023ca6`（intent online-diagnosis，omp，has_report/has_html=true，completed_at 13:55:08）。
- **第 2 轮 `13cfedc7`（周期自动触发，已实际执行并完成）**：omp + online-diagnosis + fast；116 turns / 121 tools；14:29:46→14:46:41（≈16m55s）；窗口 `2026-12-20T14:08:09Z→2026-12-21T14:08:09Z`（1441 行，sha256 `9e1f4b…68c1b9`），并从在线工具拉取历史窗 12-05→12-20（22 411 行，落 `00_input/history.csv` 1.75 MB）建基线 `build_baseline.py` → `watch_baseline.json`（prior v1.0.0）。产物（23 个）：`01_ontology/{ontology.json 7832B, ontology_brief.json 9064B, ontology_brief.md 4912B, ontology_coverage.json 5064B, ontology_reuse.json}`、`04_diagnostics/watch_conclusion.json`、`sentinel/{alert.json 130058B, watch_report.md 23113B, quick_screen_report.html 170372B, watch_baseline.json}`、`report.md` 8275 B、`run_manifest.json`；报告声明 `quality_gate.mjs` 7/7 PASS、`zero_llm=true`；本体复用 `online_06e8ee95…/sentinel/v2`。告警 109 条（high 41 / warn 68，含 WINDOW_OUT_OF_RANGE 1 条封顶 warn 因本体窗口 `confirmation_needed=true`）；结论：221/1441 行（15.34%）越出 [49,51]，两段 02:20:09–05:40:09Z（201 行）+ 06:00:09–06:19:09Z（20 行），峰值 52.208 µm @ 02:39:09Z（idx751）；事件段相对前 60 行：tdo_stretch_temp +4.763 °C、die_pressure +0.754 bar、td_speed −3.276 m/min、thickness +1.853 µm；当前值 49.947 µm、投影 hours_to_edge≈191.8 h（info，无近期越界风险）；`watch_conclusion.json` 置信度 0.8，显式声明"伴随关系、因果归属未验证"；报告 §1 用 6 条既往记忆逐条核验（人工确认条目 ad7d06cf 复核为"确认"，无 contradicted）。
- **第 3 轮 `f92215ee`**：14:38:10Z 周期触发排队，14:46:41.9 起跑，14:54:23 在并发崩溃事件中退出（status=stopped，≈7m41s），部分产物：`01_ontology/ontology.json` 7832B、`sentinel/alert.json` 124602B、`watch_report.md` 22829B、`00_input/watch_baseline.json`、`00_input/watch_config.json`、`00_input/history_15d.csv` 等 12 文件；`data_schedule_runs` 行仍为 `started`（`finished_at=null`），而 `data_schedules.last_status="completed"`（状态不一致，见 §10）。

---

## 4. 自动派单 / 自动分发（闭环触发器）

- 规则源：`app/backend/src/services/dispatch-rules.mjs`：R1 多变量 ≥high→deep-diagnosis；R2 SPC NELSON_R1/R5/R6 high→quick-screen；R3 复发升级→improvement-advisory；R4 window_projection ≥warn→improvement-advisory；R5 其余不派单。
- 快筛完成瞬间生成 **44 条新 incident**（analyzing critical 1、analyzing high 1、open high 28、open warn 14）；第 2 轮快筛完成（14:46:41Z）又新增 `INC-20261221-d76e`（WINDOW_OUT_OF_RANGE，warn）与 `INC-20261221-cc77`（MAHALANOBIS_OUTLIER，high），并对既有 incident 累加 `windows_detected`（如 NELSON_R3/HIGH 等 → 2 窗）。当前该产线共 **69 条 incident：open 67 / analyzing 2**。
- 实际派出：
  - 第 1 轮：`DSP-20261221-8114` → `INC-20261221-7e76`（WINDOW_OUT_OF_RANGE，critical）→ `improvement-advisory`，run `c0ebe691`，理由"R4 漂移投影触限 → 提前处方"；`DSP-20261221-e4d4` → `INC-20261221-732f`（MAHALANOBIS_OUTLIER，high）→ `deep-diagnosis`，run `fdd886dc`，理由"R1 多变量联合超限 → 根因分析"。
  - 第 2 轮：`DSP-20261221-e2e8` → `INC-20261221-cc77`（MAHALANOBIS_OUTLIER，high）→ `deep-diagnosis`，run `13a9e553`（排队 8 min 后于 14:54:21 起跑，2 s 后随并发崩溃退出，未建 run 目录）；`DSP-20261221-1b67` → `INC-20261221-d76e`（WINDOW_OUT_OF_RANGE，warn）→ `improvement-advisory` skipped（执行上限 2 个活动派单）。
- 决策汇总（13:55 以后）：`dispatched 2 / failed 1 / skipped 52 / suppressed 34`（suppressed 均为 R5 低严重度仅入看板）。第 1 轮其余 42 条 skipped reason"执行上限 2 个活动派单（稍后可重放）"。
- 失败回写：`c0ebe691` 14:28:58Z 终态 failed → 决策 `DSP-20261221-8114` status=`failed`、reason"派单运行终态 failed: Query stopped: omp_process_exit:1"；incident `7e76` 自动回到 `open`（可 `POST /api/watch/incidents/:id/dispatch-now` 重放；**当前不会自动重派**）。
- **终态回收缺口**：`fdd886dc`、`13a9e553` 的 run 终态是 `stopped`（非 failed/completed），派单执行器未将其回收——两条决策仍为 `dispatched`、incident `732f` 与 `cc77` 仍停在 `analyzing`（updated_at 14:46:41），调度表 `last_status` 也与 `data_schedule_runs` 不一致（§10 P1）。
- 派单提示词（Protocol D）包含：事故卡（incident-context/1.0 JSON 原文写入 `00_input/context/incident_context.json`）、同窗口数据路径、规则轨迹、定向复诊约束（不重跑无关全量分析）。`fdd886dc` 的 `run_config.user_objective` 被正确填充为针对 732f 的三问目标；`c0ebe691` 的 `run_config.data_path` 与 `user_objective` 为空（提示词内有路径与理由），属小不一致。

---

## 5. 两个自动派单运行结果

### 5.1 `c0ebe691` — improvement-advisory（闭环优化建议）：**FAILED @ 33m44s / 200 turns**

- 启动 13:55:09Z（omp、fast、timeout 60 min、max_turns 200）；于 **14:28:58Z** 被 OMP 客户端以 `OMP run c0ebe691 exceeded maxTurns=200 — stopping` 终止（进程 exit 1 → 后端记 `Query stopped: omp_process_exit:1`）。201 turns，205 次工具调用（多为读 imacore / sentinel 源码）。
- 失败前已产出的实质产物：
  - `01_ontology/ontology.json` 4 947 B（最小本体，**机制边 0 条**；已入产线本体库 `improvement/v1`，provenance 见 `data/ontology_store/06e8ee95…/improvement/v1/`）；
  - `02_evidence/dose_response.json` 23 997 B、`window_check.json`；
  - `advisory/advisory_actions.json` 34 538 B、`charts.json` 35 100 B、`objective_resolved.json` 3 028 B；`sentinel/alert.json`、`watch_report.md` 副本。
- `advisory_actions.json` 关键内容：
  - `status: "not_actionable"`、`mode: "advisory"`、**`actions: []`（0 条）**、`prescriptions: 8` 条；
  - 目标为系统推断 `{die_pressure_bar, direction: min}`（推断依据：偏离度 0.182 × |r| 0.996 × log10(1441)），未确认；
  - `waterline.max_achievable_grade = "none"`；五因子：`attribution_available=false, mechanism_edges=0, dead_time_provided=false, designed_window_available=false, objective_confirmed=false`；
  - `degradations`：`doe_windows skipped (not requested)`、`tuning_memory_attribution skipped (no action_log)`、`temporal_precedence not_estimable (dead_time 缺省)`；
  - 8 条 prescription 均为"先补本体机制边（industrial-ontology-builder）或先做小试验证"，例如 `preheat_temp_C→die_pressure_bar`、`tdo_stretch_temp_C→die_pressure_bar`、`md_speed_m_min→die_pressure_bar` 等。
- 未产出：`advisory/chapter.md`、HTML 处方页、`quality_gate.mjs` 自检（tamper-seal）、最终 `report.md`。
- 评价：
  - **引擎侧是诚实的**：三闸门（数据 / 机理 / 归因）前置条件不满足时输出 `not_actionable`（exit 2），不编造 A/B 级建议——符合设计。
  - **但自动派单语境下不可用**：派单没有携带显式目标（如"把 thickness_um 稳定在 49–51 µm"）与 `dead_time`；产线 API 工具契约无 `dead_time` 字段；本轮 run 本体没有机制边（`mechanism_edges=0`）；agent 在 200 turns 内把大量轮次花在读引擎源码上而非完成产物 → 撞 `max_turns=200` 硬顶失败。
  - 这解释了为什么"R4 提前处方"在本轮**没有变成可执行处方**：不是数据没有信号（数据里 Δ+4.43 °C / +0.73 bar / −3.19 m/min / +1.81 µm 的强信号俱全），而是闭环前置配置缺失 + 运行预算不足。

### 5.2 `fdd886dc` — deep-diagnosis（根因定向复诊）：**STOPPED @ 59m12s（full 模式 max-time 截断，只完成到 Step 3）**

- 启动 13:55:10.4Z（omp `--max-time=3600`、**full**、ontology full、timeout_minutes 60、max_turns 200）；`user_objective`：针对 `INC-20261221-732f`（MAHALANOBIS_OUTLIER，模头压力/横拉速度/温度组合，02:06–06:19 事件段）回答：①是否复现（量化）②与既往确认经验一致或矛盾 ③可执行处方或 needs_more_data；禁止无关全量排查。
- 终态：**14:54:21.5Z omp 进程 exit 1（`--max-time=3600` 到点）**，后端记 `status=stopped`、`error_message=null`、`completed_at=null`；总耗时 **59m12s**，92 turns / 98 tools（554 事件），末段 turn 92 处于 `wait` 空等。**未进入 Step 4 Diagnostician**：无 `04_diagnostics/`、无 `report.md`、无 judge/HTML。
- `.pipeline_events.jsonl` 时间线：
  - 13:57:20 run_initialized；13:58:15 step_start inspect；14:00:42 step_complete inspect（`00_input/{input_manifest,user_context,run_config}.json`、`00_input/context/incident_context.json`）；
  - 14:12:22 context-builder agent_complete（本体 + clarification_needed）；14:12:38 step_complete 带 **fallback "main_agent_minimal_ontology"，原因 "subagent stalled on host spawn bug; minimal valid ontology built per fallback protocol"**；14:22:08 context-builder 再次完成（`01_ontology/ontology.json` 19 299 B、`rag_deep_understanding.json` 7 513 B、`clarification_needed.json`）；
  - 14:26:40 data-processor agent_start（备注："retry after 14:00 attempt failed on host spawn bug (exit 126)"）；
  - 14:42–14:47 产出 `02_processed/`：`analysis_plan.md`、`analysis_parameter_selection.json`、`scenario_classification.json`、`feature_summary.json`、`validate_report.json`、`anomaly_report.json`、`expert_stats.json`、`data_analysis_conclusion.json`(27 977 B)；`03_figures/`：`visual_analysis.json`、`image_captions.json`、`plot_manifest.json`；`06_scripts/`：`stats.awk`、`expert_analysis.awk`、`expert_stats.awk`、`context_builder_checklist.md`；
  - 14:47:49 `artifact_check_complete`：**`skipped_stage=vlm_analysis`，原因 `host_spawn_bug_no_png_rendering; L4_captions_fallback_written`**；`step_complete data_processor`；随后在等待/准备 Step 4 时到 max-time 被杀。
- **被截断前已产出的有效分析结论**（`02_processed/data_analysis_conclusion.json` 的 `baseline_script_results.key_findings`，可复查）：
  1. 事故**确定性复现**：thickness > 51 µm 共 221 行（15.34%），两段 02:20–05:40Z（201 行，峰值 52.208）+ 06:00–06:19Z（20 行，峰值 52.083）；与既往记忆（ref fff6a0e2）的 221 行/峰值 52.208/时段完全一致——"独立重算验证，非复制"；
  2. **多变量联合超限复现**：6 维 Mahalanobis d² 峰值 **5349.73 @ idx891（04:29）**，为 χ²(6,0.999)=22.7 的 236 倍；696 行（48.3%）d²>22.7；MAHALANOBIS_OUTLIER 签名深度成立；
  3. 三参数与厚度即时强耦合且通过反伪检查：`die_pressure_bar r=0.9958`（事件段 0.9946、detrended 0.9957、LOO 稳定、Simpson 方向一致）；`tdo_stretch_temp_C r=0.9897`（事件段 0.9922、detrended 0.9919）；`td_speed_m_min r=−0.9649`（事件段 −0.9702；**Simpson 标记方向反转**：基线段 +0.23 vs 事件段 −0.97）；CCF 全部 lag=0 最优（无需滞后补偿）；
  4. **onset 顺序（4σ 持续越界）**：`die_pressure_bar 02:12 → thickness_um 02:14 → td_speed_m_min 02:15 → tdo_stretch_temp_C 02:18 → md_speed_m_min 02:33`——模头压力最先越界、厚度 2 min 后响应，TDO 拉伸区温度**晚于**厚度与横拉速度越界。这一时序细节对专家问答给出的"TDO 温度→模头压力→膜厚"方向链构成重要反证/约束：两者高度共线（r=0.991），需在完整诊断阶段用竞争假设判别（数据侧更支持模头压力为首发变量）。
- 评价：full 模式 9 步（历史 ≈115 min）在 60 min 派单预算内**必然截断**；子代理 spawn 故障（context-builder stalled、data-processor exit 126、VLM PNG 渲染不可用走 L4 caption fallback）进一步拖慢。截断前产出的 Step 3 结论本身质量高（与独立复算一致），但没有诊断/证据链/报告，不能算完成派单目标。

### 5.3 末段并发崩溃事件（14:54:21–14:54:25）：**疑似 OMP 并发/清理互相干扰**

- 事实链（`logs/backend-clean.out.log` + DB + snapshot）：
  1. 14:54:21.478 `fdd886dc` 到 max-time 释放槽 → 启动排队中的 `13a9e553`（deep-diagnosis，独立 `--config=…Temp\idd-omp-tools-qctflO\idd-config.yml`，`--only-mcp=idd_ontology,idd_memory,idd_linedata`）；
  2. 14:54:21.571 `OmpClient` 记录 `fdd886dc` 进程 exit code=1；
  3. 14:54:22.535 又释放一个槽 → 启动排队中的 `e01ee2d4`（另一产线 `ln-fab80d6d_diag` 的 quick-screen，独立 config 目录 `…d6jbXU`，`--only-mcp=idd_ontology,idd_linedata`）；
  4. 14:54:23.573 **已在运行 7m41s 的 `f92215ee`（watch 第 3 轮）exit code=1**；14:54:23.604 **`13a9e553`（起跑仅 2 s）exit code=1**；
  5. 14:54:23.728 `e01ee2d4` 报 `OMP tool commands missing: mcp__idd_ontology_*, mcp__idd_linedata_*`，14:54:25.5 exit code=1 → 终态 failed（`Query stopped: omp_tools_unavailable`）。
- 结果：`f92215ee`、`13a9e553` 为 `stopped`（无 error_message），`13a9e553` 未建 run 目录；`e01ee2d4` failed；后端本身健康（pid 143080 未重启，`/api/health` ok，activeRuns 0，scheduler tick 正常，lineApi tools 7 / calls_24h 46(failed 3)）。
- 归因假设（**未定位到确切代码路径**）：OMP 原生工具的 loopback broker 或进程清理资源共享/被提前关闭——当一个 omp run 结束并清理运行时，其他并发 omp 实例的 MCP 工具连接随之中断（exit 1），紧接着 probe 不到工具（`omp_tools_unavailable`）。此前两实例并发（`c0ebe691`+`fdd886dc`，`fdd886dc`+`13cfedc7`）持续 8–33 min 都正常，触发点精确落在"第 1 个 omp 退出 + 1 秒内连续补位 2 个新 omp"这一组合，建议优先排查 `services/tool-runtime.service.mjs` 的 broker 生命周期与 `OmpClient` 退出清理的作用域（是否按 run 隔离、是否 close 了共享端口/配置目录）。

---

### 5.4 `13a9e553` / `e01ee2d4`（其余派单与队列运行）

- `13a9e553`：deep-diagnosis（INC-20261221-cc77），14:46:41 排队，14:54:21 起跑，2 s 后 stop，无产物。
- `e01ee2d4`：另一条产线（`ln-fab80d6d_diag`，quick-screen，timeout 40 min、max_turns 220）14:49:41 排队，14:54:22 起跑即失败（`omp_tools_unavailable`）——非本产线，仅作为并发崩溃的旁证。

---

## 6. 产线本体与知识

- 全局本体存储（`GET /api/ontology/overview`）：`data/ontology_store`，**72 scenes / 133 versions / reuse_total 196 / bytes 4 313 202 / signals 1 212 / relationships 308 / broken_scenes []**；`by_quality`: unvalidated 121 / validated 12；`by_origin`: agent 119 / user 2 / diagnosis 12；最近更新 2026-12-21T10:34:46Z；`index.json` 134 entries。
- 产线注册场景（`GET /api/lines/{LINE}/ontology/scenes`）：`r16_live_integration_quick_screen`、`r14_live_integration_quick_screen`、`r7_external_api_bopet_quick_screen`、`online_06e8ee95…`、`r7_live_bopet_quick_screen_v2`、`watch_06e8ee95…` 等（来自历史运行）。
- 产线本体视图（`GET /api/line-memory/lines/{LINE}/ontology`）：本轮 `c0ebe691` 14:00:32 写入后出现 1 个场景 `06e8ee95…` v1（unvalidated、origin=agent、build_mode=prior_knowledge、built_from_run=c0ebe691）。
- 本轮值守两轮对比：首轮 `55023ca6` 的 `01_ontology/` **为空**；次轮 `13cfedc7` 正常落 `01_ontology/`（`ontology.json` 7 832 B、`ontology_brief.json` 9 064 B、`ontology_brief.md` 4 912 B、`ontology_coverage.json` 5 064 B、`ontology_reuse.json` 310 B），复用 store 场景 `online_06e8ee95…/sentinel/v2`（`reused_from` 指向 `data/ontology_store/online_06e8ee95…/sentinel/v2/ontology.json`，`reused_at 14:34:36Z`），并输出 `04_diagnostics/watch_conclusion.json`（watch-conclusion/1.0，confidence 0.8，含 6 条 prior_experience 核验结果、6 条 assumptions、`needs_more_data:null`）。说明值守→本体/结论的通道在次轮工作正常，首轮缺失属行为不一致（agent 当轮未做本体准备阶段），仍需统一（P1）。
- 缺口：
  1. 首轮值守 run `55023ca6` 无 run 本体（与次轮 `13cfedc7` 不一致，属可复现性/一致性问题）；
  2. `c0ebe691` 生成的本体仅 4.9 KB、**0 条机制边**（`waterline.mechanism_edges=0`）；其读取的 `parameter_to_physics.json` 是通用制造参数族（spindle_temp_C、cutting_force_N、surface_roughness_Ra_um 等），与 BOPET 参数（tdo_stretch_temp_C / die_pressure_bar / td_speed_m_min / thickness_um）**无映射** → 机理闸门必然不过；
  3. 全局本体 121/133 为 unvalidated，质量治理未闭环。
- 知识观测/检索：run `55023ca6` 产生 `knowledge_observations` 14 行、`knowledge_retrievals` 53 行（DB 实测）。

---

## 7. 记忆经验复用

- 线记忆存储 `data/line_memory/06e8ee95-dee9-4111-9888-02750429038b/`：`findings.jsonl` 102 809 B、`consensus.json` 70 720 B、`state.json`（快筛完成 13:55:08 时写入）。
- 运行前后对比（第 1 轮快筛后）：findings 109 → **126**；entries 39 → **40**；**consensus 0 → 3**（`__line__` 场景级 regime 条目：independent 3 / corroboration 8；`thickness_um` 两条）；candidate 24 / singleton 13 / competing 0 / refuted 0 / stale 0。
- 第 2 轮快筛（`13cfedc7`）之后（最终）：findings **142**、entries **41**、consensus **3**、candidate 24、singleton 14、competing 0 / refuted 0 / stale 0；`memory_proposals`：approved 1 / pending 13（含历史遗留）。
- 检索使用：
  - 快筛 run 通过 `idd_memory.memory_search`（原生 MCP）及 bash `mcp__idd_memory_memory_search` 检索"膜厚越限/TDO 温度/模头压力/横拉速度"经验，报告记录多条 ref（如 `4ef9f370…`、`0a8ef58c…`、`35c0907d…`）并标注"部分证实 / 方向一致 / 同模式复现"，无矛盾反证；
  - `c0ebe691` 的思考记录亦显示记忆检索结论："`tdo_stretch_temp_c` 漂移频繁（Nelson 规则），`thickness_um` 显著漂移（Theil-Sen 0.532%/day）——与 R4 漂移投影触限一致"。
- 记忆提案（`memory_proposals`）：
  - `MP-a40045dd-31b7-4415-a711-2311025ce30d`："BOPET-L1 膜厚越限事件：TDO 拉伸区温度爬升伴随模头压力上升（2026-12-21 02:20-06:19 越上规格界 221 行）"，证据引用 `sentinel/alert.json`、`watch_report.md`、`watch_window.csv`、`quick_screen_report.html`；
  - `MP-c340246a-26b3-44d0-97c4-5e8999e5d41a`："BOPET-L1 事件段多参数同发模式：TDO 温度+模头压力+横拉速度+膜厚四参数同步阶跃（R2/R6 同向漂移）"；
  - 人工复核演示：session user 21 通过 `POST /api/memory-proposals/{id}/approve` 批准 `MP-a40045dd…` → 生成 CONFIRMED、`reuse_enabled=true` 的 human-review revision（仅此路径才可被 `memory_search` 检索到），审计行 `approve` 落库；`MP-c340246a…` 仍为 pending。证据：`evidence/memory-proposal-review.json`。
  - 次轮快筛（`13cfedc7`）又提交 2 条 pending：`MP-cd33d226-2dec-490f-ae8a-52c49ad4b620`（"R6 BOPET 一线 TDO 拉伸区温度+模头压力联动超厚事件签名（伴随关系）"）与 `MP-e3686009-df98-4650-bd3d-a120889c834f`（"R6 BOPET 一线膜厚超上规格事件复现（12-21 02:20-06:19Z，221 行 >51 µm，峰值 52.208 µm）"）。
  - **记忆复用闭环的实证**：次轮快筛报告 §1"既往经验检索"检索到 6 条记忆并逐条核验，其中第一条即本轮人工确认的 `ad7d06cf`（"本线人工确认（ad7d06cf）：窗口 12-20T13:38Z–12-21T13:38Z thickness_um 221 行 >51 µm、峰值 52.208 µm、事件段 tdo_stretch_temp_C +4.2 °C、die_pressure_bar +0.82 bar"），用新窗口（14:08Z 起）数据复核结论为"**确认**（本窗 221 行越限、峰值 52.208 µm @ idx751；+4.76 °C、+0.75 bar，方向与量级一致）"，并注明两窗重叠 96.5% 按同一事件处理；无 contradicted 条目。

---

## 8. 真实工艺专家在线问答（Q&A）

- 身份与授权：注册新用户 `process_expert_l18`（id **900318**，role user，email `expert-l18@bopet.local`），由 user 21 `PUT /api/lines/{LINE}/members/900318 {role:'run'}` 授权产线访问（run 级）。
- 会话：`POST /api/chat/start {harness:'omp', title:'BOPET一线膜厚超限工况咨询（工艺专家王工）', prompt:…}` → `chatId=chat_1797860298732_2rz4kp`；13:38:18.7Z 启动，**17m36s** 结束（result `durationMs=1055751`、27 turns、28 tool calls、70 messages、stopReason success），完成状态 active=false；答案 3 868 字。
- Agent 实际动作：读取产线/工具提示后，**现场实拉在线 API**（`http://127.0.0.1:55390/api/v1/trend/query`）落盘 `workspace/r18_live_check_20261221.csv`；自行处理 GB18030 解码与 `YYYY/MM/DD HH:mm:ss`（北京时间）解析；将在线拉取值与系统落盘 CSV 在 10:00–14:00（北京）重叠 240 行做交叉核对，**0 差异**（sha256 记录 `8441b3c1…`）；随后做 Welch t、OLS、共线性检查与反事实估算。
- 回答要点（与独立真值复算一致）：
  - **现状**：线体现已恢复（21:40 膜厚 49.92 µm 规格内）；单发越限事件：10:06 起渐变、10:20 首超 51 µm（事件内 91.8% 点超标）、13:41–14:34 同步渐变回落、14:35 恢复；全窗 221 行 >51 全部落在该事件内；峰值 52.21 µm。
  - **异常段 vs 正常段（Welch t）**：`tdo_stretch_temp_C` 189.25±1.70 vs 185.16±0.63（Δ+4.10，t=36.8）；`die_pressure_bar` 5.29±0.26 vs 4.62±0.09（Δ+0.67，t=39.1）；`td_speed_m_min` 165.02±1.09 vs 167.95±0.50（Δ−2.94，t=−40.8）；`md_speed_m_min` 41.66 vs 42.00（Δ−0.34）；`tdo_set_temp_C` Δ+0.17 可忽略；`thickness_um` 51.85±0.65 vs 50.05±0.24（Δ+1.80，t=39.5）。
  - **因果链**：TDO 拉伸区温度控制偏差（PV +4.1 °C，定型区设定未变）→ 模头压力 +0.67 bar、横拉速度 −2.9 m/min → 膜厚 +1.8 µm；OLS 全窗 `th ≈ 38.57 + 2.48×die`（异常段 38.79+2.44×die，r=0.993，残差 sd 0.06 µm），反事实 `die=4.62` → 预测 50.08 µm 回规格内；**诚实披露共线性**（`tdoSt–die r=0.991`、`td–th −0.96`）为强指向而非确证。
  - **建议**：**P0** 查 TDO 拉伸区控温回路（热电偶/冗余测点、加热占空比与冷却水温；PV 仍 >187 °C 或再爬升→停机检查）；**P1** 核对模头压力设定-实际偏差，评估换网器/熔体泵（压力 >5.0 bar 且温度正常持续→安排换网）；**P2** 建软测量在线预警 `die>4.8 bar 或预测 th>50.8 µm`（回放会在 10:08–10:10 触发，早于首超约 10 分钟）；**P3** 调取 13:41–14:34 恢复段 DCS 操作日志，确认人工干预还是自动恢复。
  - **数据来源声明**：在线 API 实拉、落盘 CSV（sha256 `8441b3c1…`）、line_memory 109 条 findings 无方向性已确证条目。
- 说明：专家回答中的异常窗口统计基于其自选的 219 行子区间（10:20–14:00 北京），与本报告 §2.1 的 240 行事件段（02:20–06:19Z）口径略有差异，方向、量级与显著性完全一致；"14:34/14:35 恢复"对应回落段尾部，真值表 >51 µm 的最后一行在 14:19（北京）——不影响结论与建议。
- 体验评价：**能答、答得对、有证据、有处方**；但 17m36s/问 的往返时间只适合"异步专家助手"场景，不适合控制室实时问答；首 token 延迟约 2.5–3 min，是主要体感瓶颈。

---

## 9. Skills / 引擎 / 默认模式与时间控制

### 9.1 Skills 与 Agents（静态 + 动态）

- `.claude/skills` **27** 个：industrial-analysis-auto、industrial-analysis-enhance-auto、industrial-data-preprocessor、industrial-data-processor、industrial-hetero-preprocessor、industrial-deep-analysis、industrial-diagnostician、industrial-judge、industrial-physical-auditor、industrial-reporter、industrial-html-visualizer、industrial-html-reviewer、industrial-enhanced-html-visualizer、industrial-enhanced-html-reviewer、industrial-ontology-builder、industrial-physics-bridge、industrial-sentinel、industrial-tuning-memory、industrial-optimizer-loop、industrial-improvement-advisor、industrial-line-stability-report、industrial-doe-analyzer、industrial-doe-orchestrator、industrial-watch-dispatch、rag-knowledge-builder、diagnostic-html-visualizer、darwin-skill。
- `.omp/agents` **17** 个：context-builder、data-processor、vlm-visual-analyzer、diagnostician、judge、report-reviewer、reporter、html-visualizer、html-reviewer、deep-analyst、physics-bridge、enhance-orchestrator、enhanced-visualizer、enhanced-html-reviewer、doe-analyst、optimizer-pilot、improvement-advisor。
- 审计：`node scripts/audit/skill-design.mjs` → failures=0；`node scripts/sync-harness-skills.mjs --check` → `.agents/skills`、`.hermes/skills` 各 647 文件与 `.claude/skills` 逐字节一致。
- 本轮动态验证到的 skill 执行面：`industrial-watch-dispatch`（Protocol W 值守 / Protocol D 派单复诊）、`industrial-sentinel`（sentinel.py 批筛 + 基线 + HTML + quality_gate）、`industrial-analysis-auto`（setup.mjs；深诊 full 流程）、`industrial-improvement-advisor`（improvement_analyzer.py 部分执行，未到 quality_gate）、`industrial-ontology-builder`（context-builder 本体 + RAG 深解，深诊 run）。
- 外部能力面：`GET /api/external/v1/capabilities` 列出 8 个 intent（deep-diagnosis 为默认、stability-report、quick-screen、online-diagnosis、doe-analysis、experience-mining、optimizer-campaign、improvement-advisory）；omp harness `runs_capable=true / session_resume=true / memory_tools=true / shared_knowledge_execution=false`；`/api/external/v1/data/tools` 含 `r18_bopet_trend`。14 个执行引擎中本轮只使用 omp。

### 9.2 默认模式：是否 Fast？

| 意图 | 本轮 run | `run_config.run_mode` | 说明 |
|---|---|---|---|
| deep-diagnosis（**默认意图**） | `fdd886dc`（自动派单深诊） | **`full`** | 默认 full，ontology 也是 full；9 步完整证据链（历史实测 ≈115 min）；fast 模式才走 8 步精简（≈35–45 min） |
| online-diagnosis（值守快筛） | `55023ca6` | **`fast`** | 非深诊意图的 intent 指令明确 `setup.mjs --mode fast` |
| improvement-advisory（闭环建议） | `c0ebe691` | **`fast`** | 同上 |

**结论**：系统**默认不是 Fast**——默认意图 deep-diagnosis 走 full；只有值守/快筛/建议类意图走 fast。若期望自动派单在 60 min 内产出深诊报告，需要把派单深诊显式设为 fast 或放宽超时/续跑。

### 9.3 时间与预算控制（配置 + 实测）

| 参数 | 值 | 来源 |
|---|---|---|
| `claude.max_turns`（诊断 run 每轮 turn 上限） | **200**（0=不限） | `config/default.yaml` L45；`diagnostic_runs.max_turns` |
| `omp.timeout_minutes` | 120 | `config/local.yaml` / loader 实测 |
| `diagnosis.watch_timeout_minutes` | 45（`--max-time=2700`） | config；日志实测 |
| `diagnosis.dispatch_timeout_minutes` | 60 | DB `diagnostic_runs.timeout_minutes` |
| chat `--max-time` / 单轮空闲超时 | 7200 s / 10 min | 日志 / `diagnosis.chat_turn_idle_timeout_minutes` |
| `diagnosis.max_concurrent_runs` | 2 | config |
| `diagnosis.watch_max_active_dispatches` | 2 | config |
| `diagnosis.schedule_tick_ms` | 15 000 | config |
| watch cadence | 1 800 s（30 min） | `data_schedules.cadence_seconds` |

实测耗时：值守快筛第 1 轮 **17m08s**（93 turns / 104 tools）；第 2 轮 **≈16m55s** 执行（116 turns / 121 tools；含排队共 38m32s）；第 3 轮 7m41s 被并发崩溃打断；专家问答 **17m36s**（27 turns / 28 tools）；改进建议派单 **33m44s 失败**（201 turns，撞 200 上限）；深诊派单 **59m12s 被 max-time 截断**（92 turns / 98 tools，full，仅到 Step 3）；第 2 单深诊 `13a9e553` 起跑 2 s 即死于并发崩溃；qwen-flash 首轮响应 2.5–3 min（turn 0 心跳 ~150 s）。

---

## 10. 流程合理性评估与问题清单

**合理的部分**
1. 端到端链路在同一套 IDD 内闭合：在线 API 工具 → scheduler 定时补拉 → omp Protocol W 快筛（memory + linedata + sentinel 脚本）→ alert/incident → 规则派单 → 意图 run → 终态回写。（不依赖 AWS 或任何外部系统。）
2. 产物结构化、可审计：每个 run 有 `run_config.json`、`.pipeline_events.jsonl`、report/HTML/JSON；results 库、line_memory、knowledge_*、memory_proposals 均有落库与审计。
3. 快筛数值正确：1 critical（window_projection）+ 多变量/SPC 告警与 221 行越限事实吻合；专家问答独立复算一致（Δ 与 t 值、OLS、共线性披露）。
4. 记忆闭环真实工作：memory-first 检索、提案→人工批准→CONFIRMED 可复用 revision、共识条目形成（0→3）。
5. 三闸门诚实：improvement-advisor 在缺目标/缺机制边/缺 dead_time 时返回 `not_actionable` 而非编造处方——这是特性不是缺陷；缺的是给它的输入与预算。

**问题与风险（按优先级）**
- **P0-0 并发 OMP 崩溃（最严重）**：14:54:21–25 在 `fdd886dc` 到点退出的 4 秒内，排队补位的 `13a9e553`/`e01ee2d4` 与已在运行的 `f92215ee` 相继以 code=1 退出（`e01ee2d4` 报 `OMP tool commands missing` → `omp_tools_unavailable`），1 个已完成一半的 watch run、1 个刚起跑的空派单、1 个其它产线任务同时损失；后端进程本身健康。触发条件像是"某 omp run 结束清理共享工具 broker/进程资源"波及同机其它 omp 实例；需把原生工具 broker 与会话资源彻底按 run 隔离，并在 `OmpClient` 退出清理时只作用于本 run 子进程树。修复前建议把 `max_concurrent_runs` 实际限制为 1 或禁止在同一时刻结束/补位。
- **P0-1 宿主机子代理 spawn 缺陷**：深诊 run 中 `context-builder` 首次 stalled、`data-processor` 首次 `exit 126`、VLM PNG 渲染不可用（跳过 `vlm_analysis`，降级 L4 captions），主代理被迫回退"最小本体"并重试；再加上 bash `node` 句柄无效 → turn 与时间成倍放大。需定位宿主机/omp 兼容性（PATH、node 符号链接、子代理启动方式）。
- **P0-2 预算不匹配**：`max_turns=200` 对 qwen-flash 的长程分析偏紧——`c0ebe691` 正好在 200 turns 被杀；派单 60 min（`omp --max-time=3600`）= full 深诊实测被截断点（59m12s，历史 ≈115 min），full 模式在 60 min 内**不可能**走完 9 步。建议按意图设置 `max_turns`/`timeout_minutes`/模式（深诊派单默认 fast 或放宽到 120 min），并支持超时/超 turn 的断点续跑或"阶段性产物 + 明确未完成"降级输出。
- **P0-3 闭环处方的输入缺失**：派单提示与线索（watch policy / 工具契约 / incident context）没有携带显式优化目标与 `dead_time`；产线本体机制边 0 条（通用 `parameter_to_physics.json` 缺 BOPET 参数映射）→ 三闸门必然 `not_actionable`。应在 watch policy + 工具契约增加 `objective`（如"thickness_um 稳定在 49–51 µm"）与 `dead_time_seconds`；为 BOPET 参数补齐机理边；派单深诊/建议时把目标写进 prompt。
- **P1-1 本体沉淀一致性**：首轮值守 run `01_ontology/` 为空、次轮 `13cfedc7` 才正常（复用 store `online_06e8ee95…/sentinel/v2` 并落 `watch_conclusion.json`）；改进 run 写入 line 本体首个场景（unvalidated，prior_knowledge，0 机制边）。全局 121/133 unvalidated。
- **P1-2 incident 粒度过细 / 派单上限 / 终态回收**：两轮快筛生成 69 条 incident（open 67 / analyzing 2），决策 skipped 52、suppressed 34，看板噪声大；**`stopped` 态 run（`fdd886dc`、`13a9e553`）对应的决策仍 `dispatched`、incident 仍 `analyzing`（`732f`、`cc77` 卡在 14:46:41），`data_schedule_runs` 对 `f92215ee` 仍 `started` 而 `data_schedules.last_status="completed"`**——终态回收只覆盖 completed/failed。建议按事件聚合 incident、按参数族合并；`watch`/dispatch 执行器把 `stopped`、`cancelled` 也纳入终态回收/自动重放；修复 schedule_run 与 last_status 的对应关系。
- **P1-3 响应延迟**：qwen-flash 首响应 2.5–3 min，快筛 17 min、问答 17.6 min，无法满足"实时问答/实时控制"；可考虑对话用更轻模型或流式先答、快筛阈值/采样优化。
- **P2-1 历史配置噪声**：旧 `acc_line_b` 调度每 ~5 min 触发并被 `duplicate_window` 跳过；`r7_bopet_trend` 的 `pull_analyze` 调度 `42736439` failed；`/api/health` 早前快照 `scheduler failed_24h 7 / auto_paused 1`。建议清理/停用无用调度。
- **P2-2 RAG warmup 超时**：日志周期性 `RAG warmup retrieve failed: timeout`，不阻塞但应修复。
- **P2-3 派单失败不自动重放**：`c0ebe691` 失败后 incident 回到 open、决策 failed，需人工 `dispatch-now` 重放；可加自动重试（带退避与次数上限）。
- **P2-4 小不一致**：`c0ebe691` `run_config.data_path` 为空（prompt 有路径）；`dispatch_decision` 失败后 `reason` 直接覆盖为终态信息。

---

## 11. 给产线的优化建议（本轮产出）

1. **P0（立即，双线并查）**：**A. 先查模头压力链**——模头压力是本轮两个独立分析里最先抬升的变量（深诊 Step 3 的 4σ 持续越界 onset 顺序：`die_pressure_bar 02:12 → thickness_um 02:14 → td_speed 02:15 → tdo_stretch_temp 02:18`，模头压力领先膜厚 2 min）；核对模头压力设定-实际偏差，检查换网器压差/堵塞、熔体泵与过滤器状态，压力 >5.0 bar 且温度正常持续 → 安排换网。**B. 同步查 TDO 拉伸区控温回路**——TDO 拉伸区实测温度控制偏差 +4.43 °C（t=50.7）而设定值未变（Δ+0.20），是唯一"控制偏差"级信号；检查热电偶/冗余测点、加热占空比、冷却水温与阀位；若 PV 仍 >187 °C 或再次爬升，停机检查。两条线索高度共线（r=0.991），专家问答给出的方向链（TDO 温度→模头压力→膜厚）与深诊 onset 顺序（模头压力领先）**互相冲突**，需以竞争假设/小试（如短暂降低模头压力或隔离 TDO 温区）判别，不能仅凭相关下结论。
2. **P1**：结合换网器/熔体泵点检结果与 TDO 控温回路检查结果，确认首发变量后再做参数回调；若维持现状，先以软测量预警兜底（见 P2）。依据：模头压力 +0.73 bar（t=54.3），与膜厚 r≈0.993–0.996，反事实 `die=4.62` 预测膜厚回 50.08 µm；TDO 拉伸区温度 +4.4 °C 与模头压力 r=0.991（强共线，不能单独归因）。
3. **P2**：建立软测量在线预警：`die_pressure_bar > 4.8` 或 `预测 thickness > 50.8 µm` → 触发预警；回放可在 10:08–10:10 触发（早于首超约 10 min）。与 30 min 值守 cadence 配合时，建议对该类事件提高到 5 min 采样/事件触发快筛。
4. **P3**：调取恢复段 DCS 操作日志（13:41–14:34 北京），确认人工干预还是自动恢复；把确认结论写入线记忆（当前已提交 4 条提案、人工确认 1 条、pending 13 条含历史）。
5. **系统侧（使闭环建议真正可执行）**：为 `r18_bopet_trend` 契约/watch policy 增补显式目标与 `dead_time`；补齐 BOPET 本体机制边（当前通用 `parameter_to_physics.json` 无 BOPET 参数映射，advisory 机理闸门 0 边）；自动派单深诊默认 fast 或放宽 60 min 超时与 200 turns 上限；修复宿主 omp 子代理 spawn 故障与并发 OMP 崩溃（§5.3、§10 P0）；终态回收覆盖 stopped 并把 incident 从 analyzing 释放。

---

## 12. 证据与产物索引

- 运行状态/脚本/证据：`.runtime/acceptance/round18-idd-standalone-20261221/`（`state.json`、`evidence/tool-setup.json`、`watch-setup.json`、`expert-chat-final.json`、`data-truth-utc.json`、`run-55023ca6-events-analysis.json`、`skills-used-*.json`、`memory-proposal-review.json`、`logs/backend-clean.*.log`、`scripts/*.mjs`）。
- 快筛 run：`workspace/diagnostic-runs/202612211340155_iddline_55023ca6/`（第 1 轮，完成）；`workspace/diagnostic-runs/202612211429467_iddline_13cfedc7/`（第 2 轮，完成，含 01_ontology/04_diagnostics）；`workspace/diagnostic-runs/202612211448240_iddline_f92215ee/`（第 3 轮，stopped，部分产物）。
- 改进建议派单 run：`workspace/diagnostic-runs/202612211356350_iddline_c0ebe691/`（`advisory/advisory_actions.json`、`charts.json`、`objective_resolved.json`、`02_evidence/`、`01_ontology/`、`sentinel/`）。
- 深诊派单 run：`workspace/diagnostic-runs/202612211357201_iddline_fdd886dc/`（`01_ontology/`、`02_processed/data_analysis_conclusion.json`、`03_figures/`、`06_scripts/`；stopped，未到 Step 4）；`13a9e553` 无目录（stopped）。
- 线上数据副本：`data/ingest-r18_bopet_trend-u21/`；`workspace/r18_live_check_20261221.csv`（专家聊天实拉副本）。
- 记忆：`data/line_memory/06e8ee95-dee9-4111-9888-02750429038b/{findings.jsonl,consensus.json,state.json}`；产线本体：`data/ontology_store/06e8ee95-dee9-4111-9888-02750429038b/improvement/v1/`。
- 关键 ID：产线 `06e8ee95-dee9-4111-9888-02750429038b`；工具 `r18_bopet_trend`；watch schedule `dc335b2c-e1b9-4a5b-a756-657c2613008c`；快筛第 1 轮 `55023ca6`、第 2 轮 `13cfedc7`、第 3 轮 `f92215ee`（stopped）；改进建议 `c0ebe691`（failed）；深诊 `fdd886dc`（stopped）、第 2 单深诊 `13a9e553`（stopped，2 s）；旁证运行 `e01ee2d4`（`ln-fab80d6d_diag`，failed `omp_tools_unavailable`）；决策 `DSP-20261221-8114`（→`INC-20261221-7e76`，failed）、`DSP-20261221-e4d4`（→`INC-20261221-732f`，dispatched/incident analyzing）、`DSP-20261221-e2e8`（→`INC-20261221-cc77`，dispatched/incident analyzing）、`DSP-20261221-1b67`（→`INC-20261221-d76e`，skipped）；提案 `MP-a40045dd-31b7-4415-a711-2311025ce30d`（approved）、`MP-c340246a-26b3-44d0-97c4-5e8999e5d41a` / `MP-cd33d226-2dec-490f-ae8a-52c49ad4b620` / `MP-e3686009-df98-4650-bd3d-a120889c834f`（pending）；专家用户 `process_expert_l18`（900318）；chat `chat_1797860298732_2rz4kp`。
- 收尾状态：后端 pid 143080 健康（`/api/health` ok，activeRuns 0，scheduler enabled 5 / failed_24h 7 / watch armed 3 / auto_paused 1，lineApi tools 7，calls_24h 46(failed 3)）；watch schedule 仍 enabled（next_run_at 2026-12-21T15:08:09.940Z）；模拟产线 API 仍在 55390 运行。
- 报告生成时间：2026-12-21T14:56Z；其余证据文件：`evidence/data-truth-utc.json`（本轮独立复算）、`evidence/run-55023ca6-events-analysis.json`、`evidence/memory-proposal-review.json`、`scripts/{truth_utc,fdd_wrap,run_summary,final_state,db_check2,db_check3}.mjs`。