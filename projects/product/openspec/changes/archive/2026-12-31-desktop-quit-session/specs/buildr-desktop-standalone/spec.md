## MODIFIED Requirements

### Requirement: 独立应用
Buildr.app MUST 使用包内 Node、正式页面与 Harness，不依赖检出或全局 CLI，使用独立数据和会话。

#### Scenario: 双击与恢复
- **WHEN** 用户双击应用并保存本地记录后重开
- **THEN** 在同一应用中读回记录，重复启动恢复窗口，不访问 Dev 或 npm 后台

#### Scenario: 来源异常
- **WHEN** 载荷、运行身份不符或连接失败
- **THEN** 拒绝导航，提供重试和日志，不重发指令或停止其他实例

#### Scenario: 退出
- **WHEN** 用户仅关闭窗口或取消退出
- **THEN** MUST 保留执行，关窗可恢复窗口

#### Scenario: 正式退出与启动
- **WHEN** 用户确认退出独立应用
- **THEN** MUST 先记录执行会话并停止本实例工作，核验后台退出，失败明确提示，身份不明不得强停
- **AND** 下次启动 MUST 仅在核实原轮停止且用户明确选择后接续，不得自动重发、替代审批或扩大授权
