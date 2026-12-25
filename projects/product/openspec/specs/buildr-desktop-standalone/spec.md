# buildr-desktop-standalone Specification

## Purpose
在没有开发检出、全局 Node 和 Buildr CLI 的 Mac 上独立运行 Buildr，并保护已有安装和用户数据。

## Requirements

### Requirement: 独立应用
Buildr.app MUST 使用包内 Node、正式页面与 Harness，不依赖检出或全局 CLI，使用独立数据和会话。

#### Scenario: 双击与恢复
- **WHEN** 用户双击应用并保存本地记录后重开
- **THEN** 在同一应用中读回记录，重复启动恢复窗口，不访问 Dev 或 npm 后台

#### Scenario: 来源异常
- **WHEN** 载荷、运行身份不符或连接失败
- **THEN** 拒绝导航，提供重试和日志，不重发指令或停止其他实例

#### Scenario: 退出
- **WHEN** 用户关闭窗口或请求退出
- **THEN** 关窗隐藏，退出前允许取消，保留归属不确定或忙碌的后台
