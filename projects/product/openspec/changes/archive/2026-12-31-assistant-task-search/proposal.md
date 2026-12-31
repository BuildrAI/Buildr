## Why

助手的活跃和归档任务积累后，很难只凭标题逐行找回一次执行。普通对话搜索面向不同范围，不能用它的全局结果替代当前助手的任务。见[任务说明](@task/assistant-task-search)。

## What Changes

- 在任务分组旁按需展开搜索，支持按工作空间缩小范围、清空、退出和查看消息命中片段。
- 只检索当前实例任务及其准确绑定的会话；沿用列表的分组、排序、标识和打开方式。无破坏性变更。

## Capabilities

### New Capabilities

### Modified Capabilities

- `agent-bot`：助手任务列表可按普通对话的交互和匹配方式搜索。

## Impact

Buildr 实例只读接口和任务页、Harness 的限定会话匹配与网页搜索组件。无需迁移，不改变普通对话或深度讨论入口。
