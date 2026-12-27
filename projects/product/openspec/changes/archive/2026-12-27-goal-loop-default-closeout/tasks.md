# Implementation Tasks

## 1. 规则、技能、契约与提示词

- [x] 1.1 更新 `projects/product/services/buildr/resources/runtime/assistant/goal-closeout.md` 与 `task-closeout.md`，确立默认推进至安全交付并收尾、明确停止例外与已推送临时任务分支的安全清理口径。
- [x] 1.2 同步更新 `projects/product/services/buildr/resources/workspace/AGENTS.md`、工作空间根 `AGENTS.md`、`projects/product/services/buildr/resources/workspace/skills/buildr/task-finish/SKILL.md`、`git-operations/SKILL.md` 及两份契约（`task-finish/v1.md`、`git-operations/v1.md`）。
- [x] 1.3 更新 `projects/product/services/buildr/src/modules/workbench/application/assistant-goal-loop.ts` 的复核规则说明与 `assistant-planner.ts` 的引用背景说明。

## 2. 引用解耦与目标页签精简

- [x] 2.1 修改 `projects/product/services/buildr-web/src/features/workbench/assistant/GoalPanel.tsx`，移除「进行中」筛选页签，保留「活跃 / 需我处理 / 待办 / 已完成」。
- [x] 2.2 修改 `projects/product/services/buildr-web/src/features/workbench/assistant/AssistantSurface.tsx`，点击「引用」不再拉取或绑定 `event.goal`，仅保留 `reply` 背景与清空隐式目标。
- [x] 2.3 修改 `projects/product/services/buildr/src/modules/workbench/persistence/assistant-store.ts`，移除引用消息校验中的 `original.goal === input.goal` 约束，保留存在性与非 `notice` 校验。

## 3. 知识文档与测试

- [x] 3.1 同步更新 `projects/product/knowledge/docs/architecture/task-system.md` 与 `projects/product/knowledge/code-map/harness-products.md` 中的收尾与远端任务分支说明。
- [x] 3.2 更新并补充 `assistant-closeout-rules.test.ts`、`assistant.test.ts`（含引用已归档/其他目标消息不绑定目标且交由决策会话处理）及 `buildr-web` 对应测试。
- [x] 3.3 运行 `openspec validate goal-loop-default-closeout --strict`、`buildr openspec convergence preflight`、相关单测/集成测试与 `buildr-web` 构建/类型检查。
