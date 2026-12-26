## Context
现有 Electron 独立入口依赖 macOS 目录和签名工具。
## Goals / Non-Goals
Mac 构建 Windows x64 ZIP。无需全局 Node。暂不扩展 Dev、自举、自动更新或发布。
## Decisions
共享页面、会话验证、按需浏览器及业务载荷构建。按平台选择包结构、数据目录、菜单与子进程环境。固定校验官方 Windows 运行时；仅允许包内 node.exe 启动桌面后台。
## Risks / Trade-offs
未签名包可能触发 SmartScreen；摘要不替代发布者签名。移动前必须完整退出，忙碌时拒绝。跨构建检查不能替代 Windows 实机验证。
