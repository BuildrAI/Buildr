## ADDED Requirements

### Requirement: 区分等待核对、核对中断与已核对受阻
助手工作台 MUST 在目标状态、任务列表、任务详情及目标概览中明确区分「等待核对 / 核对中」「核对中断」与「已核对受阻」。已核对受阻存在结构化结论时，MUST 准确展示具体情形（如「已核对 · 待补充验证」「已核对 · 待外部条件」「已核对 · 待决定」），并在目标概览展示待补充验证项与恢复条件。仅含 `reviewBlockedRun` 的历史记录 MUST 兼容显示为「已核对受阻」，不改写历史数据。

#### Scenario: 已核对但缺少验证
- **WHEN** 任务 `phase === 'blocked'` 且已完成核对，记录了 `reviewBlocked.kind === 'verification'` 及 `missingRequired` / `resumeCondition`
- **THEN** 目标状态与任务状态显示「已核对 · 待补充验证」，目标概览列出待补充验证项与恢复条件，而非显示「需核对」或让人误以为尚未核对

#### Scenario: 核对中断
- **WHEN** 任务 `phase === 'blocked'` 且 `reviewInterrupted === true`
- **THEN** 目标状态与任务状态明确显示「核对中断」，提示原执行回报已保留且可重新复核

#### Scenario: 历史已核对受阻记录兼容
- **WHEN** 历史任务只有 `phase === 'blocked'`、`executionCompleted === true` 且 `reviewBlockedRun === run`，没有 `reviewBlocked` 对象
- **THEN** 状态显示「已核对受阻」，不回写或迁移历史记录
