## Why
交办请求未到达时，刷新也无法恢复操作。单次查询缺失不能排除迟到写入。

## What Changes
同助手核对未登记后原子封存操作标识，允许用户重新确认，不重发。

## Capabilities
### Modified Capabilities
- `agent-bot`: 深度讨论交办恢复。

## Impact
助手操作回执表、认证接口和网页会话账本。
