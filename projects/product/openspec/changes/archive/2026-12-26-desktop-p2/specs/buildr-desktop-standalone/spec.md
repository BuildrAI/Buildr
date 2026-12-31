## ADDED Requirements
### Requirement: 独立安装与发布
桌面发行 MUST 默认只面向 GitHub Releases，保留已有独立数据，不隐式发布 npm。

#### Scenario: 准备试用
- **WHEN** 构建 Apple Silicon 发行包
- **THEN** 生成带 Applications 链接、临时签名 Buildr.app 的 DMG 及 SHA-256，不上传

#### Scenario: 手动升级
- **WHEN** 用户准备替换应用
- **THEN** 仅对已核验且空闲的后台请求退出，未知或忙碌时不得确认可以替换

#### Scenario: 发布
- **WHEN** 已授权公开指定桌面版本
- **THEN** 上传已验收的原包为预发布，回读核对摘要，不改变 npm 渠道
