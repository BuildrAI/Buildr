## Why
独立子仓的外部检出因不符合创建布局而在 Git 身份核验前被拒绝，且移除目录不能单独保留分支。

## What Changes
允许按真实 Git 登记接手单个独立检出，分开授权本地分支删除。保留原有调用及默认创建布局，无破坏性迁移。

## Capabilities
### Modified Capabilities
- `task-environments`：外部工作树接续与清理。

## Impact
影响工作树提供者、命令行及调用指引，不操作远端。
