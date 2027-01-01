## ADDED Requirements

### Requirement: 核对受阻后的推进路径与恢复条件
自动核对完成并判定受阻时，助手 MUST 区分三类推进路径：授权内能继续的缺口优先自动补做（`follow`/`review`/`add`）；需要用户决定、授权或提供的事项标记 `needsUser: true` 并提出明确问题，写入目标待决定事项；依赖外部条件或暂无法自动补做的验证缺口，MUST 在任务上持久化结构化阻塞结论（`reviewBlocked`），记录阻塞类型、待补充验证项（`missingRequired`）、恢复条件（`resumeCondition`）与确定性观察基线（`watches`）。宿主 MUST NOT 使用关键词、正则或句式猜测阻塞类型或恢复条件。

#### Scenario: 依赖外部条件登记恢复条件
- **WHEN** 整体核对完成，仍有必需验证未完成但当前无法在授权内安全补做且无需用户决定
- **THEN** 任务保持 `blocked`，记录 `checkedRun`、`reviewBlockedRun` 与 `reviewBlocked`（含 `kind`、`missingRequired`、`resumeCondition` 及基线 `watches`），不盲目重复派发也不挂接定时重审

#### Scenario: 需要用户决定时明确提问
- **WHEN** 整体核对认定阻塞项需要用户作出选择、审批或提供条件
- **THEN** 任务记录 `reviewBlocked.kind = 'decision'`，目标写入 `attention.kind = 'decision'` 且包含明确待答问题，并同步目标最新进展

### Requirement: 新证据驱动的自动重新评估
助手 MUST 仅在已登记 `reviewBlocked.resumeCondition.watches` 观察到真实新证据时（目标修订变化、工作空间推进补充要求变化、关联正式任务验证报告摘要变化、同目标关联任务产生新完成回执），在满足安全前置条件后自动将受阻任务重新转入 `checking` 并重新评估原回执与新证据。验证条件未变化时，系统 MUST NOT 对阻塞任务简单增加定时重审。无 `watches` 的历史阻塞记录 MUST 保持静默（仅保留人工重新复核）。

#### Scenario: 条件未变化时不重复核对
- **WHEN** 受阻任务已登记 `reviewBlocked.resumeCondition.watches`，但目标修订、推进要求、兄弟任务回执与关联验证报告均未变化
- **THEN** 调度不唤醒模型重审，不新增失败计数或定时器

#### Scenario: 新证据到达后自动重评
- **WHEN** 目标修订、工作空间推进要求、关联正式任务验证报告摘要或同目标兄弟任务完成回执较基线发生变化，且安全前置条件成立
- **THEN** 系统将受阻任务转入 `checking`（保留原完成回执，不重发原执行），记录触发自动重评的简明证据说明，并重新进入整体核对

#### Scenario: 自身进度更新不触发无限重评
- **WHEN** 核对受阻结论自身同步了目标进度或待决定事项导致目标修订递增
- **THEN** `goal-revision` 观察基线同步更新为保存后的最新修订号，不会立即触发自我重评

### Requirement: 核对受阻结论同步至目标进度
当整体核对已完成并作出受阻结论（非分项、非中断、非冲突）且目标仍处于活跃状态且未标记保留时，系统 MUST 同步最新核对结论到目标进度（包含多任务整体核对与需用户决定分支），同时保留用户手工编辑的进度正文。核对中断 MUST NOT 用中断报错覆盖已有目标进度。

#### Scenario: 多任务受阻同步目标进度
- **WHEN** 活跃目标下有多个关联任务且整体核对完成判定受阻，原目标进度为空或由助手此前写入
- **THEN** `goal.progress` 更新为最新核对结论，并记录对应 `progressRevision` 与 `goalRevision`

#### Scenario: 核对中断保留已有进度
- **WHEN** 核对过程因取消、超时或结果未知而中断
- **THEN** 任务标记 `reviewInterrupted`，不写入 `reviewBlocked`，且保留原 `goal.progress` 不变
