## Why

用户一次交办多件事时，先回来的结论和可补办的缺口都在等最慢的任务。任务共享目标并不代表互为前置条件。[任务说明](@task/independent-assistant-receipts)

## What Changes

- 同一目标按有效回报及时处理独立任务；真实依赖只等待对应证据。主聊说结论和需要人处理的问题，不播报内部调度。
- 目标整体核对保留，避免重复答复、提前验收或归档。非破坏性变更，既有执行、回执和已交付目标保留。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `agent-bot`：区分单项回报决策与目标级交付。

## Impact

Buildr 助手调度、结果记录、测试与说明。沿用原执行对话、授权与任务记录，不增加服务或依赖。
