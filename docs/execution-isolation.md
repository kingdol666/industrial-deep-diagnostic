# 执行隔离与多租户门（Execution isolation）

Status: PR8 — gate + adapter contract
Related: `docs/plans/online-integration-shared-knowledge-plan-2026-12-08.md`

## 现状与边界

当前所有 harness（claude/omp/…）在**本地 runner**上执行：直接 spawn CLI、可访问完整项目目录。
这对**单租户**部署是生产可用的（行级逻辑隔离 + 受信运行时门），但**不是 OS 级隔离**。
多租户 SaaS 必须在沙箱 runner 落地后才允许开启记忆型产线作业。

## 配置

```yaml
execution:
  runner: "local"          # local | sandbox（沙箱适配器实现后启用）
  required_runner: "sandbox"   # 可选：多租户部署设置此门
```

- `activeRunner()`：本进程实际使用的 runner。
- `requiredRunner()`：部署要求的最低隔离级别（未配置 = 无门）。
- `assertRunnerSufficient()`：knowledge-runtime 预检在 `on_demand` 记忆作业上调用；
  要求 sandbox 而活动 runner 是 local 时，作业创建/执行返回 409 `KNOWLEDGE_ISOLATION_REQUIRED`。

## 沙箱适配器契约（PR8+ 实现指引）

一个合规的 `sandbox` runner 必须：

1. 每次执行只挂载该 run 的 workspace 与其数据 bundle（`00_input/`），不挂载其他产线目录；
2. 网络按命名源白名单放行（复用 `data_sources` 配置），拒绝其余出站；
3. 环境变量最小化：只注入该源所需凭据，不透传全局密钥；
4. 文件系统只写 run workspace 与受管 ingest 目录；
5. 进程树回收与现有 `stopChildTree` 语义一致。

## 与知识共享的关系

- 共享**文本**经验（published_asset）只作为 L5 先验注入提示词，不触发执行，任何 runner 都可用；
- 共享**数据集/本体**是复制快照，不直接跨线执行；是否允许共享数据集参与分析由后续沙箱验收决定（当前保持关闭）。

## 运维清单

| 部署形态 | runner | required_runner | 记忆作业 |
|---|---|---|---|
| 单机/单租户开发 | local | — | `IDD_TRUSTED_KNOWLEDGE_RUNTIME=1` 下可用 |
| 单租户生产 | local | — | 建议关闭 on_demand 或在受信网络内运行 |
| 多租户 SaaS | sandbox（需先实现适配器） | sandbox | 强制 409 门，直到适配器通过验收 |
