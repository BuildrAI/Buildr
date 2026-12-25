## ADDED Requirements
### Requirement: 开发业务进程交接
开发入口 MUST 保持页面和热更新连接，候选不得抢占写入或重放请求。

#### Scenario: 兼容更新
- **WHEN** 新业务进程就绪且旧写入已收尾
- **THEN** 新请求进入新代，页面不重载，旧代退出

#### Scenario: 准备失败
- **WHEN** 候选检查失败
- **THEN** 继续使用原进程
