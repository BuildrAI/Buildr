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

### Requirement: 桌面智能体准备
独立应用 MUST 能在没有全局 Node、npm 或智能体时使用包内安装工具按需准备智能体，运行时与其他安装隔离。

#### Scenario: 首次接入
- **WHEN** 用户在精简 PATH 下选择独立安装 Codex
- **THEN** 使用内置 npm 下载并核实官方兼容版本，在独立数据域保存程序，不将程序就绪当成已登录

#### Scenario: 本机 CLI
- **WHEN** 检测到允许复用的本机 CLI
- **THEN** 不自动执行或接管，明确选择后核对来源和版本，不导入用户认证或改变既有绑定

#### Scenario: 慢速安装
- **WHEN** 下载持续写入超过十分钟
- **THEN** 展示下载进展并继续，十分钟没有下载进展或累计三十分钟后停止，保留用户取消操作

#### Scenario: 已知和未知包大小
- **WHEN** 独立版下载官方 npm 压缩包
- **THEN** 能核实总量时显示当前包名、已下载量、总大小和百分比，未知时不虚构比例；程序校验成功之前不宣称就绪
