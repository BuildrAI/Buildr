## Why
Windows 用户需要无需开发环境的桌面入口，避免两份产品实现分叉。
## What Changes
增加可解压的 Windows x64 独立版，复用正式桌面入口与业务包，独立管理运行数据。保留 macOS 分发机制。
## Capabilities
### New Capabilities
### Modified Capabilities
- `buildr-desktop-standalone`: 支持 Windows x64。
## Impact
桌面打包、宿主环境、安装身份和智能体工具路径。无发布动作。
