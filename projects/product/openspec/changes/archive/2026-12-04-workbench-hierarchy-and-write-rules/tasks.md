## 1. OpenSpec 与设计准备
- [x] 1.1 更新 `workbench-hierarchy-and-write-rules` OpenSpec 变更与 `daily-workbench` delta spec 为极简日常骨架（完整保留基本功能，不做花哨脑补设计）
- [x] 1.2 清理上一轮跑偏的本机原型文件并保持规范工作区 `dev` 洁净

## 2. 工作台极简重排（前端）
- [x] 2.1 更新 `development-workbench-presentation.ts` 纯函数并新建安全渲染的 `WorkbenchMarkdown.tsx`（移除 `CollapsibleText.tsx`）
- [x] 2.2 改造 `DevelopmentWorkbenchPage.tsx`：列表极简仅留标题/状态/空间与动作；详情顶部常驻高频操作栏，正文改为去重与 Markdown 排版并按需折叠超长预期
- [x] 2.3 统一改造 `ExecutionSessionSection.tsx`、`FormalTaskSection.tsx`、`WorkMaterialsSection.tsx` 为底部三行默认收起且右侧操作常驻的一击即用收口区
- [x] 2.4 更新 `development-workbench.css`：收敛列表、Markdown 排版、柔和长进展渐隐与宽窄屏无溢出样式

## 3. Buildr 侧写入规范配套
- [x] 3.1 保持并核对 `development-workbench.ts` CLI help 写入说明
- [x] 3.2 保持并核对内置技能 `agent-operations.md`、`task-finish/SKILL.md` 与 `development-bot-handoff.md`

## 4. 测试、预览与真实数据验收
- [x] 4.1 更新前端单元测试 `development-workbench-presentation.test.mjs` 与工作台 E2E `workbench-journey.ts`
- [x] 4.2 执行前端构建、静态检查、单元测试、后端工作台集成测试及浏览器 E2E（`workbench`）
- [x] 4.3 启动独立托管开发预览并注入真实工作台只读副本，完成宽屏与 Cindy 460px 窄屏鼠标交互与截图审查（不合入 `dev`、不替换 `4458`）
