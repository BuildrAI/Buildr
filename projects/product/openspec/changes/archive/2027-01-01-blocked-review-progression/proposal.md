## Why

[任务说明](@task/blocked-review-progression)记录了自动核对受阻后的两类产品机制缺口：

1. 自动核对已经完成并判定交付受阻（`checkedRun` 与 `reviewBlockedRun` 均指向本轮）后，缺少结构化的推进路径（授权内补做、明确向用户提问、登记外部恢复条件），也没有在新证据出现后按已登记条件自动重新评估。
2. 未交付分支对目标进度的同步条件过窄（多任务、版本推进或 `needsUser` 场景下进度停留在上一轮结果），前端也将「等待核对」「核对中断」与「已核对受阻（如待补充验证、待外部条件、待决定）」混显示为「需核对 / 后续需核对」。

不建议对验证条件未变化的所有阻塞任务增加定时重审，因为重复核对只会重复得到相同结论。

## What Changes

- **阻塞后的推进路径与恢复条件**：扩展领域模型 `ReviewBlockedOutcome` / `ReviewResumeCondition` / `ReviewResumeWatch`（挂在 `Job.reviewBlocked` 上，旧记录缺省兼容）。核对规则明确要求：授权内能继续的自动补做（`follow`/`review`/`add`）；需用户决定的明确提问（`wait` + `needsUser: true`）；依赖外部条件或尚缺证据暂不可补做的，持久化结构化阻塞类型、缺失项及恢复条件和观察基线。
- **新证据驱动的自动重评**：新增事件驱动检查 `detectResumeEvidence`，仅在目标修订变化、工作空间推进补充要求变化、关联正式任务验证报告摘要变化或同目标关联任务产生新完成回执时，将符合安全前置条件的受阻任务重新转入 `checking`（保留原完成回执，不重发原执行，不盲目定时重审）。
- **目标进度同步**：在整体核对得出受阻结论（`!deliver && !partial && !interrupted && !conflict`）时，允许同步最新核对结论到活跃目标进度（包括多任务和 `needsUser` 分支），保留用户手工编辑的进度正文，不以核对中断错误覆盖已有进展，并将进度写入产生的目标修订号回填为本次 `goal-revision` 观察基线以防自触发重评。
- **状态区分展示**：前端统一 `reviewState()` 与 `goalReviewStatus()`，在目标面板、任务列表/详情与 `phase()` 中明确区分「核对中 / 等待核对」「核对中断」「已核对 · 待补充验证」「已核对 · 待外部条件」「已核对 · 待决定」和「已核对受阻」，并在目标概览展示待补充验证项与恢复条件；兼容只有 `reviewBlockedRun` 的历史记录。

## Capabilities

### Modified Capabilities
- `agent-bot-v2`: 自动核对受阻后的推进路径、恢复条件登记、新证据驱动自动重评及目标进度同步。
- `assistant-job-reader`: 明确区分等待核对、核对中断和已核对受阻（含待补充验证、待外部条件、待决定）的展示语义。

## Impact

- 涉及 `projects/product/services/buildr/src/modules/workbench/`、`services/buildr/src/modules/task/application/task-verification-application.ts` 与 `services/buildr-web/src/features/workbench/assistant/`。
- 不恢复或重跑任何历史目标或原执行任务，不直接修改历史工作台记录，不使用关键词或正则推断语义。
- 旧记录无 `reviewBlocked` 字段时仍按 `reviewBlockedRun` / `reviewInterrupted` / `reviewIssue` 安全降级展示，手动「重新复核」保持可用。
