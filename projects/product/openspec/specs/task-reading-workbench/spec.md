# task-reading-workbench Specification

## Purpose
区分助手工作台的执行记录与工作空间正式工程任务的展示边界。正式任务沿用工作空间的原有页面和滚动行为，助手任务以绑定对话为主要内容。

## Requirements

### Requirement: 任务入口边界
助手工作台 MUST 在任务面板内展示助手执行记录，工作空间正式任务仍按 buildr-web-client 组织，不用工程任务详情替代执行对话。

#### Scenario: 打开助手任务
- **WHEN** 用户点击助手工作台的一条执行记录
- **THEN** 在工作台核对执行，不自动进入工程任务列表
