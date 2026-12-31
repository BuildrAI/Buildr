## Why

受限请求遭上游限流会表现为复核中断。临时附件会话缺报会覆盖常驻读数。两次判断对工程交付条件使用的依据不同。

## What Changes

在原受限生成请求内处理明确的 429。让复核和决策按相同依据区分本轮缺口与后续交付条件。仅常驻线程更新底栏。

## Capabilities

### Modified Capabilities

- agent-bot-v2
- agent-bot

## Impact

Codex 受限文本、工作助手回执、原生缓存详情及验证。不恢复未确认的工程操作。
