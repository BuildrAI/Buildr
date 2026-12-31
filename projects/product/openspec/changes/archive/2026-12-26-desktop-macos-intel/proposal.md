## Why
独立版目前只能为 Apple 芯片制包，Intel Mac 无法启动。需要让两种 Mac 共用同一套功能和版本，避免以后重复开发。

## What Changes
- 允许在 macOS 构建 Intel 独立应用和安装镜像，按目标校验包内程序，不改变现有 Apple 芯片资产和数据约定。无破坏性变更。
- 按架构区分更新清单、安装包和来源记录，拒绝错架构替换。
- 支持同一桌面版本独立预发布 Intel 安装包与签名更新，不修改已有 Apple 芯片发布。

## Capabilities
### New Capabilities
无。

### Modified Capabilities
- `buildr-desktop-standalone`：macOS 双架构制包和兼容更新。

## Impact
涉及现有桌面服务的制包、签名、更新检查、工作空间桌面发布工具及测试说明。不更改开发版自举机制、不迁移用户数据。公开操作须单独授权，仅针对指定架构与已核验的固定提交。
