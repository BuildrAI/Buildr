## Why
输入框缺少即时缓存反馈，需要避免专门派发查询。

## What Changes
模型前增加一行被动读数，不增加操作或面板。无破坏性变更。

## Capabilities
### Modified Capabilities
- `agent-bot`：输入框缓存读数。

## Impact
仅助手前端，复用授权诊断接口。
