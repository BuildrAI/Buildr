## ADDED Requirements

### Requirement: 助手原生专用模型选择
助手 SHALL 分别持久化主聊与任务选择，不用网关能力代替原生文本能力判断。

#### Scenario: 主聊选择 Google 个人账号
- **WHEN** 已有可用的 Antigravity 和启用的 Google 个人账号模型且窗口足够
- **THEN** 主聊可选该模型，仅按 Antigravity 绑定使用独立文本会话，拒绝身份不符、工具调用和权限请求，不向网关开放该账号，不修改任务选择
