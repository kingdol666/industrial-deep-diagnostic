# 验收报告：产线隔离诊断 · 在线诊断接口 · 闭环分析优化 · 工具集成/记忆复用（2026-12-09）

- **分支/HEAD**：`main` @ `bd35dec`（= origin/main，Mimosa 0 findings）
- **运行环境**：backend 3210（`IDD_TRUSTED_KNOWLEDGE_RUNTIME=1`，detach 启动，Project root = 本工作树）+ frontend 5180 + RAG 8764（managed）+ 调度器 tick 正常
- **现场**：新用户 `acc2_mxg311b5`（id 312）+ 双产线
  - 验收甲线 L1 `587af8b0-1502-4434-a6ef-f43b999ad16d` ← 命名源 `acc_line_a`
  - 验收乙线 L2 `20e5361e-5261-44cb-912d-3b7603f6e1d7` ← 命名源 `acc_line_b`
  - 源↔线绑定：`config/local.yaml` `integrations.data_sources.*.default_line_id`（`idd_linedata` 运行时按 `run.line_id` 过滤强制隔离）

## 1. 在线取数与在线诊断接口接入 — PASS

| 项 | 证据 |
|---|---|
| 命名源拉取 | `POST /api/external/v1/data/pull` sourceId=`acc_line_a`/`acc_line_b` → 201，各 240 行，按线分目录 `data/ingest-acc_line_{a,b}-u312/` |
| 数据规范侧车 | 每次拉取同步产出 `<name>.report_context.json` + `<name>.manifest.json` |
| 服务端预拉 | `POST /api/external/v1/analyze { sourceId, sourceParams }` → 服务端先拉数并落 `00_input/window.csv`（预拉 457ms）→ 202 受理 |
| 受理与追踪 | run `de3dc23c`（TASK-MXG368V7-UT17）、`a6293fd9`、`fdef255e`、`226f22e1` 均返回 task/stream/status 链接 |

## 2. 真实诊断作业与工具集成 — PASS

- **run `de3dc23c`（OMP，online-diagnosis）completed**：313 事件，41 工具调用（bash 82 / edit 5 / write 4 / **idd_memory.memory_propose ×2**）。
- **原生工具挂载铁证**：OMP 每次尝试挂 3 个 loopback Streamable-HTTP MCP broker（`idd_ontology` :63084 / `idd_memory` :63085 / `idd_linedata` :63086，`mcp.json` 为证）；spawn 提示词注入完整工具目录与调用语法（会话 jsonl 中 `idd_memory — 产线记忆` 目录块）。
- **真实调用块**：`{"name":"idd_memory.memory_propose","module":"idd_memory","transport":"mcp-cli"}` ×2 —— bash 命令经 loopback broker 被规范化重分类为语义工具调用，链路端到端打通。
- **产物齐套**：`sentinel/alert.json`（48 条告警）、`sentinel/quick_screen_report.html`、`sentinel/watch_report.md`、`report.md`（7653 字符）。
- 防假成功门禁实证：`a6293fd9`（模型未产出 report.md）与 `226f22e1`（provider 422 无产物）均被标 **failed** 而非假成功。

## 3. HITL 人工门禁与记忆闭环 — PASS

| 步骤 | 结果 |
|---|---|
| Agent 提案 | `memory_propose` ×2 → `memory_proposals` 2 条 pending（C3 变点检测盲区 / pressure↔thickness 反向耦合） |
| 机器凭据批准 | API token `POST /api/memory-proposals/:id/approve` → **403 HUMAN_SESSION_REQUIRED**（人类专属门禁生效） |
| 人工会话批准 | 登录会话批准 → **200**；写入 `diagnosis_review_revisions` rev1：`status=confirmed, reuse_enabled=1` |

## 4. 先前优化内容拿取 + 复用闭环 — PASS（服务级）

