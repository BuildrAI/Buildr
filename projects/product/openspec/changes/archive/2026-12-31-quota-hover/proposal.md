## Why

原浮窗的滚动条压住剩余数值，长标签被省略，点击又会意外进入设置。用户只想快速查看额度，需要把查看与管理分开。见[任务说明](@task/quota-hover)。

## What Changes

- **BREAKING**：额度标识仅在悬停时显示摘要，不再作为按钮或聚焦入口，取消浮窗账单链接与点击提示。齿轮及设置内的管理能力照旧。
- 单独对齐讨论菜单的表面、边框、圆角、阴影和留白，规整各组数值及重置时间，不显示滚动条、不截断额度。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `model-usage-controls`：明确只读展示、分组和可读性。
- `harness-web-composition`：独立与组合的导航、分屏取消额度点击入口。

## Impact

影响共享 Harness Web 的额度组件、侧栏及其宿主点击接线、相关测试和接入说明。无后端接口、额度算法、数据迁移、依赖或讨论浮窗变更。
