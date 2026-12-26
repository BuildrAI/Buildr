## Context
既有 arm64 客户端按 desktop-v 查找，Intel 支持独立标签。Windows 初版仅有 ZIP。
## Goals / Non-Goals
共用同一前端、后台和版本。无系统提权、无 npm 发布、无强制更新。
## Decisions
NSIS 按用户安装到 LocalAppData，数据目录独立。更新清单绑定平台版本、文件名、长度、摘要；先验签下载，确认空闲后交给 Setup 暂存替换并重启。三端统一使用既有 Apple 标签，Intel 同时读取历史独立标签。
## Risks / Trade-offs
更新签名不替代 Authenticode。拒绝覆盖异源目录。未知结果保留现场，不能重放发布。原 Intel 独立标签客户端首次切换需手动安装。
