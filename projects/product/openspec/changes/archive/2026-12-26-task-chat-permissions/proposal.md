## Why
助手首发强制默认权限，运行时下轮偏好又容易被误认为本轮已改权。
## What Changes
助手新建执行对话显式使用完全访问，原对话续办沿用已执行权限；运行时分开显示本轮和下轮。
## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `agent-bot`: 区分首发和续办权限。
- `agent-conversations`: 明示权限生效轮次。
## Impact
影响助手派发及对话输入区，不修改协议、普通草稿偏好或授权处理。
