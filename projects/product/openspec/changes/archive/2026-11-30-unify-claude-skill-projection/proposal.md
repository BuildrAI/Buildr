## Why

标准技能目录和 Claude Code 实体投射并存时，宿主创建的兼容链接会与 Buildr 对同名技能的写入计划冲突。

## What Changes

Buildr 为标准和 Claude Code 受管技能共享一个实体目录，按技能为 Claude Code 提供链接。旧版受管目录在所有权可证时迁移，本机自有技能继续由其所有者维护。

## Capabilities

### Modified Capabilities

- `workspace-first-runtime-projection`：统一标准和 Claude Code 的技能实体及发现入口。

## Impact

影响 Buildr 的技能投射、旧版回执迁移和运行时检查。规则和其他独立厂商目录沿用现有入口。
