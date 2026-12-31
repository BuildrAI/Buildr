## Why

开发窗口在前后端交错更新时可能停在已终止的加载状态。

## What Changes

按真实代次接替管理器与 API，切换后重新读取仍被观察的失败查询，助手变更只按独立回执核对。

## Capabilities

### Modified Capabilities
- `buildr-development-mode`: 跨代接替和失败恢复。

## Impact

开发宿主、两个网页、助手存储与本机自举连续性。
