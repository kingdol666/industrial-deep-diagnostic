# 原生工具模块（Native Tool Modules）

状态：2026-12-08 起 claude / omp 两个 harness 默认获得本体工具；产线记忆工具在授权策略满足时出现。
契约：`idd-tool-module/1.0`（`app/backend/src/tools/define.mjs`）。

## 为什么需要这一层

在此之前：

- **本体**只是一段启动提示词（`## Ontology Directive`），告诉 Agent 去跑脚本；本体内容从不进入上下文，resume 时连指令都不再注入。
- **记忆**没有预注入（`buildLineMemoryDirective()` 已退役），只有 `knowledgePolicy.mode=on_demand` + `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1` 时才注册 `memory_search` / `memory_get`。
- **消息块**由 claude SDK 与 OMP RPC 各自解释，三个消费循环各自猜名字与载荷。

现在：工具按 run 构建一次注册表，同时挂到两种传输上，消息块在引擎边界统一为 `idd-blocks/1.0`，系统提示词每次 spawn（含 resume）都带工具目录。

## 架构

```
app/backend/src/tools/
  define.mjs          defineToolModule() —— 唯一契约/校验
  registry.mjs        createToolRegistry() —— 扁平命名空间 + 目录 + server 描述
  server.mjs          createToolMcpServer() —— 唯一的 MCP server 构造器
  load.mjs            外部模块发现（config.tools.modules_dir）
  modules/ontology.mjs   内置：只读本体检索
  modules/knowledge.mjs  内置：受审计的产线记忆
  modules/_template.mjs  开发者模板（`_` 前缀不自动加载）
app/backend/src/services/tool-runtime.service.mjs  bindToolRuntime()
app/backend/src/engine/memory-http.mjs             openToolHttp()（loopback MCP broker）
```

| Harness | 传输 | Agent 看到的样子 |
|---|---|---|
| claude | 进程内 SDK MCP（每模块一个 server） | 原生 `tool_use`：`mcp__idd_ontology__ontology_lookup` |
| omp 19.4 | loopback Streamable-HTTP MCP（每模块一个 broker，`mcp.json` + `--only-mcp`） | 系统提示词 "MCP Tool Commands"，模型用 `bash` 调 `mcp__idd_ontology_ontology_lookup -j '{...}'` |
| codex / opencode | 保持原有 memory-only 传输 | 不变 |

### OMP 能力实证（19.4.0）

- `dumpTools` 恒为 11 个内置工具；MCP 工具**不**注册为原生模型工具。
- `pi.registerTool` 扩展工具同样不进入 `dumpTools`，只出现在系统提示词 "More commands"。
- 因此 OMP 的"原生工具"实际是 **MCP 命令**。适配器把携带内联 JSON 的 `mcp__idd_*` bash 调用改写为语义 `tool_use`：
  `{ module, tool, input, transport:'mcp-cli', raw_name:'bash' }`。
- `@file`、stdin（`-`）、管道、命令替换、未知 flag 一律保持 bash —— 适配器不会为渲染去读文件。
- 工具传输使用独立的 `PI_CODING_AGENT_DIR`：复制用户的 `models.yml` / `config.yml`（保留模型与 UI 配置），只挂载本次的 `idd_*` server，因此不会污染全局配置，也不会把用户的其它 MCP server 带进 run。

## 可用性（由宿主决定，模型不可覆盖）

| 模块 | 条件 |
|---|---|
| `idd_ontology` | claude / omp 的每次 run，**包括 resume**；scene key 由 run 解析（`meta.ontology.scene_key` 或 `deriveSceneKey(run.scene_name)`），模型传入的 scene/run 参数会被 schema 丢弃 |
| `idd_memory` | 仅当 `preflightKnowledgeRun` 返回 actor：产线绑定 + `knowledgePolicy.mode=on_demand` + `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`；每次 resume 都会重新执行该 preflight 授权（成员/归属/引用/受信运行时/runner 门禁）。读：`memory_search/get`；写提案：`memory_propose`（人工确认后才可检索）。目录提示同时给出按需读取纪律（何时搜、何时 `memory_get`、L5 先验核验义务）与 harness 对应的精确命令名（OMP 用 `mcp__idd_memory_memory_*`，claude 用裸名） |
| `idd_linedata` | 每次 claude / omp run 都会挂载；列表只显示本 run 产线（`run.line_id`）上已启用且调用者有访问权的数据源（无授权 actor 时列表为空）。`fetch_window` 受每次执行 8 次拉取预算约束 |
| 外部模块 | `config.tools.modules_dir` 下通过校验的 `*.mjs` |

