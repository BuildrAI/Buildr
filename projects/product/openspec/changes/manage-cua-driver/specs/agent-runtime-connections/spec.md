## ADDED Requirements

### Requirement: 本机电脑操作设置可维护共享驱动
Harness MUST 提供 macOS CuaDriver 检查更新、下载和确认安装入口，说明授权归属与共用范围。

#### Scenario: 首次安装或在线升级
- **WHEN** 用户确认安装已检查的稳定版本
- **THEN** Harness MUST 验证目标版本、摘要和签名，安装后重新读取驱动和权限，保持电脑操作开关不变

#### Scenario: 查询版本或拒绝替换
- **WHEN** 用户仅检查更新，或本机版本变化、签名不匹配、驱动仍忙
- **THEN** Harness MUST 保留原应用，报告检查结果或阻塞原因，不自动降级
