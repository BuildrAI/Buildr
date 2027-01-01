## Why

底栏只反映当前会话。排查缓存波动和压缩影响需要逐条翻阅历史。

## What Changes

按助手提供只读用量、会话和调用明细，记录原生线程新建、压缩完成与压缩后首轮。

## Capabilities

### Modified Capabilities

- agent-bot-v2: 补齐分阶段观测和用量汇总。

## Impact

受限 Harness 事件、助手本地指标、授权查询接口和工作台底栏。
