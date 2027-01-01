## Context
列表与主聊常驻，浮层使用门户。
## Goals / Non-Goals
只恢复浏览，不缓存任务快照。
## Decisions
使用单个内存来源而非历史栈，页面保留筛选，按消息身份补偿位置。
## Risks / Trade-offs
刷新后来源丢弃，退回当前分类。
