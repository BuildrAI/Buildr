## Why
缺少 CuaDriver 时用户需要手动安装，已有驱动时也无法从电脑操作设置确认更新和系统权限归属。

## What Changes
支持从设置检查稳定版、下载并安装或更新本机共享驱动。说明系统授权由 CuaDriver 持有。

## Capabilities
### Modified Capabilities
- agent-runtime-connections

## Impact
影响 Harness 设置和后台接口。用户明确确认后才改变 macOS 应用程序目录。驱动重启影响共享此驱动的其他工具。
