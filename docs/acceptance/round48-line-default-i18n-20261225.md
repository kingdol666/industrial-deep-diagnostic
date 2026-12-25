# Round 48 验收报告：产线绑定 API 默认注入 + 前端双语/渲染修复（2026-12-25）

- 执行日期：2026-12-25（北京时间；后端时钟 2026-12-24 17:38–18:00 UTC）
- 目标：验证并完善「在线 API 按产线绑定、诊断默认自动使用、任务内逐项开关、不同产线自定义」；补齐前端固定渲染文字 zh/en 双语；启动项目做一轮实机验收（工具注入、界面渲染、执行情况）
- 结论：**全部功能实机通过**：后端自动注入 17/17、UI + 双语 22/22、子集开关实机运行完成、真实 OMP 默认注入任务完成（42.1/D，15/15 工件校验）；同时修复 2 类界面渲染缺陷（暗色主题变量失配、全局 checkbox 被拉满宽度）
- 实机证据目录：`.runtime/acceptance/round48-line-default-i18n-20261225/`

---

## 1. 结论：产线绑定 API 与默认注入

**当前系统已支持按产线绑定在线 API 工具（每线可自定义多个工具，不再一刀切）**：注册层 `line_api_tools` 以 `tool_id` 为主键、`line_id` 归属，可在「API 工具」页按产线新建/编辑/启用/停用/删除并试调用/正式拉取；线 A / 线 C / 线 B 各自拥有独立工具集（实测线 A=`lekai_fw3_mdo`，线 C=`lekai_fw3_md_temp` + `lekai_fw3_md_drive`，线 B=`lekai_fw3_mdo_b`）。

本轮新增**默认注入 + 单任务开关**：

1. **产线默认集合（`auto_default`）**：每条产线上「已启用 + 无必填手填参数 + 窗口类契约工具」被服务端标记 `auto_default: true`（`/api/external/v1/data/sources` 与 `/api/lines/:lineId/api-tools` 均返回）。文件类/表类工具与带必填参数的工具不会自动注入，仍可显式指定。线级停用某工具后其 `auto_default` 立即变 `false`，默认集合随之收窄。
2. **后端隐式注入**：`POST /api/diagnosis/start`、`/api/diagnosis/tasks`、`POST /api/external/v1/analyze` 只传 `lineId`、未传数据（`dataPath/folderPath/dataPaths`）且未传源（`sourceId/sourceIds/sources`）时，服务端自动预拉取该产线全部 `auto_default` 工具：
   - 1 个工具 → 单源 bundle 文件夹；
   - 多个工具 → 组合文件夹 `c_<hex>/`（2 个 tool 前缀 CSV + `sources.json` + 合并 `report_context.json`）；`stability-report` 未给 `preprocessingMode` 时自动 `integrate_merge`；外部未给 intent 时默认 `online-diagnosis`；
   - 响应带 `source_default: true` + `source_default_ids`（202 / wait 完成 / 超时一致）。
3. **单任务开关 / 覆盖**：显式传 `sourceIds`/`sources` 的**子集**即只取所选工具（关闭其余工具）；显式传本地数据则优先本地数据，不触发自动注入。
4. **工作台默认行为**：选中产线后若存在 `auto_default` 工具且没有本地目标数据，自动勾选「在线取数」并**预选全部产线默认工具**（不需要每次手工绑定）；每个工具可单独取消/恢复；有「恢复产线默认」按钮；全部取消时提示并禁用启动；切换产线自动切换为该产线默认集；已选本地文件时默认不启用在线（显示提示，可按需勾选在线覆盖）。
5. **API 工具页**：展示「诊断默认 / Task default」徽标与说明（启用的绑定工具自动注入诊断对话，可在此停用或在任务里逐项关闭）。

---

## 2. 实机验收：工具自定义注入绑定

### 2.1 后端自动注入（17/17 PASS，`evidence/backend-defaults.json`）

