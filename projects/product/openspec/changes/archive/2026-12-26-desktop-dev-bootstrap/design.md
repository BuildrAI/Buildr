## Context
旧开发安装器也管理来源与回滚。
## Goals / Non-Goals
只换外壳，不迁移数据、不合并前端、不改 Windows 和 Harness。
## Decisions
复用安装事务、身份协议与 CLI 恢复；签名前注入登记，开发应用保留独立用户目录。
## Risks / Trade-offs
拒绝异源同名应用。先验证新入口再清理旧副本。
