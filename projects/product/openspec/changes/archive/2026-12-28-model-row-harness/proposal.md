## Why
助手把原生专用来源按网关不可用禁选，切换模型又沿用前一个连接，常驻列表不能体现逐行兼容性。

## What Changes
按目标模型选择默认连接，右侧独立图标按需展开。允许通过原生隔离通道使用 Google 个人账号进行文本主聊。

## Capabilities
### Modified Capabilities
- `agent-bot`: 主聊和任务独立保存与执行。
- `agent-conversations`: 行内选择与默认连接。

## Impact
共用选择器、助手目录及生成、Antigravity 隔离会话；不更改目标与阅读。
