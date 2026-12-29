## Why

V1 等待同一批的答复、决策和周期唤醒。长决策会拖住接下来的聊天。已有助手正在使用，不应拿日常数据验证新调度。[任务说明](@task/agent-bot-v2)

## What Changes

增加独立的 V2 入口、同功能实例、受限双会话与事件调度。不改变默认入口、V1 存储或专业执行授权，无破坏性迁移。

## Capabilities

### New Capabilities

- `agent-bot-v2`：多实例、转述、持续会话、追加、恢复和 V1 行为对照。

### Modified Capabilities

无。现有 `agent-bot` 保持不变。

## Impact

Development 主程序、Web、Harness 受限生成与对应测试。无需新增服务。不做助手类型、跨助手通信、流式气泡或 V1 迁移。
