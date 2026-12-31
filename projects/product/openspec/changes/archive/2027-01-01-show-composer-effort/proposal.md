## Why

输入框只显示模型简称，切换讨论和任务后，用户必须展开选择器才能确认当前推理强度。不同场景可以使用同一模型的不同档位，单看名称不足以区分。

## What Changes

- 所有对话输入框在模型名右侧显示当前可用推理强度，与展开面板同步；加速标记仍在名称左侧。
- 不改变已有选择、默认值、实际执行或设置界面。无破坏性变更。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `buildr-web-client`：统一助手和普通对话的折叠模型摘要。

## Impact

仅影响共用的 `buildr-harness-web` 选择器及其渲染回归测试；无需接口、依赖或存储变更。
