## ADDED Requirements

### Requirement: ChatGPT 套餐许可与超额使用资格
系统 MUST 将 rate_limit.allowed 和 limit_reached 视为套餐状态。套餐拒绝时，若上游声明 has_credits 或 unlimited 且未报告超额或消费上限已触发，系统 MUST 允许模型请求到达上游。

#### Scenario: 讨论期间套餐用尽
- **WHEN** 讨论已开始，额度刷新显示套餐拒绝但 Credits 可用
- **THEN** 已建立的模型网关与新请求均可继续，实际模型调用的拒绝仍须传回

#### Scenario: 消费受限
- **WHEN** 套餐拒绝且 overage_limit_reached 或 spend_control.reached 为真
- **THEN** 余额为正也不能放行
