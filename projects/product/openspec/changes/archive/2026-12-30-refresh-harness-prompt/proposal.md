## Why
自定义提示词变化一律重建会话，导致可避免的历史交接与缓存损失。

## What Changes
新轮自动应用当前配置，按原生恢复能力复用或交接，不增加确认。

## Capabilities
### Modified Capabilities
- `harness-system-prompt`: 旧会话自动更新。

## Impact
Harness 会话选择、原生恢复和按轮记录。
