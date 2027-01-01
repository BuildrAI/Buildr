## Why
桌面预发布直接打标签导致默认分支缺失已发布源码，移动的开发分支又不能代表已验原包。

## What Changes
三端验包后用固定提交的发布 PR 采用源码，公开前验证受保护主线、准入记录和冻结来源，保留原标签语义及只读恢复入口。

## Capabilities

### New Capabilities

### Modified Capabilities
- `buildr-desktop-standalone`: 三端发布增加主线采用与回读边界。

## Impact
发布技能、桌面发布脚本、候选 PR 验证和操作流程；不改变应用更新协议与 npm 渠道。
