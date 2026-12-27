## Why
用户明确撤销两轮助手任务重构，恢复以对话为入口的阅读方式。
## What Changes
撤回助手任务专用概况、检索、位置和样式，恢复原列表、归档与对话页签。不涉及工程任务或调度。
## Capabilities
### Modified Capabilities
- `assistant-job-reader`: 移除重构要求，记录原有入口行为。
## Impact
仅影响助手工作台任务前端及其配套测试。保留原有归档和独立改动。
