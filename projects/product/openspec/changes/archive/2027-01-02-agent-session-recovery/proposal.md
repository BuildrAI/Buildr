## Why
跨模型携带完整原生历史增加未缓存输入。长时间运行时，主聊恢复材料也会随着运行时间累积。
## What Changes
切换和切回模型按角色重建。按角色滚动准备有界恢复材料，保留当前要求及新消息。
## Capabilities
### Modified Capabilities
- `agent-bot-v2`: 模型分区和恢复。
## Impact
受限网关、助手上下文、架构说明。普通工程执行绑定不变。