- `auto_default` 标记：线 A 的 `lekai_fw3_mdo`、线 C 的 `lekai_fw3_md_temp` / `lekai_fw3_md_drive` 均为 `true`，`line_id` 正确；工具列表同步返回 `auto_default`。
- **仅 `lineId`（线 C）创建 run**（无 `sourceIds`/数据）：响应 `source_default=true`、`source_default_ids=[lekai_fw3_md_temp, lekai_fw3_md_drive]`、`source_pulls` 2 条；组合文件夹 `data/ingest-lekai_fw3_md_temp-u1/c_6c40886ab29740c3b858`（2 CSV + `sources.json`）；2 条 prepull 审计带 `run_id` 且各 121 行；mock 执行 completed。
- **线级停用/恢复**：PATCH 停用 `lekai_fw3_md_drive` → 工具列表 `enabled=false, auto_default=false`；仅 `lineId` 创建 → 只预拉 `lekai_fw3_md_temp`（单源 `source_pull`，无 `source_pulls`），run 完成；重新启用 → `auto_default=true` 恢复。
- **单任务关闭一个工具**：显式 `sourceIds=[lekai_fw3_md_drive]` → `source_default` 缺省、仅拉 drive（单源），证明任务级覆盖生效。
- **不同产线默认集独立**：线 A 仅 `lineId` → 只拉 `lekai_fw3_mdo`（`source_default_ids=['lekai_fw3_mdo']`）。
- **外部 API**：`POST /api/external/v1/analyze`（apiToken，`lineId=线 C`，无 sources，`wait:true`）→ 200 completed，`source_default=true`、`source_default_ids` 两工具、默认 intent `online-diagnosis`、run 落组合目录 `c_002bd03fdfad43039e1b`、2 条 prepull 审计带 `run_id`。

### 2.2 工作台 UI + 双语（22/22 PASS，`evidence/ui-i18n-defaults.json`）

- 中文界面选线 C：在线取数开关**自动勾选**，两工具**自动全选**；显示「已自动载入本产线绑定的 2 个在线 API 工具；默认全部启用，可按需取消勾选关闭某个工具」；两枚「产线绑定」徽标 + 多源融合提示；未手动操作时「恢复产线默认」按钮隐藏。
- 取消勾选 drive：仅 temp 选中，出现「恢复产线默认」；点击恢复 → 两工具重新勾选、按钮隐藏；全部取消 → 显示「请至少选择一个在线 API 工具，或关闭在线取数改用本地数据」且启动按钮禁用；恢复默认可重新启用。
- 切换线 A：自动只勾选线 A 自己的 `lekai_fw3_mdo`（1 枚产线绑定徽标）；切回线 C 恢复两工具。
- API 工具页（线 C）：显示新说明文案与两枚「诊断默认」徽标；暗色主题下选中产线卡片对比度检查通过。
- 切换到 English：工作台开关/提示/徽标/多源提示/恢复按钮、API 工具页说明与 `TASK DEFAULT` 徽标全部英文；12 个页签全部可渲染、无 fatal；English 控制类文字扫描仅剩用户/后端数据（产线名、工具名、run 标题、记忆结论等）与语言切换按钮「中」，无固定 UI 中文残留；再切回中文成功。

### 2.3 单任务子集 UI 执行（run `6711c033`，`evidence/ui-subset-mock.json`）

- 工作台选线 C（默认两工具全选）→ 取消勾选 drive → Mock Engine 下创建并执行：
  - 启动请求只预拉 `lekai_fw3_md_temp`（121 行），`source_pulls` 为空（未拉 drive）；
  - `execute` 200，run **completed**；
  - 证明「按需关闭某个在线工具调用」从 UI 到执行链路真实生效。

### 2.4 真实 OMP 默认注入任务（run `f575b386`，15/15 PASS）

- UI 选线 C、**不改动任何在线源选项**，直接 12h + Auto 模式创建并执行：
  - 启动响应 `analysisIntent=auto`、`harness=omp`、`line_id=线 C`、`source_pulls` = 两工具（各 1441 行：19 列 / 27 列）；
  - 耗时 **10 分 35 秒**（17:44:14→17:54:49）完成；
  - 路由：`stability-report` / `industrial-line-stability-report`，high，`integrate_merge`；画像 `file_count=2`，`source_ids=[lekai_fw3_md_drive, lekai_fw3_md_temp]`；
  - 融合后 45 列（time + 18 MD + 26 传动/压力），**44 参数入评，42.1 / D 级（不稳定）**，20 条 high 发现；
  - 稳定性 HTML 自检 13/13；`report.md` 6,029 bytes（含自动路由与数值）；
  - 输入组合目录 `data/ingest-lekai_fw3_md_temp-u1/c_6fad74b8bbee42c5b797`；2 条 prepull 审计带 `run_id=f575b386`；
  - 结果库行 `result_id=f575b386`（intent `auto`、42.1、`D · 不稳定`）；产线记忆线 C 新增 53 条（总 159，无 scene 碎目录）；History/Results 页面均可见该 run（截图 `r48-13/14`）。

