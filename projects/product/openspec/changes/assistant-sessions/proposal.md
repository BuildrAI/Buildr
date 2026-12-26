## Why
[任务说明](@task/assistant-sessions)：历史窗口每轮重复传输，撤回后旧要求仍会被反复引用，缓存无持续诊断。
## What Changes
按角色增量传输历史、维护目标有效要求和匿名用量统计。
## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `agent-bot`: 双角色上下文生命周期。
## Impact
工作台、Harness 无工具生成与开发诊断，不改变执行权限。
