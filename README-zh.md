<div align="center">

<img src="docs/assets/hero.png" width="100%" alt="Industrial Deep Diagnostic — 端到端工业根因诊断"/>

# 工业深度诊断系统

**端到端工业根因诊断系统 · 9 步全自动化排除法管线**

<sub>从传感器时序到可溯源的中文诊断报告 —— 零人工干预，且永不编造结论</sub>

<!-- ══ 语言切换 ══ -->
<a href="README.md"><img src="https://img.shields.io/badge/English-switch-3a3a30?style=for-the-badge" height="27" alt="English"></a>
<a href="README-zh.md"><img src="https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-current-e8a33d?style=for-the-badge" height="27" alt="简体中文"></a>

<!-- ══ 状态徽章 ══ -->
<img src="https://img.shields.io/badge/%E7%AE%A1%E7%BA%BF-9%20%E6%AD%A5-e8a33d?style=flat-square" alt="9 步管线">
<img src="https://img.shields.io/badge/%E6%89%A7%E8%A1%8C%E5%BC%95%E6%93%8E-14%20%C2%B7%20%E8%AF%8A%E6%96%AD%20%2B%20%E8%81%8A%E5%A4%A9-6ba8b8?style=flat-square" alt="14 引擎">
<img src="https://img.shields.io/badge/%E7%BB%93%E6%9E%9C%E5%BA%93-%E8%87%AA%E5%8A%A8%E6%91%98%E8%A6%81%20%C2%B7%20%E5%88%86%E7%B1%BB%E7%AE%A1%E7%90%86-9b7bd4?style=flat-square" alt="分析结果库">
<img src="https://img.shields.io/badge/%E5%9F%BA%E5%87%86-Rubric%2094.6-8fbf6a?style=flat-square" alt="基准 Rubric 94.6">
<img src="https://img.shields.io/badge/%E5%90%8E%E7%AB%AF%E6%B5%8B%E8%AF%95-434%20%E9%80%9A%E8%BF%87-8fbf6a?style=flat-square" alt="后端测试">
<img src="https://img.shields.io/badge/Skill%20%E5%A5%97%E4%BB%B6-784%20%E9%80%9A%E8%BF%87-8fbf6a?style=flat-square" alt="Skill 套件">
<img src="https://img.shields.io/badge/%E5%AE%9E%E6%B5%8B%E9%AA%8C%E6%94%B6-8%20%E5%9C%BA%E6%99%AF%20%2B%2033%20API-8fbf6a?style=flat-square" alt="实测验收">
<img src="https://img.shields.io/badge/%E9%89%B4%E6%9D%83-%E5%A4%9A%E7%A7%9F%E6%88%B7%20%C2%B7%20RBAC%20%C2%B7%20CSRF-6ba8b8?style=flat-square" alt="鉴权与多租户">
<img src="https://img.shields.io/badge/%E5%90%AF%E5%8A%A8-%E4%B8%80%E6%9D%A1%E5%91%BD%E4%BB%A4-f4b65a?style=flat-square" alt="一键启动">
<img src="https://img.shields.io/badge/Node-%E2%89%A518-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node">
<img src="https://img.shields.io/badge/License-MIT-success?style=flat-square" alt="License">

</div>

---

> ### 核心主张
>
> **诊断 = 排除，而不是确认。**
>
> 每一条结论必须同时满足四个条件：**物理机理成立 + 统计显著 + 时序在先 + 无反面证据**。四条缺一，结论就不成立。
>
> 系统不会为了取悦使用者而编造根因。数据不足以分辨时，它会如实输出 `COMPETING_SET`（竞争假设不可分辨）并**按协议封顶置信度**，而不是挑一个最像的答案。
>
> 这不是保守，这是工业现场唯一可用的诚实。

---

<details>
<summary><b>目录</b></summary>

