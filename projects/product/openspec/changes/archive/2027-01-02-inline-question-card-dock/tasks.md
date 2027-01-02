## 1. 规划与原型归入
- [x] 1.1 将用户确认原型保存至 `openspec/changes/inline-question-card-dock/prototypes/index.html`
- [x] 1.2 完成 OpenSpec `proposal.md`、`design.md`、`specs/buildr-web-client/spec.md`、`tasks.md` 并通过严格校验

## 2. 后端确认气泡幂等追加
- [x] 2.1 在 `services/buildr/src/modules/workbench/persistence/assistant-store.ts` 中调整问题记录保存逻辑：pending/unknown 及已转写确认气泡的 answered 原行设为 `visible: false`，expired 恢复 `visible: true`，并在首次进入 answered 时幂等向末尾追加 `confirm:<decision.id>` 合并确认气泡（`confirmation: true, visible: true`）
- [x] 2.2 更新 `services/buildr/test/integration/assistant.test.ts` 验证末尾追加、幂等去重、原记录留存、失效恢复及重启持久化

## 3. 前端停靠卡片与末尾确认气泡
- [x] 3.1 新增 `services/buildr-web/src/features/workbench/assistant/question-draft.ts` 抽离多题草稿、进度统计、未答题跳转、答案序列化、推荐标识识别与确认气泡摘要纯函数
- [x] 3.2 重构 `services/buildr-web/src/features/workbench/assistant/TaskQuestion.tsx` 实现 `QuestionDock`（停靠卡片、收起条、多任务标签、背景折叠、1/N 步进、自定义回答、提交防重与错误提示）与 `ConfirmBubble`（末尾合并气泡），保留 `QuestionSummary` 供失效及旧记录回顾
- [x] 3.3 更新 `services/buildr-web/src/features/workbench/assistant/AssistantSurface.tsx` 接入 `QuestionDock`、移除右侧 `QuestionPanel` 抽屉、在主聊标题栏添加待回答徽章、渲染末尾 `ConfirmBubble` 并联动任务入口定位展开
- [x] 3.4 更新 `services/buildr-web/src/features/workbench/assistant/assistant.css` 落地原型视觉样式、窄屏适配与动画（尊重 `prefers-reduced-motion`）
- [x] 3.5 新增 `services/buildr-web/test/question-draft.test.mjs` 覆盖多题进度、草稿保留、单多选/自定义输入序列化、无 `questions[]` 兜底及推荐后缀解析

## 4. 知识影响核对与验证
- [x] 4.1 核对本次改动对 `projects/product/knowledge/` 的影响（无新增模块或跨服务契约变化，无需更新长期知识地图）
- [x] 4.2 运行前端单元测试、类型检查、生产构建及后端相关集成测试
