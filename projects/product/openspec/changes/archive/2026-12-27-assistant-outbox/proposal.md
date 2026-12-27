## Why
助手发送中断时长期占用输入框，服务恢复后还要用户再次发送。
## What Changes
明确发送的消息独立持久排队，按原身份核对并续发；单条展示进度、失败、取消和重试。
## Capabilities
### Modified Capabilities
- `agent-bot`: 主聊发送和恢复
## Impact
仅助手主聊网页与本机存储，沿用既有回执和附件接口。
