## Why
助手主聊无需窗口读数，普通对话指标位置不同，输入角过长且选择器缺少当前执行方。

## What Changes
统一底栏、占位提示与模型简显，将当前 Harness 放进选择器。

## Capabilities
### Modified Capabilities
- `agent-bot`: 主聊隐藏窗口读数。
- `buildr-web-client`: 普通对话与任务共用底栏和选择器显示。

## Impact
两个 Web 前端，不改变会话、模型路由和自动上下文管理。
