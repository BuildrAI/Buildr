## Why

[任务说明](@task/discussion-header-actions)指出窗口把交办同时放在按钮和菜单里，已交办后仍要展开菜单找归档，目标另占一行；侧栏短标题还会带偏交办图标。

## What Changes

- 讨论标题栏去掉更多菜单，直接提供归档与适用的交办操作；关联目标与主题同排，可查全名并打开详情。
- 左侧交办图标按列对齐。无破坏性接口或数据更改。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `agent-bot`: 讨论窗口的操作、目标布局与侧栏图标。

## Impact

仅影响助手网页、验收与使用说明，不改变会话归属、提示词、交办或归档行为。
