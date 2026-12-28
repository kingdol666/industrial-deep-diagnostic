# System Overview

## 系统分层

当前项目由 4 个主要层次组成：

1. **Application Layer**
   - `app/backend/`
   - `app/frontend/`
   - `commands/`
   - `config/`

2. **Skill Layer**
   - `.claude/skills/`（29 个 skill，唯一权威源；`industrial-analysis-auto` 为管线编排入口，`industrial-auto-router` 为 Auto 模式分发入口，`industrial-case-recall` 为所有分析 skill 写报告前必跑的历史案例回溯）
   - `.agents/skills/`、`.hermes/skills/` — 由 `scripts/sync-harness-skills.mjs` 生成的镜像，禁止手改

3. **Knowledge Service Layer**
   - `rag-retrieval-engine/`

4. **Data & Artifact Layer**
   - `data/`
   - `workspace/`
   - `runs/`

## 核心协作关系

```text
WebUI / CLI
   -> backend orchestration
   -> industrial-deep-diagnostic skill
      -> rag-knowledge-builder skill
         -> rag-retrieval-engine
```

## 设计原则

- 应用层负责交互与运行管理
- Skill 层负责智能工作流与结构化产物
- RAG 服务层负责知识检索基础设施
- 数据与产物层负责输入数据、运行日志与结果沉淀
