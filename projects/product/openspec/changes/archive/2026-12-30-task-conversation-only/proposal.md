## Why
任务信息抽屉遮挡执行会话，并将异常恢复与列表管理操作藏在标题后。
## What Changes
移除抽屉，将操作归位到列表、消息和异常提示。保留无会话的阅读路径。
## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `assistant-job-reader`: 以执行对话作为详情并支持原消息定位。
## Impact
助手前端和浏览器验收；不迁移数据或改变控制协议。
