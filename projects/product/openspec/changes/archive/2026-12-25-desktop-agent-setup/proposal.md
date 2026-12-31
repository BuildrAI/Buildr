## Why
桌面独立版在 Finder 的精简环境中无法安装 Codex 等智能体，且共享 Node 目录会使独立版和日常环境相互影响。用户需要在不配置全局工具的前提下完成首次接入。
## What Changes
随包交付 npm，隔离运行时，支持用户明确选择本机命令行程序。
## Capabilities
### Modified Capabilities
- `buildr-desktop-standalone`: 独立智能体准备与本机选择
## Impact
桌面组装、Harness 程序发现及接入界面。不改变原有绑定和认证隔离。
