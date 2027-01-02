## Context
执行对话（Harness）持有请求与接受回执，助手存储（`assistant.sqlite`）维护 `messages` 顺序与 `job.openQuestions`（仅保留 `pending` 与 `unknown`）。主聊已有 `.bot-feed`、`.bot-requests`（审批卡片）、`.bot-activity-strip` 与 `.bot-composer`，以及 `operationLedger` 提供的防重复提交与未知回执对账机制。

## Goals / Non-Goals
- 目标：完全兑现 `prototypes/index.html` 的布局、视觉变量、交互节奏与状态留存；复用现有后端 `control` (`action: 'reply'`) 协议与 `operationLedger`，不引入模拟数据或第二套状态库。
- 非目标：不改变 `approval` 卡片、深度讨论、任务完成判定或执行端 Harness 协议；不执行发版演示操作。

## Decisions
1. **后端确认气泡幂等追加（`assistant-store.ts`）**
   - 保留原 `question:<sha256>` 消息行与不可变 `seq` 以兼容历史查询和现有断言，但 `pending` / `unknown` 状态以及已生成新确认气泡的 `answered` 状态将原行 `visible` 设为 `false`，避免在消息流与停靠区间重复渲染；变为 `expired` 时将原行设回 `visible: true`，确保请求失效仍可追溯。
   - 当某问题首次进入 `answered`（以 `observeQuestions` 校验到 Harness 已接受回执为准）时，在同一 SQLite 事务中以确定性 ID `confirm:<decision.id>` 调用 `append()`（`INSERT OR IGNORE`）向 `messages` **末尾**追加一条确认气泡：`{ id: 'confirm:' + id, role: 'notice', visible: true, confirmation: true, decision, task: job.id, goal: job.goal, text }`。
   - 由于 `confirmation: true` 且 `visible: true`：`inChat()` 允许展示、`alertsReader()` 不产生未读 `NEW` 提醒、`latestAlert()` 不触发通知，且 `seq` 始终位于提交/确认时刻的主聊最末尾，刷新后仍可见且绝不重复追加。
   - 升级前已存在的旧 `answered` 历史记录（无对应 `confirm:` 消息）仍保持原 `visible: true`，不丢失历史展示。

2. **前端纯逻辑抽离（`question-draft.ts`）**
   - 将多题作答判定、已答计数、首道未答题索引、答案序列化（兼容单选、多选、自定义文本及单题无 `questions[]` 兜底）、草稿合并以及确认气泡摘要提取抽离为纯 TypeScript 模块 `question-draft.ts`，供组件与 Node 单元测试共用。
   - 答案提交结构严格复用 `ConversationRequest` 与 Harness 既有协议：
     - 有 `request.questions` 时提交 `Record<string, string | string[]>`（单选为选项 ID 或自定义文本；多选为所选选项 ID 数组及可选自定义文本；自由回答题为文本）。
     - 无 `request.questions` 时提交单值（选项 ID 或文本）。

3. **停靠卡片组件（`QuestionDock` in `TaskQuestion.tsx`）**
   - 停靠在 `.bot-feed` 下方、`.bot-activity-strip` 与 `.bot-composer` 上方（`.bot-question-dock`）。
   - 多任务时顶部渲染待回答数量徽章与 `tablist` 标签（含各自 `已答/总题数` 进度徽章）；单任务时展示「待回答」与任务标题；右侧提供「收起 ▾」按钮。
   - 收起后渲染单行提示条 `.q-collapsed-bar`，保留待回答数量、当前任务标题、已暂存进度与「展开回答 ▴」入口，不影响主聊浏览与普通消息输入。
   - 卡片内：
     - 背景说明（`request.progress` / `request.description` / `item.questionTask`）默认折叠，按任务/问题 ID 记忆展开态。
     - 标题栏（仅非通用标题时展示）与 `1 / N` 步进指示、已答进度与可点击题号跳转药丸（`✓` 标识已答非当前题）。
     - 单选/多选选项卡片保持推荐标签（识别 ` (Recommended)` 后缀）与描述说明；支持 `allowOther` 自定义文本输入（保留光标位置，输入实时更新进度与按钮状态）。
     - 底栏提供「上一题」「下一题」、进度提示（未答完时可点击直跳第一道未答题，全部答完显示「全部 N 题已选」）与「确认提交」主按钮。
     - 等待回执期间（`submitting` / `busy` / `record.status === 'unknown'` / `unknown.includes(record.id)`）禁用提交并显示加载提示「等待回执…」或待确认提示，防止重复提交；明确失败保留草稿并展示错误提示允许重试。
   - 当用户从主聊标题栏待回答胶囊或任务面板「待回答问题」列表点击某问题时，直接选中对应任务标签并展开停靠卡片（不再弹出右侧抽屉）。
   - 主聊标题栏 `.bot-bar` 展示轻量待回答徽章（`N 个待回答`），点击可展开并聚焦停靠区。

4. **末尾合并确认气泡（`ConfirmBubble` in `TaskQuestion.tsx`）**
   - 对 `event.decision && event.confirmation` 渲染为右对齐的简短合并气泡（`.bubble-row.user` > `.bot-message.decision-confirm-bubble`），包含勾选图标、`已确认 · <任务标题>`、确认时间以及逐题 `问题：实际回答` 列表；不显示 `BubbleActions`。
   - 对 `expired` 原记录及升级前无 `confirmation` 的旧 `answered` 记录继续保留轻量 `QuestionSummary` 渲染，不丢失历史信息。

## Risks / Trade-offs
- **回执丢失 / 结果未知**：沿用 `operationLedger` 锁定该问题 ID，显示「待确认，请勿重复提交」，不自动重试，等待轮询或跨入口回执对账。
- **消息窗口与旧测试**：原 `assistant.test.ts` 中有一条断言验证消息总数 `before + 3`，因新增末尾确认气泡变为 `before + 4`，需同步更新并增加末尾位置、幂等性与失效恢复断言。