---

## 3. 前端双语（i18n）与渲染修复

### 3.1 i18n 覆盖（`evidence/i18n-audit.json`，pass=true）

- 全量 key 对齐：zh **1698** / en **1698**，键树完全一致；`en.js` 中中文仅 3 个语言切换/中文报告语言选项（允许项），零泄漏。
- 模板静态文字审计：**模板硬编码中文 = 0**；剩余 8 处为语言中性技术字面量/占位示例（ID / HTTP 方法 / `env:LINE_API_TOKEN` / `https://…` / 接口路径 / 代码片段）；15 处脚本中文为逻辑匹配（阶段图标/消息分类/上一轮回答识别），不参与渲染。
- 本轮补齐的固定文案：
  - `App.vue` fatal 遮盖：`app.fatalKicker / fatalMessage / fatalReload`（主文案走 i18n；`main.js` 根级兜底按 `document.lang / navigator.language` 选中文或英文静态文案）；`aria-label="Primary"` → `sidebar.primaryNav`。
  - `OntologyGraph.vue` 悬浮提示：边兜底「关系/Relation」、inferred 提示、role/unit/degree、点击编辑提示全部走 `ontology.graph.*`。
  - `WatchPanel.vue` 预览示例摘要 `lines.watch.sampleDigest`；`IncidentBoard.vue` `run:` → `lines.watch.incidents.run`；`WatchSessionThread.vue` `digest_snapshot` → `lines.watch.session.digestSnapshot`。
  - `LineApiToolsPage.vue`、`WatchPage.vue` 加载失败兜底改用 `t('lines.lineapi.errors.load')` / `t('lines.watch.errors.load')`；`HistoryList.vue` `'Enhancement failed'` → `history.enhanceFailed`。
  - 新增工作台/API 工具页默认注入文案（`workbench.onlineSource.*`、`lines.lineapi.lineDefault*`）均 zh/en 成对。
- 回归守卫：`line-api-frontend-contract.test.mjs` 新增全量 locale key 对齐 + en 无中文泄漏 + 固定文案走 key 的断言，测试通过。

### 3.2 实机验收中发现并修复的渲染问题

1. **暗色主题下 API 工具页 / 值守页白底浅字**：`lineapi/*` 与 `watch/*` 组件使用了未定义的 CSS 变量 `--surface-2`、`--muted`、`--mono`，回退为浅色 `#fff/#f8fafc` 与浅灰字，暗色主题下选中产线卡片几乎不可读。已全部替换为主题 token（`--surface2`、`--text3`、`--font-mono`、`--accent`、`--green/--red/--accent-*` 等），选中项改为 accentsoft 暗底。实测计算样式：选中卡片背景暗色（sRGB≈60,51,31）、文字 `rgb(237,232,216)`，对比度检查通过（截图 `r48-03`、`r48-en-tab-watch`）。
2. **全局 checkbox 被拉成整行宽**：全局 `input { width: 100%; padding: 9px 12px }` 把 checkbox 拉至 813–1064px 宽，导致工作台/值守等复选项与文字错位。已改为 `input:not([type=checkbox]):not([type=radio])` 样式只作用于输入框，并给 checkbox/radio 恢复原生尺寸与 `accent-color`；实测复选框宽度 ≤32px（22/22 UI 检查含该断言），截图 `r48-01/07` 布局正常。
3. 前端 `vite build` 重新构建成功（dist 生成）。

---

## 4. 自动化测试与门禁

