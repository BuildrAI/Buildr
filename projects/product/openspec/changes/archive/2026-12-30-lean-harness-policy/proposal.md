## Why
[任务说明](@task/lean-harness-policy)：固定汇总要求与自定义简洁表达冲突，非 DSH 会话也收到专用命令说明。

## What Changes
- 以结果核实替代重复汇报，保留分阶段工具说明。
- 隔离 DSH 指令，控制参数按需读取。

## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `agent-conversations`: 精简公共策略和控制前缀。

## Impact
Harness 工作对话及控制 CLI；不更改用户设置、原生权限或界面。
