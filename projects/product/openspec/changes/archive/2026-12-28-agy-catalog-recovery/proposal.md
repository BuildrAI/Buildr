## Why
Google 登录成功但会话模型目录偶发为空时，助手错误报告来源变化并放弃本轮答复。

## What Changes
- 在 Harness 的被动目录探测中限次重新获取目录，不重放提示。
- 分开处理空目录、缺失、格式异常和身份变化。

## Capabilities
### Modified Capabilities
- antigravity-cli-execution: 发送前目录波动恢复。

## Impact
Antigravity 原生接入及其本地测试。不改账号、模型选择或历史数据。
