## ADDED Requirements

### Requirement: 自动识别 Claude Code 技能兼容配置

Buildr MUST 区分使用标准技能兼容链接的 Claude Code 规则桥与独立的 Claude Code 受管投射。

#### Scenario: 标准投射与 Claude Code 兼容链接共存

- **WHEN** 工作空间有受管标准投射，且 Claude Code 技能目录包含经过检查的同工作空间标准技能兼容链接
- **THEN** Buildr MUST 忽略 Claude Code 规则桥作为独立 Claude Code 投射的证据

#### Scenario: 保留独立 Claude Code 投射识别

- **WHEN** 工作空间存在 Claude Code 原生受管技能或投射回执
- **THEN** Buildr MUST 继续识别 Claude Code 投射，包括同时存在兼容链接的情况
- **AND** Buildr MUST 保留显式 Claude Code 选择及独立规则桥的原有行为
