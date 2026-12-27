## Why
助手把执行会话的起始空间写成文件边界，导致已授权跨库工作被拒绝或重复派发。

## What Changes
按实际目标和授权约束分工，统一首发、追加、补办和收尾指令。保留权限选择及单空间会话绑定。

## Capabilities
### Modified Capabilities
- agent-bot: 区分执行起点和操作范围。

## Impact
工作台助手调度与执行文本，不改变 Harness、附件转交或凭据权限。
