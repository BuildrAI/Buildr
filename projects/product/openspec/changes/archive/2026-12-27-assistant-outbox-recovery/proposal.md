## Why
失效的本地连接使主聊必须刷新才能发送。

## What Changes
自动重连，明确未入队时直接投递。

## Capabilities
### Modified Capabilities
- `agent-bot`: 助手主聊断连续接

## Impact
仅影响助手网页，不改变服务端协议。