工具调用被 `knowledge_retrievals` 审计（记忆读取）；`sensitive: true` 的工具在事件流里输入与结果都会脱敏，只保留"调用发生"这一事实。

### 产线数据工具（`idd_linedata`）

把"人配置的产线 API 工具"接到 Agent 运行时：模型只传命名 `source_id`（绝不传 URL）、已声明参数与可选的 `range`，由 `data-source.service` 的同一取数引擎完成出站校验、鉴权、响应自动识别、归一化与落地。

| 工具 | 输入 | 结果 |
|---|---|---|
| `list_sources` | 无 | `{ ok:true, line_id, max_fetches:8, sources:[{ source_id, name, description, profile, returns, params(类型/位置/必填/默认/说明), time_range, default_intent, sample_interval_s }] }`（仅元数据，不含 URL 或凭证） |
| `fetch_window` | `source_id`, `params?`, `range?: { hours } \| { start, end }` | 成功：取数信封（`ok:true`、`data_path`、`run_path`、`rows`、`time_range`、`sha256`、`warnings` …，正式拉取与 `/test` 试调用都带 `preview`：前 5 行 × 前 20 列）；失败：`{ ok:false, code, message, retryable, hint, details? }` 且 `isError:true` |
| `stage_to_run` | `data_path` | 把已落地窗口复制为 `00_input/watch_window.csv`（+ `00_input/report_context.json`）；只接受数据缓存或本 run `00_input` 内的路径；深诊断直接读 `data_path`，只有值守快筛需要固定名 |

- **在 run 内取数直接落到该 run**：`<runDir>/00_input/data/<tool>-<start>_<end>.csv` + `.report_context.json` / `.manifest.json` 旁路文件，并在 `<runDir>/00_input/report_context.json` 写一份；信封里 `in_run:true`、`landing:'run'`、`run_path:'00_input/data/<file>.csv'`，模型把 `data_path` 交给分析协议即可。
- **系统提示词索引**：`prompt(ctx)` 在工具目录里列出本线工具（`- \`id\` — 名称: 说明 [profile · default Xh · params: a, b*]`，`*` = 必填）；运行里没有授权 actor 或该线没有工具时如实说明"无可用数据源"，不阻塞 spawn。
- **错误可自纠**：模块声明 `safeErrorCodes: /^(LINEAPI|DATA_SOURCE)_[A-Z0-9_]+$/`，引擎抛出的类型化错误原样过工具边界（`ok:false` + `retryable` + `hint`）；未声明类型的内部错误仍只返回模块 `fallbackError`（`LINE_DATA_UNAVAILABLE`），不泄漏内部细节。
- **取值纪律（协议 W）**：`industrial-watch-dispatch` 的 `watch.md`/`SKILL.md` 已同步指引：缺数据时 `list_sources → fetch_window → stage_to_run`（≤8 次）；非可重试的失败码结束取数尝试并如实报告 `needs_more_data`。

### 记忆写入闭环（Agent 提案 → 人工确认）

1. Agent 调用 `memory_propose({ subject, detail, evidence_refs[], kind? })`；`evidence_refs` 必须是本次 run 目录内真实存在的相对路径（1–5 个），否则 `MEMORY_EVIDENCE_INVALID`；每个 run 最多 5 条，同一 subject 不可重复。
2. 提案写入 `memory_proposals`（`status=pending`，按 `line_id` 隔离），**不会**进入 `memory_search`，也不会进入共识。
3. 人工在运行复核面板（`GET /api/memory-proposals?run_id=…`，Approve/Reject/Edit）确认；确认动作写入正常的 `diagnosis_review_revisions`（`confirmed` + `reuse_enabled=1`），`memory_search` 才以 `local_review`（L5、人工确认）返回；拒绝的提案永不检索。
4. 人工可再次编辑该 run 的复核（takeaway/status/reuse_enabled），或对产线记忆执行 refute/merge/consolidate；每次提案状态变化写入 `memory_proposal_audit`。
5. 写操作需要登录会话（API token 只能读提案，不能批准），并校验产线 `manage`/`run`/`read` 角色；别条产线的提案在列表与检索中都不可见。


