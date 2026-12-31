## Why
主聊确认后可能未派发，执行会话也不能替宿主归档。运行权限重复展示干扰输入。
## What Changes
引入目标级收尾和可逆归档，保留历史；权限栏仅显示选择器。
## Capabilities
### Modified Capabilities
- `agent-bot`: 目标收尾与归档
- `agent-conversations`: 权限展示
## Impact
工作台编排、会话隐藏、共享输入组件。
