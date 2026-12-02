## Why

更新后显示实际冲突仍不足以完成已授权的工作。Agent 执行更新时需要在同一轮收到可验证的收尾对象，任务恢复时需要重新确认现场。

## What Changes

- 同步结果附带工作空间、更新来源和逐工作树的确定动作，精确标记本次生成路径与既有变更。
- 当前 Agent 在同一轮重验结果并交给原项目的 Git 收尾。恢复时可读取此前结果并回读当前 Git 现场。
- 无仓库写入授权的网页更新提供可用于续办的结构化结果。桌面任务投递不会传递权限，普通后台更新不发起写入会话。

## Capabilities

### Modified Capabilities

- `buildr-product-capability-sync` — 提供可重验的同步交接及当前 Agent 接续。

## Impact

同步 CLI、更新结果、Agent 工作空间更新说明及项目验证。
