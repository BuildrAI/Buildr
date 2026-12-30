## Why
网关和消息累计会混入其他线程并丢失修正。

## What Changes
仅展示原生会话缓存快照，不推算缺报。

## Capabilities
### Modified Capabilities
- `agent-bot`: 主聊两角色分别读取。
- `agent-conversations`: 执行期间更新原生快照。

## Impact
Harness、工作台及两处界面；不改变计费。
