## Why
同一助手的交办和回执在两条决策路径竞争，汇报中断可能丢掉已有判断。应把模型轮次和后续办理分开。见[任务说明](@task/bot-goal-event-loop)。

## What Changes
V2 统一决策调度，固定一次追加，校验多项结果，复用可信回执决定。保留独立答复、权限及执行确认。

## Capabilities
### Modified Capabilities
- `agent-bot-v2`: 有序决策与回执恢复。

## Impact
工作台助手、持久化和集成验证。不修改原助手或对外 API。
