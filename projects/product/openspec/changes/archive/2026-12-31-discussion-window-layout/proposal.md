## Why

讨论窗口将菜单插在标题前，展开后遮住目标；交办按钮紧贴短标题，消息与工具难区分。需要让用户先看清主题和归属，再决定下一步。

## What Changes

- 主题、状态与目标组成一个标题区，更多操作和关闭移到右端。
- 按可交办、进行中和只读等状态安排操作，整理草稿、阅读区和窄屏留白。无破坏性变更。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `agent-bot`：调整讨论窗口的信息与操作层级，保留三个入口的菜单语义。

## Impact

仅修改助手前端和对应规范，不改讨论内容、提示词、交办、目标或归档规则。见[任务说明](@task/discussion-window-layout)。
