## Why
[任务说明](@task/assistant-context)：共享聊天窗口可能挤掉目标要求，或把其他目标的限制带入执行。
## What Changes
分开组织目标指令、普通背景和实时事实；稳定双角色请求前缀，决策继承已发答复。
## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `agent-bot`: 目标范围与主聊恢复。
## Impact
工作台助手、无工具模型请求和使用说明；不改变原生执行权限。
