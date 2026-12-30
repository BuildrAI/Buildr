## Context
请求不是会话。
## Goals / Non-Goals
复用已有读数通道，不新增模型调用或计量器。
## Decisions
Codex 取 total，DSH 取 tokenUsage；替换而非求和，忽略旧汇总。
## Risks / Trade-offs
原生接口缺报时显示暂无，不用网关填补。
