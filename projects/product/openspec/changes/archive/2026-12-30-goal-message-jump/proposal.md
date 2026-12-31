## Why
目标记录中的对话缺少返回主聊上下文的入口，用户只能手工查找。

## What Changes
用户和助手消息气泡按原消息定位，不改变目标概览、决策和业务数据。

## Capabilities
### Modified Capabilities
- `agent-bot`: 从目标记录返回主聊原消息。

## Impact
仅 Buildr Web 的目标记录交互，沿用主聊历史接口。
