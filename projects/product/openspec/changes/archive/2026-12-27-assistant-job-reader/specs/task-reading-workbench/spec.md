## REMOVED Requirements

### Requirement: 任务持续导航
**Reason**: 撤销误改的工程任务导航要求，助手工作台与正式工程任务不是同一页面。
**Migration**: 工程任务恢复原 buildr-web-client 行为，助手执行任务改由 assistant-job-reader 描述。

## ADDED Requirements

### Requirement: 任务入口边界
助手工作台 MUST 在任务面板内展示助手执行记录，工作空间正式任务仍按 buildr-web-client 组织，不用工程任务详情替代执行对话。

#### Scenario: 打开助手任务
- **WHEN** 用户点击助手工作台的一条执行记录
- **THEN** 在工作台核对执行，不自动进入工程任务列表
