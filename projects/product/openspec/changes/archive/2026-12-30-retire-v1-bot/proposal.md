## Why
原助手和实例并行运行会留下第二套入口、轮询和数据归属。用户已指定迁移目标并要求退出原助手。

## What Changes
- **BREAKING** 移除无实例助手、串行调度、旧入口及说明。只展示已创建的实例。
- 保留独立工作台及共享行为，不对其他配置自动搬迁或删除记录。

## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `agent-bot`: 删除决策强度要求对原版助手的引用，保留实例行为。
- `agent-bot-v2`: 取消原助手并行运行与常驻列表要求。

## Impact
宿主注册、助手目录、测试和知识说明。已有实例身份、队列与接口不变。
