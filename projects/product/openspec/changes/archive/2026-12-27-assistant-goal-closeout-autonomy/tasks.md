## 1. 随包内置收尾规则资源与加载器

- [x] 1.1 在 `projects/product/services/buildr/resources/runtime/assistant/` 创建 `goal-closeout.md` 与 `task-closeout.md`，明确目标级决策指引、混合指令接续、任务收尾优先级及硬边界，并确认路径处于 `resources/manifest.yml` 与 `package.json` 已声明的 `resources/runtime/` 范围内。
- [x] 1.2 新增 `src/modules/workbench/application/assistant-rules.ts`，通过 `resolveProductResource` 加载两份规则文件并在缺失或为空时显式报错；在 `assistant-dispatch-prompt.ts` 中改用加载的内置任务收尾规则替代硬编码 `FINISH_BOUNDARY_NOTE`。

## 2. 共享目标生命周期启动能力与复核出口

- [x] 2.1 新增 `src/modules/workbench/application/assistant-lifecycle.ts`，抽离并统一 `startGoalLifecycle`（支持可选 `finishTasks` 选择与既有默认回退、归档模式禁止派发工程轮次、统一作用域/状态/版本/无并发安全校验）。
- [x] 2.2 更新 `assistant-planner.ts` 接入 `assistant-rules.ts` 与 `assistant-lifecycle.ts`：移除对“新工作完成后再收尾”混合指令的硬编码拦截，支持可选 `finishTasks`，保留既有 `lifecycles` 兼容行为。
- [x] 2.3 更新 `assistant-goal-loop.ts` 接入 `assistant-rules.ts` 与 `assistant-lifecycle.ts`：在整体复核（`!partial && !lifecycle`）中开放 `finish` 与 `archive` 出口（分项及已在收尾批次中继续拒绝），支持 `finishTasks`、安全校验失败回退 `rejected`、以及 `archive` 且 `archiveReady: true` 时直接走 `archiveGoal`。

## 3. 知识校准与测试验证

- [x] 3.1 校准 `projects/product/knowledge/docs/flows/development-bot-handoff.md` 与 `projects/product/knowledge/code-map/harness-products.md` 中对目标收尾归档推进权与内置规则位置的说明，并核对链接可读。
- [x] 3.2 新增单元测试验证随包收尾规则资源加载、缺失失败及 `finishTasks` 选择与边界，并在 `test/integration/assistant.test.ts` 中补充集成测试覆盖混合指令保留收尾意图后由 `goal_review` 推进 `finish`/`archive`、需验收时继续停在待验收、显式 `finishTasks`、分项或并发/脏状态拒绝收尾、`archive` 禁止派发工程轮次及失败回滚。
- [x] 3.3 运行受影响类型检查、相关静态检查、单元测试与助手集成测试，确认 `openspec validate assistant-goal-closeout-autonomy --strict` 与收敛预检通过。
