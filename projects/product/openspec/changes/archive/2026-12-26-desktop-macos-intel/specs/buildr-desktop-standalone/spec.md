## ADDED Requirements

### Requirement: macOS 双架构独立应用
macOS 桌面版 MUST 从同一桌面入口、页面、后台和 Harness 构建 Apple 芯片和 Intel 应用；所有必需的原生程序须匹配目标架构，不得依赖开发检出、全局 Node 或另一架构的翻译环境。

#### Scenario: 制作 Intel 安装包
- **WHEN** 在 Mac 上指定 x64 目标构建独立安装包
- **THEN** 产出包含 Intel Buildr.app 的独立 DMG、对应 ZIP 和校验信息，不覆盖同版本 arm64 产物，架构或来源校验失败时不交付错包

#### Scenario: 双架构更新
- **WHEN** 两种架构的用户检查同一桌面版本系列
- **THEN** 仅选择本架构更新，保留原有 Apple 芯片更新地址与签名格式；没有 Intel 资产的版本不可用于 Intel 升级，平台、签名或应用程序架构不符时不得退出后台或安装

#### Scenario: 独立发布 Intel 版
- **WHEN** 已授权公开指定版本的 Intel 版且同版 Apple 芯片标签已经存在
- **THEN** 发布与更新器使用同一独立 Intel 标签，核验固定提交并回读 DMG、摘要、ZIP 和签名清单，不替换旧发布或上传本地来源记录
