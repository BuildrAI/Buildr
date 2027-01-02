## Why
右侧全高抽屉作答需要离开主聊上下文，且确认后原位更新容易被后续消息淹没。按用户确认的原型（`prototypes/index.html`），将任务提问改为停靠在主聊输入框上方的单卡轻量卡片，并在回执确认后于主聊末尾追加一条简短合并气泡。

## What Changes
- **主聊停靠问题卡片**：取代该场景的右侧全高抽屉（`QuestionPanel`），直接在主聊输入框上方渲染停靠区 `.bot-question-dock`。
- **背景默认折叠与收起留存**：任务背景说明默认折叠且按任务记忆展开态；收起卡片后变为单行提示条，保留待回答任务数量与当前已暂存答题进度。
- **多题 1/N 步进与统一提交**：多道问题支持上一题/下一题与题号直跳，点击选项不自动跳题；全部题答完才启用「确认提交」，统一提交。
- **多任务单卡切换与草稿保留**：多个任务提问时只展开一张卡片，顶部标签切换任务时分别保留选项草稿、自定义输入、背景折叠态与当前题号。
- **防重复提交与末尾确认气泡**：提交等待回执期间锁定提交控件防止重复提交，未知待确认状态不重发；确认回执到达后移除停靠卡片，并由后端在主聊最末尾幂等追加一条简短的合并问答气泡（刷新可见，不触发未读提醒）。
- 原型中的发版任务和模拟回执仅供交互演示，不执行实际发布。

## Capabilities
### Modified Capabilities
- `buildr-web-client`: 主聊任务问题与决策留存

## Impact
- `services/buildr/src/modules/workbench/persistence/assistant-store.ts`（及集成测试）
- `services/buildr-web/src/features/workbench/assistant/`（`TaskQuestion.tsx`、状态纯逻辑模块、`AssistantSurface.tsx`、`assistant.css` 与单元测试）
- 不改变审批（`approval`）卡片、深度讨论流程或任务完成判定。
