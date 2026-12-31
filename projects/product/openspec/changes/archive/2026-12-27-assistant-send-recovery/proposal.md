## Why
助手模型请求断连可能持续禁用发送，刷新又会丢失输入与发送身份。
## What Changes
恢复模型读取，核对发送回执，保存标签页草稿与附件状态。
## Capabilities
### New Capabilities
### Modified Capabilities
- `agent-bot`: 助手断连与刷新恢复。
## Impact
工作台助手、同源会话接口和浏览器本地存储。
另覆盖空闲轮询及服务切换时的独立故障提示、脱敏诊断。
