## Why
工作台显示的历史关联名可能与 Cindy 原会话标题不一致。手填会话和设备也容易关联到错误的目标。

## What Changes
- 优先显示已核对设备上的 Cindy 会话标题，保留显式改名和历史回退。
- 关联窗支持粘贴 Cindy 任务链接，也保留手填。

## Capabilities
### Modified Capabilities
- `workbench-session-continuity`：执行会话的显示和关联输入。

## Impact
涉及 Buildr 工作台界面、关联保存和现有 Cindy 本机桥接。无数据库结构迁移，旧桥接保留手填。
