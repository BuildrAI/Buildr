## Why
消息已送达不能代表助手的实际处理阶段，轮询会遗漏变化。
## What Changes
分离投递、即时活动和后台执行，主聊按真实请求和并发优先级刷新。
## Capabilities
### Modified Capabilities
- `agent-bot`: 助手统一对话出口。
## Impact
工作台助手状态读取、主聊提示与活动通知；不增加模型调用。
