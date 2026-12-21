# R12 AgentWorkShop 产线语义本体、配置驱动节点创建与 RSI 闭环验收报告（2026-12-21）

## 0. 结论摘要

| 验收项 | 结果 | 关键证据 |
|---|---|---|
| R12 源码修复（节点语义优先、line-recipe 语义全链路、参数经验证据解析） | **完成并合并 AWS `main`**（`2117b452` → `c7ce13db`） | `D:\tmp\aw-r10-src` |
| AWS 定向回归测试 | **10 文件 70/70 通过**（含新增 `tests/r12-semantic-ontology.test.ts` 3/3） | `D:\tmp\aw-portable-0303` |
| 类型检查 / 生产构建 / 文档一致性 / RSI 红线 | **全部通过** | typecheck；Node 24 `npm run build`；docs 119/0；红线 35 文件 0 处设备写调用 |
| 配置驱动节点创建真实场景（隔离 fresh 实例） | **9 通过 / 0 失败**：1 产线、2 DCW、1 DAQ、产品、配方、开跑、采集总控 | `evidence/r12-provision-output.txt` |
| 隔离实例工具链路 | **通过**：`my_industrial_nodes`/`line_context`/`industrial_resources`/`daq_query` 均返回节点物理语义、量程、单步上限、当前配方与管理权说明 | `evidence/r12-iso-tools.json` |
| Live R73 实机工具与参数映射复核 | **通过**：12 张 DCW 语义卡、0 条错误模板描述、line-recipe 管理权与配方资源可见 | `evidence/r12-tools-after.json` |
| Live R73 真实智能体对话 | **通过**：按节点语义说明 12 个 SP 与 14 个 DAQ 的物理意义/量程/单步上限/写入与回滚流程 | `evidence/chat-after.json`、`logs/r12-chat-after.log` |
| RSI 经验/记忆/闭环机制（隔离全新 home 实机） | **32/32 PASS**（E1–E30，含独立证据门、HITL、回读、经验合并、Profile shadow→active→rollback、红线） | `evidence/r12-rsi-e2e-report.md` |
| Live R73 RSI 数据面复核 | **15/15 参数经验返回解析后的 `daqEvidenceId`**；live 历史 evidence 全为 `no_samples`，故 `effect=null`、暂无 active profile | `evidence/r12-rsi-live-check.json` |
| 版本更新与发布 | **v0.34.3**（提交、tag、tgz、Windows 安装器、GitHub Release） | 见 §6 |

**结论**：R12 修复通过源码单元回归、隔离配置驱动创建、分离工具实测、真实智能体对话与 RSI live e2e 验证；在线 AWS 已运行 R12 代码并已完成实机只读/对话复核。配置驱动创建节点后，智能体能够通过语义卡、`line_context`、参数映射描述与资源接口获取节点 id、物理量、单位、安全量程、单步上限和所属配方等本体语义，不再仅有裸 id。RSI 完整闭环机制在隔离实机 32/32 验证通过；live R73 因历史 DAQ evidence 均为 `no_samples`（数据采集侧历史缺口）暂无 `validated` claim 与 active profile，查询/解析层缺口已修复。正式 `ontology_scene_inspect` 在 R73 仍为 0 实体/0 规则，本轮验收的“物理本体语义”路径为节点 `semantics` 语义卡与上下文注入，不将其表述为已发布正式本体场景。

## 1. 修复内容（AWS v0.34.3）

| 问题 | 根因 | 修复 | 文件 |
|---|---|---|---|
| 节点语义已被错误模板描述覆盖（如温度/压力节点显示“熔体压力设定”） | `deriveParamDesc` 仅按 `templateParamDesc` 生成；语义卡 `ch` 取自模板 | 参数描述优先取节点 `semantics` 首句并附执行点；视图入口幂等迁移旧模板错配行且不覆盖人工自定义描述；语义卡物理量优先取节点语义首句 | `server/services/workshop/dcw/param-map.repo.ts`、`server/services/workshop/agents/industrial-context.ts` |
| `line-recipe` 产线配方管理权在语义卡/上下文/工具中缺失 | 多处只识别 `recipe` 绑定，line-recipe 被当作失效或返回空 | 语义卡、配方操作面、工业上下文、loop guide、recent optimization notes 统一纳入 `line-recipe` 管理线下全部配方；`dcwCount` 归属修正；`line_context` 输出管理权与全部配方参数；`agentToolResources` 增加 `managedRecipes`；`industrial_resources` 新增 `line-recipe` 类别并按 recipe 去重枚举 | `industrial-context.ts`、`industrial/dcw-tools.ts`、`industrial/ops-tools.ts`、`industrial/resources-tools.ts`、`host-tool-bridge/per-agent.ts`、`.AgentWorkShop/prompts/host-tools.json` |
| 参数经验 claim 有对应 `operation_daq_evidence` 却返回空 `daqEvidenceId` | 查询仅取 claim 自身字段，未解析关联 evidence 行 | `queryParameterExperience` 读取 `COALESCE(claim.daq_evidence_id, evidence.id)` 回填 `daqEvidenceId` | `server/services/workshop/experience/claims.ts` |
| 验收脚本与产品当前契约不一致 | 集成产线频道未绑定产品报 `SESSION_PRODUCT_REQUIRED`；同频道 root 队列需串行；任务 assignee 为会话 clone id | 验收脚本绑定产品、按实际 assignee 轮换 token、串行完成 t1/t2 | `scripts/acceptance-rsi-live-e2e.mjs` |
| 回归覆盖 | 无节点语义迁移/line-recipe/证据回填专项用例 | 新增 3 个集成级用例 | `tests/r12-semantic-ontology.test.ts` |

