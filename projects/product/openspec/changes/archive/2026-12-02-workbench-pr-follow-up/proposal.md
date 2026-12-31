## Why

查看开发交付的用户需要在工作台直接看见原执行会话已经关联的 PR 及其跟进情况。

## What Changes

- 在执行会话下展示可独立打开的 PR 链接和已观察的跟进状态。
- 复用 Cindy 已认证的会话描述和打开入口，兼容旧响应。

## Capabilities

### Modified Capabilities

- `workbench-session-continuity`：任务详情按设备和原会话读取可选 PR 观察。

## Impact

影响工作台任务详情读取。已有任务数据、PR 和自动化绑定无需迁移。