- [📸 界面一览](#-界面一览)
- [✨ 能力概览](#-能力概览)
- [📚 分析结果库 —— 每一次分析都可被人与 Agent 读懂的「记忆」](#-分析结果库--每一次分析都可被人与-agent-读懂的记忆)
- [🔐 安全与多租户加固](#-安全与多租户加固)
- [🎯 适用场景](#-适用场景)
- [🚀 快速开始](#-快速开始)
- [🖥 系统架构](#-系统架构)
- [🧪 诊断基准 —— 12 场景 · 四步测试流水线](#-诊断基准--12-场景--四步测试流水线)
- [🧩 技能与智能体](#-技能与智能体)
- [✅ 9 道质量门](#-9-道质量门)
- [🔬 证据分级体系](#-证据分级体系)
- [🔌 API 参考](#-api-参考)
- [🔧 配置](#-配置)
- [🐳 Docker 部署](#-docker-部署)
- [🗂 项目结构](#-项目结构)
- [🐛 故障排查](#-故障排查)
- [🧪 用验证说话，不用形容词](#-用验证说话不用形容词)
- [🤝 贡献](#-贡献)
- [📜 许可证](#-许可证)

</details>

## 📸 界面一览

> 以下截图全部取自本机真实运行实例（`ind-diag start --all`），数据为仓库自带样本。

<div align="center">

<table>
<tr>
<td width="50%" align="center">
<img src="docs/screenshots/01-access.png" alt="访问控制"/>
<br/><b>① 访问控制台</b><br/>
<sub>统一身份认证 · 仪器铭牌式入口</sub>
</td>
<td width="50%" align="center">
<img src="docs/screenshots/02-data.png" alt="数据工作区"/>
<br/><b>② 数据工作区</b><br/>
<sub>密集清单读数 · 固定列 · 等宽数字对齐</sub>
</td>
</tr>
<tr>
<td width="50%" align="center">
<img src="docs/screenshots/03-diagnose.png" alt="诊断工作台"/>
<br/><b>③ 实时诊断工作台</b><br/>
<sub>9 步管线进度 · 任务状态 · 评分与结论</sub>
</td>
<td width="50%" align="center">
<img src="docs/screenshots/05-reports.png" alt="报告与审计产物"/>
<br/><b>④ 报告与审计产物</b><br/>
<sub>Markdown 报告 · HTML 可视化 · 审计结论</sub>
</td>
</tr>
<tr>
<td width="50%" align="center">
<img src="docs/screenshots/06-ontology.png" alt="本体模型管理"/>
<br/><b>⑤ 本体资产管理</b><br/>
<sub>本体图谱 · 结构编辑 · 版本差异 · 复用</sub>
</td>
<td width="50%" align="center">
<img src="docs/screenshots/07-history.png" alt="历史运行台账"/>
<br/><b>⑥ 历史运行台账</b><br/>
<sub>全量运行检索 · 断点续跑 · 一键深增强</sub>
</td>
</tr>
</table>

</div>

<details>
<summary><b>📱 展开：自适应布局、引擎下拉与聊天</b></summary>
<br/>

<div align="center">

<table>
<tr>
<td width="33%" align="center">
<img src="docs/screenshots/08-engine-runs.png" alt="执行引擎运行"/>
<br/><b>执行引擎运行</b><br/>
<sub>14 引擎任选 · 运行与产物浏览</sub>
</td>
<td width="33%" align="center">
<img src="docs/screenshots/09-engine-run-detail.png" alt="运行详情"/>
<br/><b>运行详情</b><br/>
<sub>事件时间线 · 能力矩阵 · 产物完整性</sub>
</td>
<td width="33%" align="center">
<img src="docs/screenshots/10-phone.png" alt="移动端"/>
<br/><b>窄窗口自适应</b><br/>
<sub>侧栏收为指令条 · 导航入抽屉</sub>
</td>
</tr>
<tr>
<td width="33%" align="center">
<img src="docs/screenshots/11-engine-dropdown.png" alt="引擎下拉"/>
<br/><b>引擎下拉</b><br/>
<sub>全部 14 个 Harness · 不可用置灰禁选</sub>
</td>
<td width="33%" align="center">
<img src="docs/screenshots/04-chat.png" alt="聊天工作台"/>
<br/><b>任意引擎聊天</b><br/>
<sub>同一控制台同一事件流 · 切引擎只差一个下拉</sub>
</td>
<td width="33%" align="center">
<img src="docs/screenshots/11-phone-nav.png" alt="移动端导航"/>
<br/><b>移动端导航</b><br/>
<sub>在线状态与语言切换同排呈现</sub>
</td>
</tr>
</table>

</div>

</details>

---

## ✨ 能力概览

<table>
<tr>
<td width="50%" valign="top">

### 🧠 排除法诊断引擎
- **9 步全自动管线** —— 从原始数据到中文报告零干预
- **29 个标准化技能 × 17 个专职智能体** 协同作业
- **九种分析意图** —— Auto 自动路由（分发 skill）、深度诊断、稳定性报告、快速筛检/在线诊断、DOE、经验挖掘、寻优战役、改善建议；每种都执行自己的 skill 协议，结论/评分来自工件
- **竞争假设协议** —— 先建假设、再评估判别力、后排除
- **9 道质量门（CP-1 ~ CP-9）** 逐级强制校验，不通过则阻塞或回滚
- **反虚假关联统计** v6.4–v6.7：滞后 CCF · 稳态过滤 · 批次完整性 · 留一法杠杆

</td>
<td width="50%" valign="top">

### 🛡 工业级可信度
- **证据分级 L1–L7** —— 结论的可信度由其**最低**证据等级决定
- **双驱动分析** —— 纯工艺波动诊断 + 工艺与检验联合双驱动
- **VLM 视觉复核** —— 视觉模型独立读图，杜绝"凭空描述图表"
- **物理真值审计** —— 预审计 + 终审计双模式，`ENDORSED` 方可放行
- **修复防震荡** —— 同一问题第三次重诊自动降级；全局重诊上限 5 次
- **有界运行流** —— 快照只返回最新 2,000 条事件（带 `events_total` / `events_truncated`）；每 run 事件日志有上限，数据库不会无限膨胀
- **Provider 错误分类** —— 配额 / 限流 / 鉴权 / 不可用会显式呈现，不再表现为空回复

</td>
</tr>
<tr>
<td width="50%" valign="top">

### ⚙ 14 引擎可插拔执行层
- **真实可替换的执行引擎** —— Claude Code SDK、OMP RPC、Codex app-server、ACP、一次性 CLI 家族等 14 种
- **每个引擎都能诊断 + 继续** —— claude/omp/goose 续原会话；其余 11 个引擎以同一 harness/intent/data 受控重建；绝不静默换引擎
- **同构事件流** —— 工具调用 / 思考 / 子智能体编排全程实时可见
- **启动可用性探测** —— 引擎下拉列出全部 14 个 Harness；不可用的置灰禁选
- **严格预检** —— 未知引擎 400 `HARNESS_UNKNOWN`；已注册但未安装 409 `HARNESS_UNAVAILABLE`
- **逐次可溯源** —— 每次诊断与聊天记录其执行引擎，历史页展示引擎徽章
- **能力矩阵如实** —— `/api/external/v1/capabilities` 暴露 `session_resume` 与 `supported_intents`；显式不支持的组合返回 400，绝不静默跑错技能

</td>
<td width="50%" valign="top">

### 🗺 本体资产化 + 深增强
- **本体资产库** —— 数据列指纹匹配，同场景复用秒级命中，**单次诊断耗时约降 70%**
- **增量扩展** —— 新增列只触发增量构建与合并，版本可追溯（`provenance` 全链路）
- **意图驱动深增强** —— 说出"深度诊断"即自动串联确定性 E0-E8 增强管线（零 LLM 成本，+3~5 分钟）
- **知识飞轮** —— 增强产物回流 RAG 知识库，越用越准

</td>
</tr>
</table>

---

## 🧠 产线知识：人审、版本共享与按需检索

- 作业绑定不可变的产线 ID，不用同名或别名推断归属；未核对的旧作业不自动加入复用。
- 人工整理的经验、记忆摘录和数据集可按版本发布与撤回。目录可见、正文读取、诊断复用和数据下载/分析分别授权。
- 诊断启动不预填历史正文。Claude SDK 走进程内只读 MCP 工具，`codex` / `opencode` / `omp` 走同一策略层的回环 MCP 传输；均为按需查询，控制台分别记录预览和 Agent 检索。跨线运行尚未通过隔离验收，只开放授权预览；本线工具仅供明确启用的受信开发环境。

详见 [API 合同](docs/line-knowledge-api.md)与[验收记录](docs/line-knowledge-acceptance.md)。

## 📚 分析结果库 —— 每一次分析都可被人与 Agent 读懂的「记忆」

> 每个完成的分析都落成一条扁平结构化记录（`result_id = run_id`）：**自动摘要**、可溯源关键数字、完整报告、全部 HTML 工件，外加一套人机共用（描述 · 标签 · 分类）的管理面。

<table>
<tr>
<td width="52%" valign="top">

### 你得到什么
- **完成即自动摘要** —— 零 LLM、确定性提取自该运行**自己的**工件；每个关键数字带 `sources` 指针（`文件#json.字段`），绝不编造
- **两级 Agent API** —— 扁平索引（`brief=true` 省 token 模式，`display_text = description ‖ summary`）→ 按 id 取详情（`summary_json` · metadata · `report_md` · HTML/工件 URL）
- **一切均可直读** —— 外部 Agent 用 `idd_` API Token 就能经 API 取回报告全文、所有 HTML 报告与每个工件 JSON，无需文件系统权限
- **人的管理面** —— 可编辑描述（优先于自动摘要）、标签、每用户分类与分类筛选
- **分类描述视图** —— `GET /results/categories/:id/results` 一次取回该分类下每条结果的描述；未编辑的回落自动摘要
- **永不空白、永不虚构** —— 无工件运行如实说明原因；行缺失时读取即时派生（`derived: true`）
- **生命周期安全** —— 每个运行仅一行，续跑/重建时 UPSERT；删除分类只清引用、绝不删结果

</td>
<td width="48%" align="center">

<img src="docs/screenshots/12-results-library.png" alt="分析结果库"/>
<br/><b>扁平结果台账</b><br/>
<sub>9 列 · 意图 · 分类 · 标签 · 评分/结论 · 全文检索</sub>

<img src="docs/screenshots/13-results-detail.png" alt="结果详情抽屉"/>
<br/><b>结果详情</b><br/>
<sub>自动摘要 + 可溯源关键数字 · 描述/标签编辑 · 分类选择</sub>

</td>
</tr>
</table>

```python
# AWS 侧 Agent 仅凭 idd_ API Token 即可完成闭环
# get/post/patch 为薄封装，统一加 {"Authorization": "Bearer idd_…"}
# 1) 省 token 的摘要索引
cards = get("/api/external/v1/results", params={"brief": "true", "q": "yield"})["data"]["results"]
# 2) 按 id 取详情：元信息、报告全文、HTML/工件 URL
r = get(f"/api/external/v1/results/{cards[0]['result_id']}")["data"]
print(r["score"], r["verdict"], r["summary_json"]["key_numbers"], r["metadata"]["report_md"]["bytes"])
# 3) 管理：建分类 → 归档结果 → 读该分类下全部描述
cat = post("/api/external/v1/results/categories", {"name": "收率异常"})["data"]
patch(f"/api/results/{r['result_id']}", {"category_id": cat["id"], "description": "A 线基准分析"})
view = get(f"/api/external/v1/results/categories/{cat['id']}/results")["data"]
for row in view["results"]:
    print(row["result_id"], row["description"] or row["display_text"])
```

---

## 🔐 安全与多租户加固

控制台可部署在**多位操作员共用的厂内网络**上——身份、归属与滥用限流是平台一等层，不是事后补丁。

| 层 | 作用 |
|------|------|
| **身份** | 会话 JWT 存于 **HttpOnly Cookie**（JS 永远拿不到凭据）或 `idd_` API Token（scrypt 哈希、前缀可见、可吊销、带 TTL）——控制台 UI 与对外 API 使用同一套身份模型 |
| **归属（租户）** | 每个 run / 日志 / 文件夹 / 会话 / 任务行都带 `owner_user_id`；调用方**只看得到自己的行**——陌生资源与不存在的资源返回完全相同的 404（不存在泄露）；遗留 NULL 属主行仅管理员可见 |
| **RBAC** | `admin` / `user` 角色管控破坏性管理操作；首个登录者引导为 admin |
| **滥用限流** | 进程内限流器：登录 5 次/分 · 诊断 start/execute/tasks 10 次/分 · 文件上传 20 次/分——按用户计数，dev 模式自动让行 |
| **传输** | CORS **白名单**（仅列出的 Vite 开发来源获得 CORS 头——旧的任意来源 `*` 已退役）+ 每个 Cookie 鉴权的状态变更请求强制 **CSRF 同源校验** |
| **路径安全** | 所有文件读/预览/上传都经过按段 containment 守卫（`resolveInside`）+ **realpath** 校验——符号链接、目录穿越、同名前缀欺骗与点文件一律拒绝；系统数据库、WAL/SHM 兄弟文件与 JWT 密钥永不读写 |
| **运行时加固** | FIFO 运行队列（`max_concurrent_runs`）· **停滞看门狗**（running 超过 10 分钟无事件在自身事件流告警）· 有界内存注册表（TTL + 硬上限）· 每 run 事件流上限（默认 2 万行）· 有界快照窗口 · SIGTERM/SIGINT 退出前关闭全部引擎子进程 |
| **错误卫生** | 5xx 应答**刻意泛化**——真实错误与堆栈留在服务端；供应商配额/鉴权失败以分类的 `provider_error` 状态呈现，而不是像平台 bug |

---

## 🎯 适用场景

> 只要**有数据、要找原因**，就适用于本系统。能提供传感器时序或工艺参数记录，系统就能给出可溯源的诊断结论。

<table>
<tr>
<td width="33%" valign="top" align="center">

#### 🏭 制造过程异常

<b>质量缺陷 / 良率损失</b><br/>
<sub>薄膜厚度漂移 · 钢板缺陷 · 纸张定量波动</sub>

</td>
<td width="33%" valign="top" align="center">

#### ⚙️ 设备状态诊断

<b>性能退化 / 渐进性故障</b><br/>
<sub>数控主轴磨损 · 换热器结垢 · 催化剂失活</sub>

</td>
<td width="33%" valign="top" align="center">

#### 📈 工艺参数优化

<b>SPC 越限 / 相关性分析</b><br/>
<sub>压力-厚度关联 · 温度-粘度因果 · 多目标权衡</sub>

</td>
</tr>
</table>

### 仓库自带样本数据（开箱即用）

| 场景 | 路径 | 说明 |
|------|------|------|
| 🔄 **造纸机流浆箱** | `data/paper_machine_headbox/` | 渐进性结垢典型案例 |
| ⚙️ **数控主轴磨损** | `data/eval_cnc_spindle_wear/` | 含真值标签 |
| 🔥 **换热器结垢** | `data/eval_heat_exchanger_scaling/` | 渐进退化 + 能效关联 |
| 🎞 **BOPET 薄膜漂移** | `data/eval_bopet_film_drift/` | 多变量厚度分析 |
| ⚗️ **反应器催化剂失活** | `data/eval_reactor_catalyst/` | 化工过程诊断 |
| 🥶 **冷轧钢缺陷** | `data/eval_steel_cold_rolling/` | 冶金质量分析 |
| 🧪 **田纳西-伊士曼（TEP）** | `data/benchmark/` | 国际标准化工过程基准 |
| 📊 **仿真工艺数据** | `data/simulateData/merged_process_inspection.csv` | 工艺+检验复合数据集 |

---

## 🚀 快速开始

> Windows / Linux / macOS 一条命令通用。`npm run setup` 幂等可重跑：已就绪的步骤自动跳过。

**前置条件**：

| 依赖 | 版本 | 验证命令 |
|------|:----:|----------|
| [Node.js](https://nodejs.org/) | ≥ 18（推荐 22+） | `node --version` |
| [npm](https://www.npmjs.com/) | ≥ 9 | `npm --version` |
| [Python](https://www.python.org/) | ≥ 3.10 | `python --version`（RAG 引擎 / venv 使用） |
| [uv](https://docs.astral.sh/uv/) | 推荐 | `uv --version`（未安装时回退 pip） |

### 克隆到运行，一条命令 🛫

```bash
git clone https://github.com/kingdol666/industrial-deep-diagnostic.git
cd industrial-deep-diagnostic
npm run setup
```

`npm run setup`（别名 `quickstart`）按顺序完成**全部**初始化与启动：

1. 安装 root + 后端 + 前端依赖（已存在自动跳过）
2. 引导 RAG 引擎的 Python venv（`uv` 优先，pip 回退）
3. 初始化数据目录
4. 注册全局 **`ind-diag`** 指令（`npm link`）
5. 启动 后端 · 前端 · RAG 并轮询三个健康检查端点直至全绿

然后打开 **http://localhost:5180** → 选择数据集 → 自动诊断 → 阅读报告 ✅

<details>
<summary><b>⚡ 偏好手动驱动 CLI？</b></summary>

```bash
npm run setup -- --no-start     # 只初始化，不启动服务
ind-diag start --all --detach   # 启动 后端 3210 + 前端 5180 + RAG 8764
ind-diag status                 # 三个服务都应为 running / healthy
ind-diag stop --all             # 一键停止
```

> ⚠️ CLI 直启请加 `--detach`：前台模式会阻塞，120 秒后报 `FATAL: Service manager timeout`（服务其实已启动，但命令不返回，容易被误判为失败）。
>
> 停止服务：`ind-diag stop --all` · 查看日志：`.runtime/backend.log`、`.runtime/frontend.log`、`.runtime/rag.log`
>
> 仅启动服务**不需要**模型凭据；**发起诊断**才需要对应的引擎 CLI 已登录（默认引擎为 OMP，可在侧栏下拉切换，或配置 `ANTHROPIC_API_KEY`、`DEEPSEEK_API_KEY` 等，见 `.env.example`）。

</details>

### 服务端口一览

| 服务 | 端口 | 技术栈 | 职责 |
|:----:|:----:|--------|------|
| 🟢 **后端** | `3210` | Express.js + SQLite (WAL) + WebSocket | REST API · 诊断编排 · 实时推送 |
| 🟢 **前端** | `5180` | Vue 3 + Vite + SSE | Web 控制台 · 数据上传 · 实时监控 |
| 🟢 **RAG 引擎** | `8764` | FastAPI + ChromaDB | 向量检索 · 领域知识增强 |

<details>
<summary><b>🔍 验证服务是否启动成功</b></summary>

```bash
ind-diag status                            # 服务状态
curl http://localhost:3210/api/health      # 后端健康检查（应 200）
curl -I http://localhost:5180              # 前端可达
curl -I http://localhost:8764/docs         # RAG 引擎文档
```

</details>

<details>
<summary><b>⚡ 不启动前端，纯命令行跑一次诊断</b></summary>

```bash
node .claude/skills/industrial-analysis-auto/scripts/setup.mjs \
  --name my-diagnosis --base-dir ./workspace/diagnostic-runs

# 输出位置：workspace/diagnostic-runs/<时间戳>_my-diagnosis/
# ├── report.md                    ← 中文诊断报告
# ├── diagnostic-report.html       ← HTML 可视化页
# └── optimizer.md                 ← 物理审计结论
```

</details>

---

## 🖥 系统架构

### 9 步诊断管线

```mermaid
flowchart TD
    IN([原始工业数据<br/>CSV · XLSX · JSON · TSV · Markdown 表格]) --> S01

    S01["<b>Step 0–1 · 装配与探查</b><br/>main-agent<br/><i>run_manifest · input_manifest · user_context</i>"]
    S01 --> CP1{{"CP-1<br/>输入清单齐备"}}
    CP1 --> S2

    S2["<b>Step 2 · 领域上下文</b><br/>🧑‍🔬 context-builder<br/><i>ontology.json · RAG 深度理解</i>"]
    S2 --> CP2{{"CP-2 · 本体 schema 校验<br/>CP-3 · 澄清门 AUTO_RESOLVED"}}
    CP2 --> S3

    S3["<b>Step 3 · 统计与可视化</b><br/>👷 data-processor<br/><i>data_analysis_conclusion · 9+ 图表</i><br/>└ <b>Step 3.5</b> 🔍 vlm-visual-analyzer（视觉模型读图）"]
    S3 --> CP4{{"CP-4<br/>结论 + 图表 > 0"}}
    CP4 --> S4

    S4["<b>Step 4 · 根因诊断</b><br/>👷 diagnostician<br/><i>diagnosis · evidence · confidence · reasoning_chain</i><br/>竞争假设 → 判别力评估 → 排除"]
    S4 --> CP5{{"CP-5<br/>4 份诊断工件 schema 通过"}}
    CP5 --> P5

    P5["<b>Step 5a ∥ 5b · 唯一的并行段</b><br/>⚖️ judge（10 项准则打分）<br/>🔍 report-reviewer（物理预审计）"]
    P5 --> CP6{{"CP-6<br/>评分 ≥ 90 且无 FATAL"}}
    CP6 -->|不通过| REPAIR

    REPAIR["🔁 <b>修复回路</b><br/>judge &lt; 90 → 重跑 diagnostician（≤3 次）<br/>reviewer 未过 → D→J→R→R（≤2 轮）<br/><b>全局重诊上限 5 次</b> · 同题第 3 次 → COMPETING_SET，置信度 ≤ 50"]
    REPAIR --> S4

    CP6 -->|通过| S6
    S6["<b>Step 6 · 报告撰写</b><br/>👷 reporter<br/><i>report.md · run_summary.json</i>"]
    S6 --> CP7{{"CP-7<br/>报告 + 摘要齐备"}}
    CP7 --> S7

    S7["<b>Step 7 · 物理终审计</b><br/>🔍 report-reviewer<br/><i>optimizer.md</i>"]
    S7 --> CP8{{"CP-8<br/>ENDORSED ?"}}
    CP8 -->|未背书| REPAIR2["🔁 审计修复回路"]
    REPAIR2 --> S7
    CP8 -->|ENDORSED| S89

    S89["<b>Step 8 → 8.5 → 9 · 自动收尾</b><br/>🎨 html-visualizer → 🔍 html-reviewer → main-agent<br/><i>diagnostic-report.html · evidence_closure_report</i>"]
    S89 --> CP9{{"CP-9 · HTML ≥ 5KB 且评审通过"}}
    CP9 --> OUT([可溯源中文报告<br/>+ 交互式 HTML 可视化])

    classDef gate fill:#2a1f0a,stroke:#e8a33d,stroke-width:1px,color:#f4b65a
    classDef repair fill:#2a1410,stroke:#d45d3d,stroke-width:1px,color:#f0a08a
    classDef io fill:#14150f,stroke:#8a8676,color:#ede8d8
    class CP1,CP2,CP4,CP5,CP6,CP7,CP8,CP9 gate
    class REPAIR,REPAIR2 repair
    class IN,OUT io
```

> **Step 5a/5b 是整条管线中唯一的并行段** —— 质量打分与物理预审计互不依赖。
> **CP-8 通过后，Step 8→8.5→9 默认背靠背自动执行**，不询问使用者；仅当预置了 `00_input/html_opt_out` 才跳过 HTML 构建。

### 运行时架构

```mermaid
flowchart LR
    subgraph CLIENT["🖥 使用者"]
        UI["Vue 3 控制台<br/>:5180"]
    end

    subgraph BACKEND["⚙️ 后端 Express :3210"]
        API["REST API<br/>路由 / 鉴权 / 上传"]
        ORCH["诊断编排器<br/>ENGINES 分发表"]
        BUS["事件总线"]
        WS["WebSocket / SSE<br/>实时推送"]
        DB[("SQLite · WAL<br/>运行台账")]
    end

    subgraph ENGINES["🔌 14 个执行引擎"]
        E1["claude · Claude Code"]
        E2["omp · OMP Engine ★默认"]
        E3["codex / dsh / gemini<br/>opencode / copilot / …"]
        E4["mock · 进程内剧本引擎<br/>CI 与冒烟测试"]
    end

    subgraph RAG["📚 RAG 检索引擎 :8764"]
        VEC[("ChromaDB<br/>向量库")]
        SCORE["5 维打分"]
    end

    subgraph STORE["💾 资产"]
        ONTO[("本体资产库<br/>data/ontology_store")]
        RUNS[("诊断运行<br/>workspace/diagnostic-runs")]
        RES[("分析结果库<br/>analysis_results · 自动摘要")]
    end

    UI <-->|HTTP| API
    UI <-->|WS / SSE| WS
    API --> ORCH
    API <-->|结果索引 / 详情 / 分类| RES
    ORCH --> DB
    ORCH --> BUS
    BUS --> WS
    ORCH --> ENGINES
    ORCH -->|检索 / 打分 / 注入| RAG
    ORCH --> ONTO
    ORCH --> RUNS
    ORCH -->|完成钩子 · UPSERT| RES
    RAG -.->|不可用时自动降级<br/>parameter_to_physics + 网络检索| ORCH
    ONTO -.->|指纹命中则复用<br/>本体构建 15.6 分钟 → ≤0.5 分钟| ORCH

    classDef def fill:#2a1f0a,stroke:#e8a33d,color:#f4b65a
    class E2 def
```

### 一次真实诊断是如何推导出来的

以下数字全部来自仓库内**真实运行** `202609141845547_bench_tep_d01_ac_feed_ratio`（田纳西-伊士曼标准基准，A/C 进料配比扰动）：

| 步骤 | 发现 |
|:----:|------|
| 1️⃣ **数据探查** | 960 样本 × 52 通道；第 160 样本起 A 进料阀 `XMV_3` 由 **24.6% 阶跃至 74.8%** |
| 2️⃣ **统计验证** | A 进料流量 `XMEAS_1` 同步 **+204.8%**（0.2494 → 0.7601 kscmh，**18.7σ**）；`XMEAS_4` 混合进料 −5.9% |
| 3️⃣ **物理机理** | 轻组分气相负荷上升 → 定容系统 `PV=nRT` 压力抬升：反应器 **+6.5 kPa** / 分离器 **+6.3 kPa** / 汽提塔 **+6.7 kPa** |
| 4️⃣ **排除竞争假设** | 5 项竞争假设被排除（排除置信度 **90–92**）：进料温度、冷却水、搅拌、组分分析仪漂移、催化剂活性 |
| 5️⃣ **根因结论** | 进料配比重构型扰动 —— **`DETERMINED`**，置信度 **88/100（HIGH）** |
| 6️⃣ **审计链** | Judge 10 项准则 **93 分 PASS**（第 1 轮，无修复）· 物理终审计 **ENDORSED**，物理匹配评级 **10/10** |
| 7️⃣ **诚实边界** | 明确登记未决问题：`XMV_3` 动作的**受令性**需 DCS 设定史；stream 4 在线 A/C 组成缺失，+11.7% 供料比标注为 `derived` |

> 每一条结论都带**证据等级（L1–L7）**，推理链可逐行回溯到源数据。

<details>
<summary><b>⚠️ 展开：当数据不足以定论时，系统会怎么说？</b></summary>
<br/>

案例 `202609141511399_bench_skab_valve1_1`（SKAB 水循环试验台，闭环回路异常，n=1145 @ 1 Hz）：

- 流量工作点在窗口后半段发生真实离散迁移：主体电平 **32 → 31/30 L/min**，半段均值 −2.87%；
- 该迁移幅度是浮点噪声（±0.002）的 **500–1000 倍**（3 个数量级），确证为真实过程事件而非测量抖动；
- 关键物理判别：**流量降了，泵后压力没有跟着降**（0.05930 → 0.08962 bar，方向向上）。这个"Q↓ 且 P 平/升"的签名支持**管路阻力增大**，与**泵扬程衰退相反**；
- 但**阀门开度**与**泵占空/转速指令**这两个决定性通道**均未被测量**，因此"阻力增大（H1）"与"控制指令下调（H3）"在本数据内不可分离。

**系统的回答**：`COMPETING_SET{H1, H3}`，置信度 **65/100（MEDIUM）**。

这个 65 **不是保守，而是协议的硬上限** —— H1 的五因子评估曾达 **69 分**，正因与 H3 不可分离而被强制封顶至 65。
三个替代解释已被独立证据关闭，排除置信度分别为 **92 / 93 / 95**。

**最小判别集**：调取 SCADA/DCS 的**阀门开度反馈**或**泵占空指令日志**（任一即可）→ 竞争集立刻收敛为单一根因。

> 这是本系统与"看起来很聪明的 AI"最本质的区别：它宁愿说"我还不知道"，也不愿给你一个编造的答案。

</details>

### 📊 当前基准成绩（2026-09-18 复跑）

由上述四步流水线复跑得出；每个数字都从磁盘产物重新推导
（`results/benchmark/metrics.json`，报告：`results/benchmark/benchmark_report_en.md`）。

| 指标 | 结果 |
|------|------|
| 场景 | **12** — 9 故障 + 3 无异常对照（TEP · SKAB · IndPenSim） |
| 管线收尾 | **12/12 `PASS`** · 复现门禁 **`REPRODUCIBLE`** |
| Top-1 精确根因 | **4/9**（44.4%，Wilson 95% CI 18.9–73.3） |
| Top-k（机理族级） | **9/9** — 每个故障场景都命中正确机理族 |
| 置信校准 | 8/9 · **零过度自信**判定 |
| 对照组（无故障） | **3/3 通过 —— 零误报** |
| 平均 Rubric（R1–R7，产物推导） | **94.6 / 100** |
| 套件确定性 | 45 次基线运行 · 确定性分支逐字节一致 |

> 诚实解读：Top-1 44.4% 指九个故障场景中有四个锁定了*唯一*故障；其余五个命名了正确机理族，
> 但报告 `COMPETING_SET` 并按协议封顶置信度，而不是猜一个最像的答案 —— 这是设计行为，
> 对照组的零误报才是我们保护得最重的数字。

---

## 🧪 诊断基准 —— 12 场景 · 四步测试流水线

基准评测的对象是**一次完整的诊断 run**，而非逐样本标签：12 个场景（9 故障 + 3 无异常对照），
取自 TEP / SKAB / IndPenSim，由独立评分器读取管线真实产物、对照隔离存放的标准答案打分。

```bash
node scripts/benchmark/run-benchmark-pipeline.mjs            # 四步串联
node scripts/benchmark/run-benchmark-pipeline.mjs --step 3   # 单步（1|2|3|4）
```

| 步骤 | 执行内容 | 产出 |
|:--|:--|:--|
| **1** 管线诊断 | 对每个场景真实执行 `industrial-analysis-auto` Step 2-9 → 对照真值评分 → 复现门禁 | 12/12 finalize `PASS`，门禁 `REPRODUCIBLE` |
| **2** LLM 复现基线 | 对**同一批数据**执行 Nuxt 复刻套件（经典 PCA / FaultExplainer 协议 / 同模型裸 LLM）+ 字节级确定性比对 | 45 项运行，确定性臂逐字节一致 |
| **3** 随机复测 | **均匀随机**抽取一个场景（记录 seed）复跑，再做结构化机理签名一致性审计 | 时代内判定一致，`divergent = 0` |
| **4** 英文报告 | 全部数字读自磁盘产物的 benchmark 标准 Markdown + HTML | `results/benchmark/benchmark_report_en.{md,html}` |

阶段不完整时以非零退出码结束并打印明确的 **EXECUTION CONTRACT**，列出 agent 还需执行什么 ——
脚本只做校验与评分，绝不代写管线产物。复测场景不允许自选：`select-retest-case.mjs` 记录
RNG seed、均匀抽样值与命中索引，抽签既可验证又可精确复现。

- Agent 运行手册： [`docs/benchmark/benchmark-pipeline-runbook.md`](docs/benchmark/benchmark-pipeline-runbook.md)
- 设计 / 执行规程 / 复现手册： [`docs/benchmark/`](docs/benchmark/)
- benchmark 标准报告（英文）： `results/benchmark/benchmark_report_en.md`

---

## 🧩 技能与智能体

### 29 个标准化技能

`.claude/skills/<name>/` 是**唯一技能源**（OMP 经 `claude` provider 以优先级 80 发现，同时服务原生 Claude Code 发现机制），`scripts/` `schemas/` `references/` `resources/` `templates/` 全部内聚于此。

<details>
<summary><b>展开完整技能清单</b></summary>

| 技能 | 归属智能体 | 核心产物 | 质量门 |
|------|-----------|---------|:------:|
| `industrial-analysis-auto` | main-agent | 全自动编排器 | 全部 CP |
| `industrial-data-preprocessor` | — | 多格式自适应预处理 | — |
| `industrial-ontology-builder` | context-builder | `ontology.json` · RAG 深度理解 | CP-2, CP-3 |
| `industrial-data-processor` | data-processor | `data_analysis_conclusion.json` · 9+ PNG | CP-4 |
| `industrial-diagnostician` | diagnostician | 4 份诊断 JSON（diagnosis/evidence/confidence/reasoning_chain） | CP-5 |
| `industrial-judge` | judge | `judge_feedback.json`（10 项准则评分） | CP-6 |
| `industrial-physical-auditor` | report-reviewer | `optimizer.md`（双模式审计） | CP-6, CP-8 |
| `industrial-reporter` | reporter | `report.md` · `run_summary.json` | CP-7 |
| `industrial-html-visualizer` | html-visualizer | `diagnostic-report.html`（ECharts + Three.js） | CP-9 |
| `industrial-html-reviewer` | html-reviewer | `html_review.json` | — |
| `industrial-physics-bridge` | physics-bridge | 物理-数据桥接 | — |
| `industrial-deep-analysis` | deep-analyst | E1–E4 全覆盖矩阵 | — |
| `industrial-analysis-enhance-auto` | enhance-orchestrator | E0-E8 增强管线编排 | — |
| `industrial-enhanced-html-visualizer` | enhanced-visualizer | 增强版 HTML | — |
| `industrial-enhanced-html-reviewer` | enhanced-html-reviewer | 增强版 HTML 评审 | — |
| `industrial-doe-analyzer` | doe-analyst | DOE / 观测数据分析 + `recommendations.json` | — |
| `industrial-doe-orchestrator` | — | DOE 分析顺序与门禁（prepare → brief → plan → analyzer → consistency → next design） | — |
| `industrial-line-stability-report` | — | 稳定性评分/等级 + 中文 HTML/MD 报告 | — |
| `industrial-sentinel` | — | 值守 / 快筛 `alert.json` + 快筛 HTML | — |
| `industrial-tuning-memory` | — | 调优经验 / 动作归因 `recommendation.json` | — |
| `industrial-optimizer-loop` | optimizer-pilot | 寻优战役状态 + 下一轮设计（绝不下发参数） | — |
| `rag-knowledge-builder` | — | 领域知识图谱 | — |
| `diagnostic-html-visualizer` | — | HTML 设计系统 | — |
| `industrial-improvement-advisor` | improvement-advisor | 三级 A/B/C 改善建议 + 处方 + 中文 HTML（三重门证据，绝不派参） | — |
| `industrial-auto-router` | — | Auto 模式分发 skill：问题 + 数据画像确定性路由 → `auto_route_decision.json`，再按选中 specialist skill 协议执行 | auto-router 门禁 |
| `industrial-watch-dispatch` | — | 值守薄契约：协议 W（无人值守快筛）+ 协议 D（派单复诊），禁 Ask；路由由后端确定性规则负责 | — |
| `industrial-hetero-preprocessor` | — | E-1H 异构数据预处理阶段 | — |
| `industrial-case-recall` | — | 历史案例回溯：每次完成的分析压成案例卡入产线案例库；写报告前检索相近的历史分析，并给出每个问题的再现时间线（孤例 / 再现 / 反复出现），产出逐字追加的报告章节 | 宿主门禁 |
| `darwin-skill` | — | 技能适应度演化评估 | — |

</details>

### 17 个专职智能体

| 智能体 | 角色人设 | 核心产出 |
|--------|---------|---------|
| `context-builder` | 王教授 · 失效分析 | 本体 + 物理原理 |
| `data-processor` | 张工 · 工艺分析 | 统计 + 图表 + 交接件 |
| `vlm-visual-analyzer` | 孙师傅 · 视觉检验 | 图表视觉证据（唯一使用 `model: vision`） |
| `diagnostician` | 刘总工 · 根因诊断 | 竞争假设 + 推理链 |
| `judge` | 陈主任 · 质量审计 | 10 项准则评分门 |
| `report-reviewer` | 孙审计师 · 物理审计 | 物理真值审计 |
| `reporter` | 周工 · 技术报告 | 金字塔结构报告 |
| `html-visualizer` | 林工 · HMI 可视化 | ECharts + Three.js |
| `html-reviewer` | 赵评审 · 页面评审 | HTML 可用性评审 |
| `deep-analyst` | 深度分析引擎 | E1–E4 覆盖 + 条件 + 权衡 |
| `physics-bridge` | 物理机理桥 | 五重物理验证 + 机理链 |
| `enhance-orchestrator` | 增强管线编排 | 全自动 E0-E8 增强 |
| `enhanced-visualizer` | 增强版前端 | 增强 ECharts HTML |
| `enhanced-html-reviewer` | 增强版评审 | 增强 HTML 评审 |
| `doe-analyst` | 秦工 · 试验设计与工艺数据分析 | 确定性效应/相关性/稳定性分析 + 下游建议契约 |
| `optimizer-pilot` | 骆工 · 小试闭环寻优驾驶员 | 战役轮次解读 + 中文寻优报告（数字仅来自脚本） |
| `improvement-advisor` | 顾工 · 改善指导顾问 | 分级 A/B/C 改善动作 + 处方 + 中文 HTML（三重证据，仅解释） |

> 九种分析意图（含 Auto 自动路由）都以真实 agent run 调度；上述专项 skill 是独立分析能力，**不是** 9 步管线的阶段。

---

## ✅ 9 道质量门

| CP | 位置 | 校验内容 | 不通过时 |
|:--:|:----:|----------|:--------:|
| **1** | 1→2 | `input_manifest` + `user_context` 存在 | 退回 Step 0 |
| **2** | 2→2.5 | `ontology.json` ≥ 1KB 且 schema 校验通过 | 重跑本体构建 |
| **3** | 2.5→3 | `clarification_status: AUTO_RESOLVED` | 引导澄清 |
| **4** | 3→4 | `data_analysis_conclusion.json` + 图表 > 0 | 重跑数据处理 |
| **5** | 4→5 | 4 份诊断 JSON 全部通过 schema | 重跑诊断（≤3 次） |
| **6** | 5→6 | Judge ≥ 90 且预审计无 FATAL | 修复回路（三选优） |
| **7** | 6→7 | `report.md` + `run_summary.json` | 重跑报告 |
| **8** | 7→8 | `optimizer.md` 含 `ENDORSED` | 审计修复回路 |
| **9** | 8→8.5 | HTML ≥ 5KB 且评审 verdict=pass | 重跑可视化 |

---

## 🔬 证据分级体系

| 等级 | 来源 | 置信权重 |
|:----:|------|:--------:|
| **L1** | 直接测量值 | 🟢 最高 |
| **L2** | 使用者文档（SOP / 手册） | 🟢 高 |
| **L3** | 统计分析（含验证报告） | 🟡 中高 |
| **L4** | 图表视觉证据（VLM） | 🟡 中 |
| **L5** | 领域知识 / 工艺逻辑 | 🟡 中 |
| **L6** | 外部网络资料 | 🔴 低 |
| **L7** | 无支撑假设 | ⚫ 最低 |

> **铁律：结论的可信度由其最低证据等级决定。** 一条 L4 图表观察无法支撑一个 L1 级别的断言。

### 反虚假关联统计管线

| 版本 | 检测能力 | 方法 |
|:----:|---------|------|
| **v6.4** | 滞后补偿 CCF | 互相关寻找最优滞后，避免同步假象 |
| **v6.5** | 稳态过滤 | 三算法融合识别稳态 / 过渡 / 启停段 |
| **v6.6** | 批次完整性 | `batch_id` 唯一性校验，防止跨批次混淆 |
| **v6.7** | 留一法杠杆检验 | 任何 \|r\| ≥ 0.3 必须通过留一法 |

**四项反臆测条件**（缺一不可）：时序在先 + 统计显著 + 物理机理 + 无矛盾。

**置信度封顶规则**：`COMPETING_SET` 不可分辨 ≤ 65；震荡场景 ≤ 50。

---

## 🔌 API 参考

所有 API 由 Express 后端（`:3210`）提供，前端经 Vite `/api` 代理调用。

<details>
<summary><b>健康检查</b></summary>

```http
GET /api/health
```

```json
{
  "status": "ok",
  "timestamp": "2026-09-15T04:09:32.258Z",
  "uptime": 841.89,
  "memory": { "rss": "66MB", "heapUsed": "13MB", "heapTotal": "16MB" },
  "checks": { "database": { "status": "ok" }, "activeRuns": 0 }
}
```

</details>

### 核心端点

| 分类 | 端点 | 方法 | 用途 |
|------|------|:----:|------|
| **文件** | `/api/files/data` | GET | 列出数据文件 |
| | `/api/files/data/folder` | POST | 创建目录 |
| | `/api/files/data/file/:path` | GET | 读取文件内容 |
| | `/api/files/workspace` | GET | 列出诊断运行 |
| | `/api/files/workspace/report/:name` | GET | 获取诊断报告 |
| **诊断** | `/api/diagnosis/start` | POST | 新建诊断（`harness` / `ontologyMode` / `enhancement` 可选） |
| | `/api/diagnosis/execute/:runId` | POST | 执行诊断 |
| | `/api/diagnosis/status/:runId` | GET | 查询运行状态 |
| | `/api/diagnosis/snapshot/:runId?events_limit=N` | GET | 有界事件快照：最新 N 条（默认 2000，上限 10000）+ `events_total` / `events_truncated` |
| | `/api/diagnosis/stop/:runId` | POST | 停止运行 |
| | `/api/diagnosis/list` | GET | 列出全部运行 |
| | `/api/diagnosis/stream/:runId` | GET | SSE 事件流 |
| | `/api/diagnosis/enhance/:runId` | POST | **一键深增强（E0-E8）** |
| **本体资产** | `/api/ontology/assets` | GET | 本体资产库注册表（场景 / 版本 / 指纹） |
| | `/api/ontology/assets/:scene/:version` | GET | 读取指定本体资产 |
| | `/api/ontology/assets/:scene/:version/graph` | GET | 本体图谱投影 |
| **对话** | `/api/diagnosis/chat/:runId` | POST | 继续运行：200 `mode=session|rebuild`；仅 run 不存在才 404；409 `CHAT_TURN_BUSY` / `RESUME_UNSUPPORTED` |
| | `/api/diagnosis/session-map/:runId` | GET | run ↔ session 审计（`resumable`、`harness_matches_session`） |
| | `/api/diagnosis/hitl/:hitlId` | POST | 人工审批 |
| | `/api/chat/start` | POST | 新建会话（`harness` 可选） |
| | `/api/chat/stream/:chatId` | GET | SSE 会话流 |
| **执行引擎** | `/api/harness` | GET | 引擎注册表（14 个） |
| | `/api/harness/availability` | GET | 引擎可用性、默认引擎、最近 `provider_error` |
| **分析结果库** | `/api/results` | GET | 扁平结果索引（`q/intent/category_id/tag/scene/harness/min_score/sort/limit/offset/brief`） |
| | `/api/results/:resultId` | GET | 详情：`summary_json`（可溯源关键数字）、元信息、`report_md`、HTML/工件 URL |
| | `/api/results/:resultId` | PATCH | 编辑用户字段：`description` / `tags` / `title` / `category_id`（summary 只读） |
| | `/api/results/categories` | GET/POST | 分类列表（各带调用方口径 result_count）· 创建（重名 409） |
| | `/api/results/categories/:id` | PATCH/DELETE | 重命名 · 删除（清引用，绝不删结果） |
| | `/api/results/categories/:id/results` | GET | **分类描述视图**——该分类下每条结果的 description |

### 外部集成 API（`/api/external/v1`）

| 端点 | 方法 | 用途 |
|---|:--:|---|
| `/capabilities` | GET | 9 种意图 + 14 引擎（含 `session_resume` / `supported_intents` / `results_index`） |
| `/analyze` | POST | 发起分析（harness + intent）→ `task_id` / `run_id` |
| `/analyze/:runId` | GET | 统一结果：状态、score/verdict、工件清单、MD + HTML |
| `/chat` | POST | 继续运行（`mode: session` 或 `rebuild`） |
| `/tasks/:taskId/result` | GET | 终态结果快照 |
| `/results` | GET | 分析结果库——扁平摘要索引（`q/intent/tag/scene/harness/min_score/sort/limit/offset/brief`），完成即自动生成摘要，`display_text = description ‖ summary` |
| `/results/:resultId` | GET | 完整详情：`summary_json`（关键数字 + 可溯源 sources）、metadata（报告/工件/指纹）、`report_md` 全文、HTML 文件 URL |
| `/results/:resultId` | PATCH | 仅编辑用户字段：`description` / `tags` / `title` / `category_id`（summary 只读） |
| `/results/categories` | GET/POST | 分类列表（各带调用方口径的 result_count）· 创建（`name`，重名 409） |
| `/results/categories/:id` | PATCH/DELETE | 重命名 · 删除（清空结果引用，绝不删结果） |
| `/results/categories/:id/results` | GET | 分类描述视图——该分类下每条结果的 `description`（未编辑回落 display_text） |

### WebSocket 实时推送

```
ws://localhost:3210/ws
```

实时推送运行进度、日志与事件。服务端每 30s 发送 `{type:"ping"}`；客户端必须在 60s 内回 `{type:"pong"}`，否则连接被终止。订阅使用 `{type:"subscribe_run", runId}`。快照事件与 REST 一样是有界窗口。

---

## 🔧 配置

配置优先级：`环境变量` > `config/local.yaml` > `config/default.yaml`

<details>
<summary><b>📄 config/default.yaml 关键配置</b></summary>

```yaml
server:
  port: 3210                       # 后端端口
  body_limit: "10mb"

frontend:
  port: 5180                       # 前端端口
  backend_url: "http://localhost:3210"
  ws_url: "ws://localhost:3210"

database:
  path: "data/diagnostic.db"
  journal_mode: "WAL"              # WAL 模式提升并发

claude:
  model: "claude-opus-4-7"         # 核心模型
  max_turns: 200                   # 单次诊断最大轮次
  timeout_minutes: 120

diagnosis:
  default_language: "zh"           # zh | en
  interaction_mode: "auto"         # auto | interactive | minimal
  chat_turn_idle_timeout_minutes: 10   # 聊天回合静默超时：终止回合、保留会话

data:
  upload:
    max_file_size_mb: 500          # per-file limit
    max_files: 50
  retention_days: 90               # 过期 run 工作区清理
  purge_deleted_after_days: 30     # 软删 run 彻底清理
  event_stream_max_rows_per_run: 20000   # 每 run 事件日志上限（0 关闭）

pipeline:
  max_judge_repair: 3              # Judge 修复次数上限
  max_reviewer_cycles: 2           # 审计轮次上限
  global_rediagnosis_cap: 5        # 全局重诊上限
```

</details>

### 环境变量覆盖

| 变量 | 映射到配置 | 说明 |
|------|-----------|------|
| `SERVER_PORT` | `server.port` | 后端端口 |
| `CLAUDE_MODEL` | `claude.model` | Claude 模型 ID |
| `DATA_DIR` | `data.dir` | 数据目录 |
| `DIAGNOSIS_DEFAULT_LANGUAGE` | `diagnosis.default_language` | 输出语言 |
| `DIAGNOSIS_INTERACTION_MODE` | `diagnosis.interaction_mode` | 交互模式 |
| `ANTHROPIC_API_KEY` | — | Claude API 密钥 |
| `DEEPSEEK_API_KEY` | — | DeepSeek Harness 引擎密钥 |

### 交互模式

| 模式 | 行为 | 适用 |
|------|------|------|
| `auto` | 全自动，零干预 | 批量分析、生产环境 |
| `interactive` | 关键决策点等待确认 | 精细控制、研究分析 |
| `minimal` | 仅保留必要提问 | 快速验证 |

---

## 🐳 Docker 部署

```bash
docker compose up -d          # 构建并后台启动
docker compose logs -f        # 查看日志
docker compose down           # 停止
```

<details>
<summary><b>数据持久化与多架构支持</b></summary>

```yaml
volumes:
  - ./data:/app/data                                # 数据文件
  - ./workspace:/app/workspace                      # 诊断输出
  - ./config/local.yaml:/app/config/local.yaml:ro   # 本地配置
```

| 架构 | 状态 | 说明 |
|------|:----:|------|
| `linux/amd64` | ✅ | 标准 x86_64 服务器 |
| `linux/arm64` | ✅ | Apple Silicon / ARM 服务器 |
| `windows/amd64` | ✅ | WSL2 环境 |

> Dockerfile 基于 `node:22-alpine`，采用多阶段构建以压缩镜像体积。

</details>

---

## 🗂 项目结构

```text
industrial-deep-diagnostic/
├── commands/                       # CLI 与服务管理
│   ├── cli.mjs                    # 统一 CLI 入口（ind-diag）
│   ├── service-manager.mjs        # 服务生命周期管理
│   └── cross-platform.mjs         # 跨平台工具库
│
├── app/
│   ├── backend/                   # Express 后端（:3210）
│   │   └── src/
│   │       ├── index.mjs          # 服务入口
│   │       ├── routes/            # REST 路由
│   │       ├── services/          # 业务逻辑（含 ENGINES 分发表）
│   │       ├── harness/           # HARNESS_DEFS：12 个引擎 + registry 中 claude/omp = 14
│   │       ├── engine/            # 诊断引擎
│   │       ├── transport/         # WebSocket
│   │       └── db/                # SQLite（WAL）
│   │
│   └── frontend/                  # Vue 3 + Vite 前端（:5180）
│       └── src/
│           ├── App.vue            # 主视图
│           ├── styles/global.css  # 设计系统（Precision Instrument）
│           ├── components/        # UI 组件
│           ├── i18n/              # 中英双语
│           └── stores/            # 状态管理
│
├── .claude/skills/                # 29 个技能实现（唯一技能源）
│   ├── industrial-analysis-auto/  # 全自动编排器
│   ├── industrial-data-processor/ # 统计分析
│   ├── industrial-diagnostician/  # 竞争假设诊断
│   └── ...                        # scripts / schemas / resources
│
├── .omp/agents/                   # 17 个 OMP 智能体定义
│   ├── context-builder.md
│   ├── diagnostician.md
│   └── ...
│
├── rag-retrieval-engine/          # RAG 检索微服务（:8764）
│   ├── server.py                  # FastAPI 入口
│   └── engine/                    # 检索 / 打分 / 注入引擎
│
├── config/                        # default.yaml · loader.mjs · local.yaml
├── data/                          # 样本数据 · 本体资产库
├── workspace/diagnostic-runs/     # 诊断运行产物
├── scripts/                       # 仓库级工具（截图 / 设计系统扫描）
├── docs/                          # 文档 · 架构图 · 截图
├── Dockerfile · docker-compose.yml
└── package.json
```

### 单次诊断的输出结构

```text
workspace/diagnostic-runs/<时间戳>_<场景名>/
├── 00_input/          # 输入数据 + 使用者上下文
├── 01_ontology/       # 领域本体（含 RAG 深度理解）
├── 02_processed/      # 清洗 / 校验 / 特征 / 异常报告
├── 03_figures/        # 可视化图表 + VLM 分析
├── 04_diagnostics/    # 诊断 / 证据 / 置信度 / 推理链
├── 05_review/         # Judge 评审 + HTML 评审
├── report.md          # 最终中文报告
├── diagnostic-report.html
├── optimizer.md       # 物理审计结论（ENDORSED / CONDITIONAL / REJECTED）
└── .pipeline_events.jsonl   # 管线事件日志（执行证明）
```

> **执行证明**：一次运行只有在其 `.pipeline_events.jsonl` 通过 `pipeline-log-check.mjs` 校验后，才被认定为"完整执行"。

---

## 🐛 故障排查

<details>
<summary><b>❌ "ind-diag: command not found"</b></summary>

```bash
npm run setup                  # 自动（重新）注册全局指令
npm link                       # 或手动注册
node commands/cli.mjs status   # 或不经注册直接用完整路径
```

</details>

<details>
<summary><b>❌ 端口被占用（EADDRINUSE :3210 / :5180 / :8764）</b></summary>

```powershell
# Windows
netstat -ano | findstr :3210
taskkill /F /PID <PID>
```

```bash
# Linux / macOS
lsof -ti :3210 | xargs kill -9
```

</details>

<details>
<summary><b>❌ 命令卡住 / 报 "FATAL: Service manager timeout"</b></summary>

原因：使用了前台模式（省略 `--detach`）。服务可能已启动（用 `ind-diag status` 确认），但 CLI 在前台等待超时。

```bash
ind-diag stop --all
ind-diag start --all --detach
```

</details>

<details>
<summary><b>❌ RAG 引擎启动失败（Python / venv）</b></summary>

```bash
python --version                      # 确认 ≥ 3.10
uv --version || pip --version         # 二者有一即可
# 网络慢时改用镜像
export UV_INDEX_URL=https://mirrors.tuna.tsinghua.edu.cn/pypi/web/simple
uv sync --directory rag-retrieval-engine
ind-diag restart --all --detach
```

仍失败则查看日志：`.runtime/rag.log`

</details>

<details>
<summary><b>❌ 服务正常但无法发起诊断</b></summary>

诊断管线由执行引擎驱动，需所选引擎的 CLI 已登录：

```bash
claude --version              # 或 omp --version / codex --version
cp .env.example .env          # 然后填入对应的 API Key
```

也可在侧栏切换到一个已安装的引擎（未安装的引擎会灰化并标注"未安装"）。

</details>

<details>
<summary><b>❌ 前端页面空白</b></summary>

```bash
curl http://localhost:3210/api/health     # 确认后端在跑
cd app/frontend && npx vite build         # 重新构建
rm -rf app/frontend/node_modules/.vite    # 清 Vite 缓存
```

</details>

<details>
<summary><b>❌ 没有产出报告 / 管线卡住</b></summary>

```bash
cat workspace/diagnostic-runs/<run>/.pipeline_events.jsonl      # 查看事件日志
node .claude/skills/industrial-analysis-auto/scripts/pipeline-log-check.mjs \
  workspace/diagnostic-runs/<run>                               # 校验管线完整性
ls -la workspace/diagnostic-runs/<run>/                         # 检查各步产物
```

</details>

<details>
<summary><b>❌ 聊天回复为空、日志里出现 provider</b></summary>

引擎的 LLM provider 拒绝了该回合（配额 / 429 / 鉴权）。现在会被分类：
`GET /api/harness/availability` 暴露每个引擎的 `provider_error`，事件流里的 `system:notice` 带
`provider_error=provider_quota|provider_rate_limit|provider_auth|provider_unavailable`。
充值或更换 provider key 即可；会话仍可恢复。

</details>

<details>
<summary><b>❌ 很大的 run 看起来被截断或打开很慢</b></summary>

快照是**有意有界**的：`GET /api/diagnosis/snapshot/:runId?events_limit=N` 只返回最新 N 条
（默认 2,000，上限 10,000），并带 `events_total` / `events_truncated`。截断时运行头显示
`已显示/总数`。完整事件仍保存在 `diagnosis_event_stream`，由
`data.event_stream_max_rows_per_run`（默认 20,000）限制每 run 行数；报告/HTML 工件永不截断。

</details>

---

## 🧪 用验证说话，不用形容词

每一项发布级主张都对应一个可重复执行的检查，而不是一段措辞。

| 验证 | 范围 | 结果 | 证据 |
|------|------|------|------|
| 后端测试套件 | 路由 · 服务 · 引擎适配器 · HTTP e2e（fake CLI / fake ACP / codex app-server）——含租户隔离、CSRF/CORS、限流、迁移框架 | **434/434 通过** | `app/backend npm test` |
| Skill 测试套件 | 稳定性报告 181 · 哨兵 183 · 改善建议 52（含篡改密封门禁）· DOE 分析器 199 · 调优经验库 169 | **784/784 通过** | 各 skill `uv run … tests/run_tests.py` |
| Skill 管线实测验收 · 2026-11-19 | 7 个 skill 的 8 个真实数据场景——稳定性 folder 档案 86.2/A · 哨兵 22 告警+第二拍风暴压制 · DOE 观察性 B 与设计型 A · 建议经物理门处方后 B · 闭环归因+收敛 verified · 深诊断 9 步 DETERMINED（Judge 91, ENDORSED）——外加 7 意图 API 全生命周期 33 项验收（两步制、chat 语义、越权 404、CSRF、限流 429） | **全部通过** | [`workspace/skill-pipeline-demo-20261119/integration_report.html`](workspace/skill-pipeline-demo-20261119/integration_report.html) |
| Skill 设计静态审计 | 25 skills / 17 agents · frontmatter · 协议引用 · JSON Schema · 脚本路径 | **0 failures** | `node scripts/audit/skill-design.mjs` |
| API 契约（只读） | harness · capabilities · history · 有界快照 · 报告/资产 · 鉴权/404 | **22/22 通过** | `node scripts/e2e/api-contract-final.mjs` |
| 结果库 API | 索引过滤/brief/分页 · 详情（summary_json/sources/report_md）· PATCH 规则 · capabilities | **37/37 通过** | `node scripts/e2e/results-api-acceptance.mjs --base http://127.0.0.1:3210` |
| 结果库 UI | 原生输入全流程：结果库页 · 搜索 · 详情抽屉 · 描述/标签 PATCH · 分类指派与筛选 · 报告打开 · History 摘要卡 | **19/19 通过** | `node scripts/e2e/results-ui-check.mjs --api http://127.0.0.1:3210 --web http://127.0.0.1:5180` |
| 结果库需求级验收 | R1 分类管理（API CRUD + 按分类描述视图）· R2 全部结果有可读描述 · R3 按 id 取元信息 · R4 报告全文可读 | **42/42 通过** | `node scripts/e2e/results-requirements-check.mjs --base http://127.0.0.1:3210` |
| AWS 集成（结果库） | `idd_` API Token 全链路：索引 → 按 run id 取详情 → **直读** report.md / 全部 HTML / 全部工件 JSON（6 意图 35 个文件）→ 关键数字回溯工件字段 | **87/87 通过** | `node scripts/e2e/results-aws-integration.mjs --base http://127.0.0.1:3210` |
| UI 渲染审计 | 原生登录 → History → 运行 → 报告 MD/HTML · console/网络 · 1440/1280 | **20/20 通过** | `node scripts/e2e/ui-visual-audit.mjs` |
| 大 run 窗口 | 5,001 事件夹具：226 KB / 11 ms（全量 11.5 MB） | **通过** | `node scripts/e2e/ui-large-run-probe.mjs` |
| 优雅退出 | 真实 OMP 子进程被 `shutdownAllEngines` 终止 | **通过** | `node scripts/e2e/graceful-shutdown-check.mjs` |
| 端到端验收 | 28 项 UI 驱动检查：认证 · 数据 · 诊断 · 聊天 · 报告 · 本体 · 历史 · 引擎 · API 面 | **28/28 通过** | [`paper/workbench/e2e-acceptance-report-20260919.md`](paper/workbench/e2e-acceptance-report-20260919.md) |
| 真实场景多 Harness | 20 轮真实工业数据诊断（mock / claude / codex / omp）+ claude / codex / omp / mock 四引擎真实对话 | 首轮 11/20 终态通过；真实 AI 轮均验证到管线阶段产物 | [`paper/workbench/real-scenario-test-report-20260919.md`](paper/workbench/real-scenario-test-report-20260919.md) |
| 基准复跑 | 12 场景 · 四步流水线 | 12/12 · REPRODUCIBLE · rubric 94.6 | `results/benchmark/` |

> 真实场景报告同样记录了*失败*的部分（两次引擎侧协议漂移、一次缺失 API key），
> 以及 codex 0.155 app-server 漂移的定位与修复过程 —— 失败是记录的一部分，不是脚注。

---

## 🤝 贡献

### 开发流程

1. Fork 本仓库
2. 创建特性分支：`git checkout -b feat/my-feature`
3. 提交改动（遵循 Conventional Commits）
4. 推送并开启 Pull Request

### 提交约定

```text
feat:     新功能        fix:      缺陷修复
docs:     文档          refactor: 重构
test:     测试          chore:    构建/工具
style:    格式          perf:     性能
```

### 扩展诊断管线（新增技能）

1. 在 `.claude/skills/<name>/SKILL.md` 定义技能入口（脚本 + Schema + 协议）
2. 在 `.omp/agents/<name>.md` 定义智能体（OMP 契约：name + description + tools + model）
3. 在 `industrial-analysis-auto/SKILL.md` 注册步骤
4. 在 `.claude/shared/schemas/` 添加对应 JSON Schema
5. **修改 `.claude/skills/` 后必须执行 `node scripts/sync-harness-skills.mjs`** 同步镜像目录（`--check` 为漂移守卫，漂移时退出码 1）

### 前端设计系统

前端遵循 `app/frontend/src/styles/global.css` 中的「精密仪器」设计系统（暖铁灰 + 磷光琥珀单一强调色）。新增组件**必须**使用设计令牌，禁止硬编码色值：

```bash
python scripts/scan-design-tokens.py        # 扫描越界色值，当前为 0
python scripts/scan-design-tokens.py --fail-on-cool   # CI 守卫（越界即退出 1）
```

---

## 📜 许可证

[MIT](LICENSE) © kingdol666

---

<div align="center">

<sub><b>Industrial Deep Diagnostic</b> · 为工业 AI 社区构建</sub><br/>
<sub>如果这个项目对你有帮助，欢迎点一个 ⭐ Star</sub><br/><br/>
<a href="README.md">English</a> · <b>简体中文</b>

</div>
