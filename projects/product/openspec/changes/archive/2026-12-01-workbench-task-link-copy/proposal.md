## Why

开发工作台已有可准确定位的任务引用。用户需要从任务详情直接复制该链接，便于在网页打开或交给 Cindy 回读。

## What Changes

- 在开发工作台任务详情提供「复制任务链接」。
- 使用当前实例的稳定任务引用；按剪贴板写入结果提示成功或失败。
- 旧任务直接可用。此次为向后兼容的改动。

## Capabilities

### Modified Capabilities

- `workbench-session-continuity` 增加从任务详情复制稳定链接的约定。

## Impact

- 开发工作台只读任务详情 HTTP 接口与 Web 详情界面。
- [任务说明](@task/workbench-task-link-copy) 记录验收与交付范围。
