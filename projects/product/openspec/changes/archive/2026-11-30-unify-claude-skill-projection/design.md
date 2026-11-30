## Context

Claude Code 项目技能仍经 .claude/skills 发现。Cindy 可在同一工作空间为标准技能生成兼容链接。

## Goals / Non-Goals

共用 .agents/skills 实体，通过逐技能链接供 Claude Code 发现。沿用原有规则和技能来源语义。

## Decisions

按技能及适配器真实内容核对共享投射。Claude Code 链接属于投射计划，写入同一锁保护范围。在有有效旧回执及完整文件证据时，迁移旧的 Claude Code 实体和回执。目标已是正确链接时复用，冲突不覆盖。

## Risks / Trade-offs

Windows 采用系统支持的目录 junction。保留无归属、修改过或目标漂移的现场。以实际平台可执行检查区分能力和入口是否被加载。