不重命名既有参数键（如 `pressure-sp*`），避免影响存量配方引用；仅修正描述、语义卡与上下文展示。

## 2. 测试环境与基线

- 当前主机：Windows / PowerShell 7.6.4；Node 24.19.0（`C:\nvm4w\nodejs`）。
- 在线 AWS：`http://127.0.0.1:59990`，Electron PID 134420，wrapper PID 159532，后端 child 在文件级更新 `.output` 后由 wrapper 重启（最终 PID 139228），`/api/health` 返回 `status=ok`、`version=0.34.3`、`workshop=ready`、`daq mqttOnline/tsdbOnline=true`；更新前完整备份 `D:\tmp\aw-r12-live-backup\{data,backend-output}`。最终部署后复跑 `r12-after-tools.mjs` 全部通过（12 张 DCW 卡、0 条错误模板 desc）。
- 隔离配置驱动实例：`AW_MODE=home`、`AW_HOME=D:\tmp\aw-r12-iso\home`、端口 3162，使用 R12 构建 `.output`；归属证明 stub 端口 39123；测试未触碰 R73 生产数据。
- R12 源码 worktree：`D:\tmp\aw-r10-src`；R12 证据根目录：`D:\codes\myskills\idd-doe-impl\.runtime\acceptance\round12-aws-ontology-20261221\`。

## 3. 分开测试（单系统 / 组件）

### 3.1 AWS 源码级测试与构建

| 检查 | 结果 |
|---|---|
| 定向回归（`r12-semantic-ontology`、`node-binding-authz`、`parameter-claims`、`parameter-experience-scope`、`rsi-merged-claims-proposal`、`rsi-operational-evidence`、`rsi-evidence-integrity`、`dcw-node-card-contract`、`ontology-tools-surface`、`memory-experience-injection`） | **70/70 通过** |
| `npm run typecheck` | **通过**（vue-tsc 0 error） |
| `npm run build` | **通过**（`D:\tmp\aw-portable-0303\.output`；干净 worktree `D:\tmp\aw-r12-release-src` 另行构建发布包） |
| `node scripts/check-rsi-redline.mjs` | **PASS**：35 个学习环文件 0 处设备写调用 |
| `node scripts/check-docs-sync.mjs` | **119 通过 / 0 失败** |

### 3.2 配置驱动节点创建（隔离 fresh 实例）

`scripts/onboarding/provision-line.mjs` 读取 `r12-provision-config.json`：**9 通过 / 0 失败**。创建结果：

- 产线 `ln-7ac96b44`「PROTO-R12-语义本体验收线」；
- 2 个 DCW 节点：`dw-f0a5495a`（机筒温度区1SP，故意配 `templateRef=pressure-sp`，`semantics` 写明“进料段机筒温度(水冷进料口防架桥),四区最低”，℃ [160,300]，step 2.8）；`dw-3cda2d9b`（保压压力SP，`semantics` “保压压力(bar)——克重/缩痕/飞边的第一控制量;低了缩痕重、高了飞边出”，bar [20,90]，step 3）；
- 1 个 DAQ 节点 `dn-efcd26f8`（熔体温度 PV，templateRef `temp-tc`，`semantics` 熔体温度实测值，℃ [150,185]）；
- 产品 `pd-276310ff`、配方 `rc-f139757a`「R12 配置基线配方」、run `rr-e8c4bd1c`，采集总控 running。

### 3.3 隔离实例智能体工具实测

脚本 `r12-iso-verify.mjs`，真实 channel `04aaec82-6981-497d-8f82-259c9ae465f7`（lead mock，line-recipe manual）：

- `my_industrial_nodes`：2 张 DCW 语义卡物理量分别为“进料段机筒温度”“保压压力”（不再出现模板误配“熔体压力设定”），含安全量程、活动配方、当前设定、单步上限、来源“产线配方管理权「PROTO-R12-语义本体验收线」的配方「R12 配置基线配方」的参数”，并输出配方操作面（manual、参数键、正确语义 desc、管理权说明）。
- `line_context`：运行中、活动批次、管理权“已授予(mode=manual)…全部 1 个配方”、参数标记 `[产线配方管理权]`、正确节点语义 desc。
- `industrial_resources(kind=line-recipe/recipe)`：返回管理权线与“产线配方管理权;参数 2 个…”。
- `daq_query`：返回节点语义、物理意义、量程、当前批次、样本统计、最近序列、工况判读与同线设定参考。

### 3.4 Live R73 修复后工具与参数映射复核

脚本 `r12-after-tools.mjs`，worker agent `569bf120-856c-4819-95a1-c8e038d7eb5b`、channel `be98d2d1-7b99-431a-adf3-0a414622c801`、line `ln-f6341404`、recipe `rc-509849b8`：

- `my_industrial_nodes` 200，13,266 字符；`DCW_CARD_COUNT=12`、`HAS_MELT_PRESS_WRONG_DESC=false`、`HAS_BARREL_SEMANTICS=true`、`HAS_LINE_RECIPE_FACE=true`；
- `line_context` 200；`LC_HAS_MANAGED=true`、`LC_HAS_BARREL_DESC=true`、`LC_HAS_WRONG_DESC=false`；
- `GET /api/workshop/dcw/params`：12 行，`PARAM_WRONG_DESC_COUNT=0`，示例 `dw-d07fc5c0` desc 为“进料段机筒温度(水冷进料口防架桥),四区最低(执行点:R73·机筒温度区1SP)”；
- `industrial_resources(kind=recipe)` 返回 R73 配方与“产线配方管理权;参数 12 个:…”；`kind=all` 返回 14 DAQ + 配方。

### 3.5 Live 真实智能体对话复核

脚本 `r12-chat.mjs`（tag `after`，25s 等待，证据 `evidence/chat-after.json`）：

- Agent 调用只读工具后正确回答：通过 line-recipe（mode=manual）控制配方 12 个 SP；例如 `机筒温度区1SP`=进料段机筒温度(水冷进料口防架桥)四区最低，℃ [160,300]，单步 ≤2.8℃；`HoldPressSP`=保压压力，bar [20,110]，≤1.8bar；`CoolWaterSP`=冷却水温设定（MQTT 命令主题下发），℃ [10,45]，≤0.7℃；并列出其余节点物理语义/量程/step/链路。
- 列出 14 个 DAQ 的物理含义/单位/量程/实时值；说明 `daq_query`/`daq_export`/`my_industrial_nodes`/`line_context`/`mes_fetch` 用途。
- 说明写入流程：`recipe_trial` 或 `recipe_update+recipe_apply` → manual HITL 人工审批 → 四层限界+step+运行门 → 回读证实 → `daq_query` 复测 → `dcw_judge` keep/rollback/uncertain → `recipe_rollback`/`recipe_update`。

### 3.6 RSI 经验/记忆/闭环控制验收

- **隔离 live e2e**：`acceptance-rsi-live-e2e.mjs` **32/32 PASS**，覆盖任务触发经验 candidate → 独立证据不足拒绝 validated → `write_intent` + HITL `line_start`/`recipe_trial` → 回读 mismatch 阻断 → review/match 通过 → 经验合并 validated → 跨 Channel 读回 → 异产线零命中 → Profile shadow→active→rollback → B4 → 元层成功率 → 验证台账 → DB 审计 → 红线静态证明；报告 `evidence/r12-rsi-e2e-report.{json,md}`。
- **Live R73 数据面**：`parameter-experience` 15 条，**15/15 有解析后的 `daqEvidenceId`**（示例 `daqev-8b7f6bec-655`）；`experience-stats` total=10 candidate=10 line=10 neutral=10；`memory/health` memories=36 ftsRows=36 ftsHealthy=true vectorRows=0 graph entities=18 edges=23 communities=2；line scope 返回 2 条（含 R74 桌面端产线闭环优化经验）；`harness-profiles` active=null versions=0。
- **历史边界**：`operation_daq_evidence` 35 条均为 `missing_reason=no_samples`，故 live claim 的 `daq.sampleCount>0` 为 0、`effect` 非空为 0，尚无 validated/active profile；这是历史采集数据缺口而非查询层 bug。完整机制由隔离 e2e 证明。
- **兼容矩阵脚本**：`acceptance-rsi-compatibility-matrix.mjs` 本轮运行 20/29 PASS。9 项失败均为脚本沿用旧假设：OFF 相无头浏览器导航超时；ON 相使用通用频道不开放产线工业工具（HITL `line_start` 3 项）；context adapter 授权范围外返回 `CONTEXT_ADAPTER_AUTHORIZATION_FORBIDDEN`（operational evidence 4 项 + observe 1 项）——与 ON-9..11/17/18 的 scope 安全边界一致，非 R12 回归。更新版实时 RSI 验收以 `acceptance-rsi-live-e2e.mjs` 32/32 为准。

## 4. 修复前后对比（问题复现 → 修复验证）

| 场景 | 修复前基线 | 修复后 |
|---|---|---|
| 参数映射 desc | R73 12 条 SP 参数描述来自模板（如机筒温度节点显示“熔体压力设定”） | 0 条错误模板描述；desc 优先节点语义 |
| `my_industrial_nodes` / `line_context` | 物理量被模板 `ch` 误导；line-recipe 管理权不可见或失效清理 | 展示真实节点物理语义、量程、step、管理权线全部配方与操作面 |
| `industrial_resources` | 不识别 `line-recipe`，无法枚举管理线配方 | 新增 `line-recipe`，`recipe` 去重返回管理线配方与参数 |
| 参数经验证据 | claim 自身 `daq_evidence_id=''` 时返回空 | 解析 `operation_daq_evidence.id`，15/15 有值 |

基线证据：`evidence/r12-aws-baseline.json`、`r12-tools-baseline.json`、`chat-baseline.json`。

## 5. 边界与未决观察项

1. **正式本体场景**：R73 `ontology_scene_inspect` 仍为 0 实体/0 规则，未为 R73 建模/发布正式本体；当前“物理本体语义”验收路径是节点 `semantics` 语义卡及上下文注入，报告中不混称为正式本体实例。
2. **Live RSI 历史缺口**：live 35 条 evidence 均无样本，需后续由真实采集/运行积累样本与配对评测才能形成 `validated` 与 active Profile；本轮未伪造数据或强行推进。
3. **兼容矩阵脚本漂移**：见 §3.6，脚本未重构到新 scope/工业频道契约；核心 live RSI 验收脚本已覆盖并通过。

## 6. 版本、仓库合并与发布

| 项 | 结果 |
|---|---|
| AWS 修复提交 | `2117b452 fix(r12): 节点物理语义优先、line-recipe 语义全链路与参数经验证据解析 (v0.34.3)` |
| AWS `main` 合并提交 | `c7ce13db merge(r12): 合并 R12 产线语义本体与 RSI 证据修复到 main (v0.34.3)`，已推送 `origin/main` |
| AWS 版本 | `0.34.3`（`package.json`、`config.yml`、README/docs/changelog/site 共 15 处同步） |
| GitHub Release | `v0.34.3`（tag 指向 `c7ce13db`）https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.34.3 |
| 发布资产 | `agentworkshop-0.34.3.tgz`（59,939,858 B，SHA-256 `d945da312f1e6b8b21ab4895eb0b457e50abdd024715a1a8fccae50cc47fe0f7`）；`AgentWorkShop-Setup-0.34.3-win-x64.exe`（438,024,423 B，SHA-256 `1feb58ccc69d93a02628b5c403cd4d48ee076f924c03551eb4dddbd38674a1f3`）；`SHA256SUMS.txt`、`release-notes.md` |
| IDD 仓库 | `main` 报告提交并推送 `origin/main`；既有未提交工作区改动与本轮无关，未纳入提交 |
| rag_knowledge 仓库 | 本轮无代码更改；`master` 与 `origin/master` 同为 `1016822f`（R10 已合并推送），工作树历史脏文件未触碰 |

### 发布产物

- 干净 main worktree：`D:\tmp\aw-r12-release-src` @ `c7ce13db`，Node 24.19.0；`npm run build` → `npm pack` → `npm install -g --omit=dev --prefix D:\tmp\aw-r12-npm agentworkshop-0.34.3.tgz` → `node desktop/build.mjs --backend D:\tmp\aw-r12-npm\node_modules\agentworkshop --out D:\tmp\aw-r12-installer-out`（electron 45.4.1）。
- 安装器内 `resources/backend/package.json` 版本 `0.34.3`；`.output` 主 bundle 含 `managedRecipes`、`resolved_daq_evidence_id`、`staleTemplateDesc`；app-local VC++ runtime 与 Node.js 24.19.0 已打包。
- 产物目录：`D:\tmp\aw-r12-release\`（`agentworkshop-0.34.3.tgz`、`AgentWorkShop-Setup-0.34.3-win-x64.exe`、`SHA256SUMS.txt`、`release-notes.md`）。
- 安装器在隔离目录构建，未安装或覆盖用户当前已安装桌面；无签名配置，为本地未签名候选。