| 门禁 | 结果 |
|---|---|
| 后端全套（串行 `--test-concurrency=1`，排除两个端口被外部占用的套件） | **739/739 pass** |
| `tenancy-auth.test.mjs`（临时端口 3971；3991 被外部 Nuxt 进程占用） | **24/24 pass** |
| `data-folder-ownership.test.mjs`（临时端口 3972；3995 被外部 Nuxt 进程占用） | **6/6 pass** |
| 合计 | **769/769 pass** |
| 后端定向（prepull + frontend-contract + tool-service） | **27/27 pass**（含新增产线默认注入 test 与全量 i18n 守卫） |
| `industrial-auto-router` tests | **61/61 pass** |
| 前端 `npm run build` | 成功 |
| skill 镜像 `sync-harness-skills --check` | 一致 |
| `scripts/audit/skill-design.mjs` | failures=0 |
| `scripts/check-doc-numbers.mjs` | OK（28 skills · 17 agents · 14 engines） |
| i18n 审计（`scripts/i18n_audit.mjs`） | pass=true（1698/1698、模板 CJK 0、en 泄漏 0） |

> 说明：并行跑全套时 `engine-timeout`（dsh 1.2s 握手）/`run-dir-adoption`（共享 workspace 目录竞态）在负载下偶发失败；两文件单独重跑及串行全套均通过，与本次改动无关。独立验收时 `data-folder-ownership` 的 3995 端口与 `tenancy-auth` 的 3991 端口被外部 `node .output/server/index.mjs` 进程占用，未强杀外部进程，改用临时端口隔离验证。

---

## 5. 实机环境

- 后端 `http://127.0.0.1:3211`（pid 172892，轮次内重启加载新代码；`IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`、`FRONTEND_PORT=5181`、无 `CORS_ORIGINS`）
- 前端 `http://127.0.0.1:5181`（pid 208596，重启后加载最新构建/源码；Playwright headed Chrome 实测）
- 模拟乐凯真实产线 API `http://127.0.0.1:55395`（25,921 行 × 45 列真实 SCADA；trend/temp/drive）
- 数据库：Round 44 延续实机库（线 A/C 归 admin A，线 B 归 user B）

---

## 6. 证据索引（`.runtime/acceptance/round48-line-default-i18n-20261225/`）

| 文件 | 内容 |
|---|---|
| `evidence/backend-defaults.json` | 后端默认注入/线级开关/任务子集/外部 API 验收（17/17） |
| `evidence/ui-i18n-defaults.json` | UI 默认勾选、逐项开关、恢复默认、双语/对比度/复选框尺寸/12 页签走查（22/22） |
| `evidence/ui-subset-mock.json` | UI 单任务关闭 drive 的 Mock 执行证据（run `6711c033`） |
| `evidence/ui-real-default.json` | UI 创建真实 OMP 默认任务（run `f575b386`）启动/执行记录 |
| `evidence/live-verify-real.json` | 真实 OMP run 工件/评分/结果库/记忆/审计校验（15/15） |
| `evidence/ui-verify-real.json` | History/Results 页面显示复核 |
| `evidence/i18n-audit.json` | 全量 i18n 审计结果 |
| `screens/r48-01..14-*.png` | 中英文工作台默认/单项关闭、API 工具页、子集任务、真实 run 截图 |
| `scripts/r48_*.{mjs,py}`、`scripts/i18n_audit.mjs` | 可复跑验收脚本 |
| `logs/backend-full-serial.log`、`logs/tenancy-auth-3971.log`、`logs/data-folder-3972.log`、`logs/guards.log`、`logs/frontend-build.log` | 测试与构建日志 |

实机 run 产物：`workspace/diagnostic-runs/202612241744478_iddline_f575b386/`。

---

## 7. 边界

1. 自动注入仅覆盖「窗口类契约 API 工具且无必填参数」；文件类/表类/需必填参数工具以及旧 YAML 源仍需显式选择（也可显式传入参数）。
2. 定时任务（`data_schedules`）与值守仍按原有契约显式绑定单一 `sourceId`；产线默认注入只作用于诊断任务创建与外部 `/v1/analyze`。
3. 本地数据目标与产线默认 API 同时存在时，本地数据优先、在线默认关闭（UI 给出提示，可勾选在线覆盖），避免静默替换用户明确选择的数据。
4. 动态/用户数据（产线名、工具名称、问题、报告摘要、后端结论等）保持录入或生成时的语言；本次双语改造针对前端固定渲染文案。
5. 改动仍在工作区，未执行 git commit/push。
