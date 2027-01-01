## Why

ChatGPT 模型读取的不同故障都显示同一错误，旧登录失败还能盖住新检查。桌面后台遗漏显式代理和额外信任配置。这些产品问题不能证明特定用户的现场原因。见[任务说明](@task/codex-access-recovery)。

## What Changes

- 按失败阶段和可证实的信号提示下一步，诊断只输出允许的类别、状态和时间。
- 模型卡片按当前操作及最近有效结果展示，提供重读、重新登录及复制脱敏诊断。
- 独立桌面后台传递明确的网络设置，保留本机通信与证书校验。

## Capabilities

### Modified Capabilities
- `shared-native-model-accounts`: ChatGPT 读取失败的诊断和恢复。
- `buildr-desktop-standalone`: 后台启动的网络环境边界。

## Impact

Harness 账号检查及其公开观察时间、Harness Web 模型设置、桌面后台启动。保留原生凭据归属、登录保护及缓存语义，不改变订阅或 API Key 权益。