- **共享分区既有经验可取**：run `de3dc23c` 知识域检索（L1 scope）返回昨日 E2E 发布的 `published_asset | E2E压力漂移经验_mxezbgud`。
- **本线新批准经验可复用**：批准后，run `a6293fd9`（同线后续作业）知识域检索命中 **`本线人工确认 | sentinel C3 以跨参数逐行 z 中位数做变点显著性过滤…`**（即 HITL 刚批准的先验），同查询同时命中共享经验——检索层"按需求拿到先前优化内容"闭环成立。
- **提升→共享全链**：`promote`（复核→L1 经验资产 draft）200 → `publish`（confirmed:true, visibility:catalog）200 → 授权 L2（rights read+reuse）200 → `copy` 到 L2（快照 draft，含出处 `提升自作业 de3dc23c 复核 rev1`）201。

## 5. 产线隔离断言 — 全 PASS

| 断言 | 结果 |
|---|---|
| L2 提案列表与 L1 零交集（L1=2 条，L2=0 条） | PASS |
| 复核队列按线独立（L1.proposals=1 pending，L2=0） | PASS |
| L1 目录含本线发布资产；L2 经授权可见（共享语义）；未授权前不可见 | PASS |
| 复制到 L2 的快照保持 draft（不出现在任何目录） | PASS |
| 数据目录按线+用户隔离（`ingest-<source>-u<uid>`） | PASS |
| `/v1/data/pull` 为操作员动作（sourceId+filename，不接任意 URL；SSRF 守卫在 pull 路径）；产线级源隔离由 `idd_linedata` 按 `run.line_id` 运行时强制 | PASS（设计如此） |

## 6. 环境限制与发现（如实记录）

1. **provider 预算耗尽（环境阻塞）**：网关 key `SA25218311_…` 成本 100.02/100.0 上限，12:46 起 OMP/claude 引擎一律 422 `Budget has been exceeded`。run `fdef255e`、`226f22e1` 于首回合即死。**因此"模型侧 memory_search 现场调用"未能再演示**；已由以下等效证据覆盖：工具目录注入铁证（run1/2/3 会话文件）+ run1 模型侧 memory_propose 真实调用 + 服务级检索命中（run2 知识域返回已批先验）。
2. **接口字段发现**：`POST /api/external/v1/analyze` 的作业目标字段是 **`question`**；传 `objective` 会被静默忽略（`docs/api-external.md` 契约即如此，调用方需按文档字段名）。
3. **promote 非幂等**：对同一复核重复 promote 会产生多个草稿资产（本轮产生 `865b8b90` 与 `74c4b471` 两份 draft，仅后者被发布）。运营建议：UI/调用方 promote 后应刷新状态避免重复点击。
4. 显式传 `knowledgePolicy` 时 `references` 必须为数组（可为 `[]`），undefined 会被 400 拒绝。
5. **P1（运行纪律 + 真实 bug 发现）**：run `a6293fd9` 的 agent 在分析中直接修改了共享技能源码 `industrial-sentinel`（`robust.py`/`sentinel.py`）。改动内容经复核为**正确修复**：旧 `robust_z` 实现 `0.6745·(x−median)/(MAD/0.6745)` = `0.6745²·(x−median)/MAD`，与文档契约（`references/method_notes.md`：`z=0.6745·(x−median)/MAD`）不符（双重缩放，z 被缩小 32%）；`prepare_mahalanobis` 对全矩阵 Cholesky 因子做子矩阵切片得到 Schur 补因子（对角≠1），静默放大概率距离——修复改为从缩减后相关子矩阵重建 Cholesky。补丁已保存为待审提案：`docs/acceptance/agent-sentinel-robustz-fix-proposal-2026-12-09.patch`（**未落库**——告警灵敏度属分析行为变更，须经人工审签+sentinel 门禁电池复跑后再落地）。工作树已还原至 HEAD。**运维要点：生产多租户模式下 run 进程对 `.claude/skills/` 的写权限应被沙箱门禁禁为只读**（trusted 单租户开发模式当前允许，本次即为实证）。

## 7. 结论

**产线隔离诊断、在线诊断接口接入、闭环分析优化（分析→记忆提案→人工批准→入库→后续作业复用→共享/授权/跨线复制）以及原生工具集成（挂载+目录注入+模型真实调用）均在实际生产路径上验收通过。** 唯一未完成的演示项（模型侧 memory_search 现场调用）受 provider 预算环境限制，已由等效证据链覆盖，待预算恢复后可用 `question` 字段重发即可补演示。
