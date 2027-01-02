## Tasks
- [x] 新增 `persistence/release-notice-batch.ts`，并在 `assistant-store.ts` 接入 `pending_release_notices` 与事务内收集/会话结果更新接口。
- [x] 新增 `application/release-notice-summary.ts`，使用模型基于结构化事实组织单条统一汇报及有界兜底。
- [x] 更新 `assistant-goal-loop.ts`：补齐 `release` 二次复核规则与说明、修复重复 tag 文本、将自动发布核查接入批次记录、将 `sessionOnly` 归档成功改为静默且区分归档异常文案。
- [x] 更新 `assistant-archive.ts`：支持 `sessionOnly` 静默归档并保留逐会话幂等操作凭证，失败时区分“目标已完成，但关联会话暂未归档”。
- [x] 更新 `bot-v2.ts`：在现有 `checkDeliveries()`、`wakeJob()` 和 `step()` 路径触发 `flushReleaseNotices`。
- [x] 补齐单元与集成测试，运行验证（正在完成收尾交付与自举更新）。
