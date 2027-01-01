## Why

讨论窗口重排后，助手标题栏仍和主聊一起被遮罩并禁用，无法直接使用顶部入口。需要让遮罩与真正被讨论替代的内容范围一致。见[任务说明](@task/discussion-window-layout)。

## What Changes

- 仅覆盖并隔离助手标题栏下的主聊内容，保留顶部工具和两侧区域的正常交互。
- 保留独立草稿、主聊未读与返回操作。无破坏性变更。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `agent-bot`：明确深度讨论层的视觉与交互边界。

## Impact

涉及助手界面、托管会话回归与讨论使用说明；不修改会话数据、提示词或交办流程。
