## Context
开发检出与 npm 宿主均不代表桌面载荷。
## Goals / Non-Goals
自带 Node、正式 Web 和 Harness；不引入更新或发布机制。
## Decisions
使用主包 npm pack 文件边界，专用 desktop 来源绑定载荷摘要和相对位置。通过实例记录和健康响应核对实际目录、版本和来源。只退出外壳，保留后台，不根据 PID 猜测独占。
## Risks / Trade-offs
保留后台占用资源，换取不误停其他使用者。签名仅作本地完整性检查，不证明发布者。
