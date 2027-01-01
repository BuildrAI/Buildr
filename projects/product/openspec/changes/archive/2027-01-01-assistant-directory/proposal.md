## Why
目录变动曾让三个角色丢失原生线程与已建立的上下文。
## What Changes
从线程身份中移除目录，每个角色独立追加变化。派发前按实时范围验证。
## Capabilities
### Modified Capabilities
- `agent-bot-v2` 目录更新与原生会话复用
## Impact
工作台助手、原生 Harness 和用量诊断。无需迁移业务数据。
