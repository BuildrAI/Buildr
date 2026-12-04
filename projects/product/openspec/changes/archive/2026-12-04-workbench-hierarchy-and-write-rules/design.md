# 设计说明：极简版开发工作台与写入规范

## 上下文与设计原则
- **极简做减法、基本功能零损耗**：工作台日常核心动作是「筛选定位任务 -> 打开会话/加到对话 -> 看清状态、进展与待办 -> 按需维护关联会话、关联空间任务和资料」。去掉花哨卡片和冗余碎片文本，但所有基础能力保持一击可达。
- **不破坏既有兼容与无障碍**：保持 `h2`/`h3` 与有效 HTML5 `<h3 className="development-dock-title"><button ...>` 披露语义、`li.development-association-row` 结构、`···` 菜单与 Cindy 460px 窄栏零横向溢出。

## 关键实现决策

### 1. 纯展示逻辑抽离（`development-workbench-presentation.ts`）
- `formatLocalMaterialMeta(material, taskWorkspaceIds, workspaceNames)`：消除「本地」、单同源工作空间与默认 Markdown 的冗余元标签；「放大阅读」弹窗保留完整出处。
- `partitionWorkMaterials(materials, links, limit = 3)`：资料倒序优先、链接在后，展开任务资料后超过 3 份将历史条目折叠进 `展开其余 N 份历史资料`。
- `orderExecutionSessions(sessions, pullRequests)` 与 `hasActiveSessionPullRequest(...)`：有「跟进中」PR 的会话优先、其余按最近倒序排列，供详情顶栏 `打开会话` 与底部 `执行会话` 列表使用。
- `shouldShowNextStep(task)`：当 `nextStep` 在归一化空白与末尾标点后与 `active` 态 `attention.reason` 或 `progress` 逐字相同时隐藏重复区块。
- `shouldCollapseExpectedByDefault(task)`：若任务已有进展/下一步/等待原因/结论之一且 `expected` 超过 160 字或 3 个非空行，则默认收起为一行可展开标题；无其他正文或短文本直接展开。
- `prepareWorkbenchMarkdown(raw)`：保留围栏代码块、Markdown 列表/表格/标题/引用原貌，同时把旧纯文本中的连续普通换行转换为标准 Markdown 硬换行，避免整段粘连。

### 2. 安全 Markdown 正文渲染（`WorkbenchMarkdown.tsx`）
- 复用无 `innerHTML` 的 `MarkdownHost`（`headingOffset: 3`），支持可选 `maxHeight`（例如长 `progress` 为 `260px`），通过 `useEffect` + `ResizeObserver` 测量真实渲染高度后决定是否柔和渐隐并显示 `展开全部/收起`。

### 3. 列表、详情与底部三行收口区
- **极简列表（`WorkRows`）**：仅呈现任务标题、状态标签、所属工作空间，以及右侧 `打开会话 ▾` / `加到对话`；不展示截断 `expected`、资料份数或行内提示。
- **详情顶栏**：呈现标题、状态、工作空间，直接排列 `加到对话`、`打开会话`、`编辑`、`开始处理`/`完成` 及 `···`（状态流转/标记待验收/标记需决策/取消/复制链接）。
- **正文区**：依次为 `进展`、`下一步`（非重复时）、`预期结果`（超长且非唯一正文时默认折叠），全部使用 `WorkbenchMarkdown`。
- **底部关联与资料收口区（`.development-detail-dock`）**：`ExecutionSessionSection`（含 `关联会话`）、`FormalTaskSection`（含 `关联空间任务`）、`WorkMaterialsSection`（含 `添加资料`）统一默认收起为紧凑行，左侧整行可点展开，右侧主动作按钮始终常驻可见；新增关联或打开搜索时自动展开并立即反馈。

### 4. 写入规范同步
- 表单占位符、CLI help（`development-workbench.ts`）、技能文档（`agent-operations.md`、`task-finish/SKILL.md`）与流程知识（`development-bot-handoff.md`）统一倡导：当前态人话快照覆写收敛（支持简洁 Markdown 要点），`expected` 写用户目标，同主题资料原位更新不叠卡。
