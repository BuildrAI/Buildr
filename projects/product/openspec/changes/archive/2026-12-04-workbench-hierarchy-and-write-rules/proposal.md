# 变更提案：优化 Buildr 工作台极简信息层级与写入规范

## 为什么做
当前开发工作台在高频使用下存在信息密度与阅读层级问题：
1. **任务列表噪音过高**：每行标题下方堆叠截断的预期结果描述、多余提示文字或「N 份资料」计数，干扰快速扫视；
2. **任务详情首屏被工程细节淹没，纯文本墙打架**：多份历史资料、执行会话、关联正式任务与长段预期背景全部平铺展开，同时无格式长文本在宽/窄栏挤成文本墙，重复信息反复出现；
3. **写入规范不够收紧**：工作台 CLI 帮助、内置技能与文档需要明确 `progress` / `nextStep` 作为当前态人话快照、支持清晰 Markdown 要点，`expected` 写用户目标与通过口径，同主题资料原位复用。

## 做什么
按照极简日常骨架实施改造，**100% 保留全部日常基本功能与底层 API/CLI 契约**：
- **任务列表极简**：每行干干净净只保留清晰标题、状态标签、所属工作空间，以及右侧高频操作（`打开会话 ▾` + `加到对话`），彻底去掉截断描述、资料份数和行内碎提示；
- **任务详情极简**：
  1. **顶部身份与高频操作栏**：呈现标题、状态、所属空间，并直接提供 `加到对话`、`打开会话`（单条直开/多条下拉并标 PR 跟进）、`编辑`、`开始处理`/`完成` 及 `···`（修改状态、标记待验收/需决策、取消、复制链接）；
  2. **等待处理/结论条与清爽 Markdown 正文**：等待确认卡与 `进展`/`下一步`/`预期结果`/`此前与完成结论` 全部安全接入 `MarkdownHost`（兼容旧纯文本换行、编号列表、加粗与代码）；消除 `下一步` 与 `验收/决策原因` 或 `进展` 的逐字重复；存在进展/行动内容时将超长 `预期结果` 默认收起为一行可展开；
  3. **底部三行默认折叠收口区**：将 `执行会话`、`关联空间任务`、`任务资料` 收拢至详情底部统一且低调的三行折叠区，默认全部收起，右侧分别常驻直达操作 button（`关联会话`、`关联空间任务`、`添加资料`），一击即用；
- **写入规范配套（Buildr 侧）**：更新 `development-workbench` CLI help、`agent-operations.md`、`task-finish/SKILL.md`、`development-bot-handoff.md` 及弹窗占位提示。

## 影响范围
- `projects/product/services/buildr-web/src/features/workbench/`（`DevelopmentWorkbenchPage.tsx`、`development-workbench.css`、`WorkbenchMarkdown.tsx`、`ExecutionSessionSection.tsx`、`FormalTaskSection.tsx`、`WorkMaterialsSection.tsx`、`development-workbench-presentation.ts`）
- `projects/product/services/buildr-web/test/development-workbench-presentation.test.mjs`
- `projects/product/services/buildr/src/modules/workbench/interfaces/development-workbench.ts`
- `projects/product/services/buildr/resources/runtime/skills/buildr/references/agent-operations.md`
- `projects/product/services/buildr/resources/workspace/skills/buildr/task-finish/SKILL.md`
- `projects/product/knowledge/docs/flows/development-bot-handoff.md`
- `projects/product/services/buildr/test/e2e/workbench-journey.ts`
