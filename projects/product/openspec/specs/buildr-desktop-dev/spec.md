# buildr-desktop-dev Specification

## Purpose
让开发者在 Electron 中沿用 Buildr Dev 的业务数据和账号，按需启用热更新，独立重启桌面外壳。

## Requirements

### Requirement: 桌面开发入口

Buildr Dev MUST 在独立应用身份下显示现有 Buildr 页面，校验本机开发来源与配置，复用日常服务的数据和配置。

#### Scenario: 冷启动与复用

- **WHEN** 开发者打开应用
- **THEN** 应用连接或启动主检出的日常开发服务，拒绝身份不符的地址

#### Scenario: 原端口启用热更新

- **WHEN** 开发者明确选择热更新并确认重启
- **THEN** 应用仅在核实同一日常实例空闲后通过主检出启动热更新，沿用现有数据根和端口

#### Scenario: macOS 自举
- **WHEN** 交付开发运行输入或桌面外壳
- **THEN** 自举 MUST 安装绑定保留检出及宿主 Node 的 Buildr Dev 桌面应用，不重装旧 Web 外壳；复用来源登记、后台交接和恢复，不覆盖异源应用

### Requirement: 分层更新

应用 MUST 允许前端热更新、后端快照切换及桌面外壳独立重启。

#### Scenario: 更换后端

- **WHEN** 开发服务切换到新 PID 并就绪
- **THEN** 在确认相同来源与配置后重新连接当前页面

#### Scenario: 快速重启

- **WHEN** 用户请求编译并重启外壳
- **THEN** 编译成功后重开窗口并保留后台服务，编译失败时不替换现有程序

### Requirement: 开发业务进程交接
开发入口 MUST 保持页面和热更新连接，候选不得抢占写入或重放请求。

#### Scenario: 兼容更新
- **WHEN** 新业务进程就绪且旧写入已收尾
- **THEN** 新请求进入新代，页面不重载，旧代退出

#### Scenario: 准备失败
- **WHEN** 候选检查失败
- **THEN** 继续使用原进程
