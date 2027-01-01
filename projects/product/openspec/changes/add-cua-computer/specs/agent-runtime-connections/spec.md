## ADDED Requirements

### Requirement: 工作对话可按本机授权操作应用窗口
Harness MUST 默认关闭内置电脑操作，按配置隔离设置，并提供 CuaDriver 版本、权限检查和开关。

#### Scenario: 已授权后操作指定窗口
- **WHEN** 用户开启电脑操作并在支持原生指令和命令执行的对话中授权窗口任务
- **THEN** 下一轮 MUST 可发现内置入口，按目标窗口读取、执行后台动作并请求结果观察

#### Scenario: 已关闭或授权不可用
- **WHEN** 用户关闭开关、配置版本变化或无法确认所需系统授权
- **THEN** 旧指令 MUST 无法通过内置入口发起新动作，且 MUST NOT 自动改变系统权限
