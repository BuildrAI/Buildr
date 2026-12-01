## Why

调用方已有工作台任务 ID 时，公开 CLI 缺少稳定引用的取得方式。伙伴活动需要完整的定位链接，调用方也需要在网页离线时取得可供后续读取的引用。

## What Changes

- 在 `buildr development-workbench` 提供只读的 `reference` 命令，从当前应用配置中的已有任务取得稳定引用。
- 使用 `--link` 时同时返回当前运行实例的完整 focus 链接。服务地址通过本机实例记录和认证健康检查核对，任务不存在或无法确认实例时明确失败。
- 继续用已有 `read` 和网页 focus 入口回读，沿用已有数据、引用和 Cindy 草稿链接。

## Capabilities

### Modified Capabilities

- `workbench-session-continuity` 增加工作台任务引用和完整定位链接的只读取得方式。

## Impact

变更涉及 Development CLI、工作台应用、本机网页实例核验、测试和调用说明。现有 HTTP 路由、SQLite 格式和 Cindy 活动接口继续沿用。
