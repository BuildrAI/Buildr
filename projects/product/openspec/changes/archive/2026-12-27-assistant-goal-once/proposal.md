## Why
补充会丢失右栏浏览位置，成功发送后残留的引用还可能误导下一条指令。
## What Changes
保留目标列表，引用只随一次成功发送消耗，失败可重试。
## Capabilities
### Modified Capabilities
- `agent-bot`: 目标引用生命周期。
## Impact
助手前端与托管浏览器回归，不改变消息协议或历史。
