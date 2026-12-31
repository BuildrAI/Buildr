## MODIFIED Requirements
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