## 本体工具

| 工具 | 作用 |
|---|---|
| `ontology_overview` | 场景 / 版本 / 节点数 / 各 bucket 计数 |
| `ontology_lookup({query, limit?})` | 按 id/名称/单位/角色/物理含义模糊查找，返回单位、角色、物理含义 |
| `ontology_impact({node_id, direction?, max_depth?})` | 沿声明关系上下溯，返回深度分层与到达边 |
| `ontology_diff({from_version?, to_version?})` | 比较两个已发布版本（默认 latest vs previous） |

数据源顺序：**本次 run 目录** `01_ontology/ontology.json` → store 中该 scene 的最新发布版本。都没有时返回 `{available:false, reason:'no_ontology_asset'}`，让 Agent 明确知道不能编造。

## 开发自定义模块

1. 复制 `app/backend/src/tools/modules/_template.mjs` 到 `modules/<name>.mjs`，或放到 `config.tools.modules_dir` 指向的目录。
2. `id` 必须是 `idd_<token>`（成为 MCP server 名）。
3. `input` 用 zod raw shape；`handler(input, ctx)` 返回可 JSON 序列化的数据。`ctx` 含 `{ run, actor, sceneKey, runDir }`，只可读、不可被模型提供。
4. 预期失败抛 `Error` 并带稳定 `code`；未知错误只返回 `TOOL_UNAVAILABLE` / 模块级 `fallbackError`，不泄漏内部信息。
   模块可声明 `safeErrorCodes`（RegExp，或精确错误码数组）：匹配的 `code` 以 `{ ok:false, code, message, retryable, hint, details? }` 过工具边界（`hint` 用于自纠，`retryable` 表示是否值得重试）；其余错误仍被脱敏。`defineToolModule()` 在注册时校验该字段（拒绝 `/g`、`/y` 与非法 token）。
5. 私有数据标 `sensitive: true`。
6. 重启后端；目录、工具名、参数会出现在两种 harness 的系统提示词里，前端按 `module.tool` 渲染。

```yaml
# config/local.yaml（可选）
tools:
  modules_dir: "app/backend/src/tools/modules"   # 或任意绝对路径
```

## 前端渲染

`MessageStream.vue` 用 `frontend/src/utils/toolBlocks.js` 把 `<module>.<tool>`（以及历史记录里的
`mcp__*` / `idd_*_*` / 裸 `memory_*`）统一解析成卡片：模块徽标、色调、标题、结构化结果。

- `ontology_lookup` → 节点行（id + `[单位] · 角色 · 物理含义`）
- `ontology_impact` → 深度分层链（`d1 · temp→thickness`）
- `ontology_overview` → bucket 计数
- `memory_search/get` → 标题/摘要 + `L5 先验` 与来源徽标（本线人工 / 本线自动 / 跨线发布）
- 其他模块 → 可展开的原始 JSON（默认折叠）

后端只在 `tool_result` 事件上附带 `data`（JSON，≤20KB）；敏感工具（`idd_memory` 或
`sensitive: true`）不附带 `data`，事件流只保留"发生了检索"和审计入口。claude 与 omp
产生完全相同的事件形状，因此两个 harness 的卡片、结构化行与展开行为一致。

## 验证

```bash
cd app/backend
node --test test/blocks-adapter.test.mjs test/omp-canonical-stream.test.mjs \
  test/tool-registry.test.mjs test/tool-server.test.mjs test/tool-runtime.test.mjs \
  test/line-data-tool.test.mjs test/line-api-agent-tools.test.mjs
npm test
```

真实 OMP 传输的冒烟：`node test/live-knowledge-job.mjs`（需要 LM Studio 端点与预算）。
产线 API 工具全链路验收（假产线 API + 独立端口的第二后端实例）：`node scripts/e2e/line-api-e2e.mjs`。
