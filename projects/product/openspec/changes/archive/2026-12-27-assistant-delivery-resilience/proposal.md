## Why
临时图片可能在用户点击发送前失效，单个附件故障还会拖住后续消息。用户无法从通用提示判断该重新添加附件还是等待回执。

## What Changes
独立快照、部分恢复、按关联顺序调度和回执恢复。

## Capabilities
### Modified Capabilities
- `agent-bot`: 助手主聊断连续接

## Impact
助手前端，不改变服务端接口。
