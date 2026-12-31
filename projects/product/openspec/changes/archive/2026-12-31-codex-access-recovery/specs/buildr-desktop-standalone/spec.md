## ADDED Requirements

### Requirement: 桌面后台遵循显式网络环境
独立桌面 MUST 允许后台使用显式传入的 HTTP、HTTPS 代理、绕过列表和额外 CA，保持本机回环通信直连与 TLS 证书校验，MUST NOT 为此透传任意环境或关闭验证的开关。

#### Scenario: 代理与附加信任
- **WHEN** 启动环境提供受支持的代理和额外 CA 文件
- **THEN** 后台外部请求可使用该代理及附加信任，本机控制请求不经代理，未受信的证书仍被拒绝
