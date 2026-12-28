## Context
此前桌面交接分支在内置预览前匹配了图片。

## Goals / Non-Goals
恢复图片预览，不改变 HTML 确认及其他文件阅读方式。

## Decisions
按解码一次的文件路径分流，主进程独立限制为 HTML。

## Risks / Trade-offs
图片读取失败仍在预览中提示，不自动转交外部应用。
