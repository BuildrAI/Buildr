## Why
[任务说明](@task/bot-session-coordination)。批量收尾分散、已有验收被重复报警。短时释放受限会话，实际对话缺少可观察缓存统计。
## What Changes
复用消息和目标批次协调结算。稳定会话保留，缓存亲和性与线程隔离分开。通用对话展示真实缓存用量。
## Capabilities
### Modified Capabilities
- `agent-bot-v2`: 收尾和会话生命周期
- `agent-conversations`: 对话累计缓存
## Impact
工作台、Harness、Harness Web。无新增用户管理对象或决策角色。
