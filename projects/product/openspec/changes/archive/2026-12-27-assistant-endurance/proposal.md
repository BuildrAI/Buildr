## Why
[任务说明](@task/assistant-endurance)：失败和空答复能同时显示交付，读取结果异常可能无限重试。

## What Changes
先核实原轮结果，再调用复核模型；读取异常纳入原有次数。补充长期隔离和重启验收。

## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `agent-bot`: 无有效结果不让模型决定交付。

## Impact
助手后台复核、集成测试和使用说明。不新增权限、接口或存储。
