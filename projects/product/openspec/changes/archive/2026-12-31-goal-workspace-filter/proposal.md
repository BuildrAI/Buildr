## Why

外层导航和刷新会让目标列表丢失手选的「全部」或其他空间，用户可能漏看其他目标。按[任务说明](@task/goal-workspace-filter)，浏览范围应由用户独立控制。

## What Changes

- 首次显示全部目标空间；按当前产品配置记忆用户最近一次手动选择，跨助手和重载恢复。
- 列表显示和查询共用该范围，不随外层导航变化。无破坏性变更。

## Capabilities

### Modified Capabilities
- `goal-decision-workbench`：明确目标列表空间筛选的默认值、恢复和隔离规则。

## Impact

仅调整 Buildr Web 助手目标面板和回归测试，不改变工作区路由、任务列表、目标归属、执行或后端协议。
