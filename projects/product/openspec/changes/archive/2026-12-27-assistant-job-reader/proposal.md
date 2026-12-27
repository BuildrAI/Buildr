## Why
助手工作台任务列表重复显示状态，执行详情的单一页签挤占阅读区域。
## What Changes
区分任务状态与进展，保持归档和返回位置，精简执行对话头部。
## Capabilities
### New Capabilities
- `assistant-job-reader`: 助手执行任务阅读
### Modified Capabilities
- `buildr-web-client`: 恢复工程任务原滚动规则。
- `task-reading-workbench`: 撤销误加的工程任务导航约束。
## Impact
仅助手任务面板。此前误改的工程任务以独立反向提交撤销，原规范随之复原。
