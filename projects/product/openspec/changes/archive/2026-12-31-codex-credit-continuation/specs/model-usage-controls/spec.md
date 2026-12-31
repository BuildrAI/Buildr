## ADDED Requirements

### Requirement: ChatGPT 订阅按上游使用许可判断额度
系统 MUST 将 ChatGPT 订阅的套餐窗口、Credits 余额和上游使用许可分开处理，MUST NOT 单凭套餐窗口为零拒绝请求，也不得从余额推断许可。

#### Scenario: 套餐用尽仍允许使用
- **WHEN** 周窗口剩余 0%，上游允许使用并报告 Credits 余额
- **THEN** 账号卡片和概览同时展示余额和真实窗口，发送与接续通过额度检查

#### Scenario: 明确拒绝或许可未知
- **WHEN** 新鲜观察明确拒绝使用
- **THEN** 即使有余额也阻断请求，许可未知或观察过期时由上游实际判定
