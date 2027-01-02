## Why
换模型丢失助手历史并重复发送初始材料。
## What Changes
受限线程承载上下文，网关按轮校验和切换模型。保留三角色和授权边界。
## Capabilities
### Modified Capabilities
- `agent-bot-v2`: 按轮使用模型。
## Impact
助手受限生成、模型租约和 Codex 适配。普通对话绑定保持原状。
