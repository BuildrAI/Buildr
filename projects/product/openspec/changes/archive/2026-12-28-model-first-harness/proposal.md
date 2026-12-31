## Why
先选执行器会遮蔽可用模型，主聊也没有独立绑定。
## What Changes
模型内选择兼容 Harness，主聊与新任务独立保存；简化目标标题。
## Capabilities
### Modified Capabilities
- agent-bot: 双配置与目标入口
- agent-conversations: 按模型选择连接
- code-source-control: 提交说明独立选择网关绑定
## Impact
共享选择器、会话偏好和助手网关绑定。纯文本生成工具不创建工作会话。
