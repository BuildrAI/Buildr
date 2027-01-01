## Why
开发外壳把默认值和窗口数量当成未保存内容，导致新版无法加载，依赖新版的验证也无法恢复。
## What Changes
统一手动和自动重启的离开检查，按实际编辑与临时草稿保护，区分加载、连接和未保存原因。
## Capabilities
### New Capabilities
无。
### Modified Capabilities
- buildr-desktop-dev
## Impact
仅开发桌面外壳和重启回执，不调整任务状态。
