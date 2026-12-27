## Why
用户发现目标误归档后，主聊助手只能指引手动操作，无法按明确指令恢复原工作。

## What Changes
主聊支持只恢复目标、恢复目标及指定任务、补恢复进行中目标的指定归档任务。恢复不派发。

## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `agent-bot`: 增加用户通过主聊明确授权的恢复入口。

## Impact
仅主程序助手的决策上下文、调度与回执，沿用现有目标和会话存储。
