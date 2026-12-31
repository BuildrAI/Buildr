## Why
图片已显示却可能被跨日清理或因写入尚未完成而在刷新后消失；失效引用反复告警。无破坏性变更。
## What Changes
提交快照后展示、保护有效附件，区分待恢复与正常附件，按实际交接清理。
## Capabilities
### Modified Capabilities
- `agent-bot`: 主聊草稿恢复
## Impact
主聊输入框、本地缓存和恢复验证，不改变模型或发送授权。
