## Why
快速和标准属于同一模型的请求选项；切换不应迫使用户交接和重传历史。
## What Changes
兼容的网关档位按轮应用，保留当前会话。执行身份行去除档位，详情保留请求记录。
## Capabilities
### Modified Capabilities
- `agent-conversations`: 兼容服务档位与执行目标分离。
## Impact
影响对话选择、参与者匹配、网关绑定与执行摘要，不迁移历史。
