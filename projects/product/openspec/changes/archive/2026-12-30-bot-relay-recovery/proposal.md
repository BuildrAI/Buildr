## Why
[任务说明](@task/bot-relay-recovery)。两条引用确认交错时，无关回执可能使已返回的决策被当成中断；历史挤占容量且用户看不清新增要求的去向。
## What Changes
按依赖提交，区分未知和明确未派发，保留引用与复核证据，限制可选上下文，优化目标及增量汇报。
## Capabilities
### Modified Capabilities
- `agent-bot-v2`: 交办和复核连续性
## Impact
工作台 V2 和助手主聊。不重放历史要求。
