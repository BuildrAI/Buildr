## Why
原生工作对话缺少读取和操作本机应用的统一入口。已安装 CuaDriver 的用户希望复用系统授权。

## What Changes
在设置中增加按本机配置保存的电脑操作开关、版本和授权检查。开启后为支持系统指令和命令执行的对话提供窗口操作。

## Capabilities
### Modified Capabilities
- agent-runtime-connections

## Impact
影响 Harness 服务、对话指令和设置页面。仅支持 macOS 已安装的 CuaDriver，不下载驱动或更改系统权限。
