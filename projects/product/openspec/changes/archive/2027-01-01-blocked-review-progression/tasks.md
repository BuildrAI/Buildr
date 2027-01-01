## 1. 领域模型与受阻核对辅助模块

- [x] 1.1 在 `services/buildr/src/modules/workbench/domain/assistant.ts` 新增 `ReviewResumeWatch`、`ReviewResumeCondition`、`ReviewBlockedOutcome` 及 `Job.reviewBlocked`，并在重审/派发/恢复时清理该字段
- [x] 1.2 新增 `services/buildr/src/modules/workbench/application/assistant-blocked-review.ts`，实现结构化阻塞结论规范化、基线观察项生成（`buildBlockedOutcome`）与确定性新证据检测（`detectResumeEvidence`）

## 2. 核对流程、目标进度同步与新证据触发

- [x] 2.1 在 `services/buildr/src/modules/workbench/application/assistant-goal-loop.ts` 扩展核对提示词以明确自动补做、明确提问与登记恢复条件三类路径，并在 `finish()` 中写入 `reviewBlocked`、同步 `goal.progress`（含多任务与 `needsUser` 分支、保留手工进度、中断不覆盖），回填 `goal-revision` 基线为写入后修订号
- [x] 2.2 在 `services/buildr/src/modules/workbench/application/development-workbench.ts`、`assistant-execution.ts`、`assistant.ts` 及 `bot-v2.ts` 接入事件驱动的新证据重评（目标修订、推进补充要求、兄弟任务新完成回执、关联正式任务验证报告变化），不添加盲目定时重审，兼容无 `watches` 的历史记录
- [x] 2.3 在 `services/buildr/src/modules/task/application/task-verification-application.ts` 与 `services/buildr/src/modules/workbench/module.ts` 接线关联正式任务验证报告摘要读取与变更通知

## 3. 前端状态区分与概览展示

- [x] 3.1 在 `services/buildr-web/src/features/workbench/assistant/api.ts` 与 `assistant-view-state.ts` 新增 `ReviewBlockedOutcome` 类型及 `reviewState()`、`goalReviewStatus()`，统一区分等待核对/核对中、核对中断和已核对受阻（待补充验证 / 待外部条件 / 待决定 / 已核对受阻）
- [x] 3.2 更新 `GoalPanel.tsx`、`TaskSessions.tsx` 与 `TaskActions.tsx` 使用统一状态语义，并在目标概览展示待补充验证项与恢复条件

## 4. 自动化测试与契约核对

- [x] 4.1 在 `services/buildr/test/integration/` 增加覆盖自动补做、明确提问、恢复条件登记、新证据自动重评（及条件未变不重审）、目标进度同步（多任务/手工保护/中断不覆盖）与防自触发循环的测试
- [x] 4.2 在 `services/buildr-web/test/assistant-view-state.test.mjs` 增加覆盖等待核对、核对中断、已核对受阻（含待补充验证、待外部条件、待决定与历史兼容）的测试
- [x] 4.3 运行受影响后端/前端测试与 `openspec validate blocked-review-progression --strict` 核验（知识影响核对：本变更仅补充核对受阻推进机制，无新架构拓扑或公开命令变更，现有知识地图引用路径不变）
