## Why

仅隐藏助手或移除目录会遗漏跨空间执行历史、计划和离线消息，且旧写入可能重建数据。见[任务说明](@task/delete-assistant)。

## What Changes

- 助手设置增加影响预览、名称校验和私有成果确认。执行中阻止删除，不自动取消。
- 对独占数据实施可恢复清理与回读，保留工程和共享资源。客户端依据删除标记收敛，允许空列表。

## Capabilities

### Modified Capabilities
- `agent-bot-v2`: 单个助手永久删除、保护与恢复语义。

## Impact

Buildr 工作台与计划、Harness 会话与附属存储、Web 设置和客户端存储；无需修改正式任务及工作空间数据。
