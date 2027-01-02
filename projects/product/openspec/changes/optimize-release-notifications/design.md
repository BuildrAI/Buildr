## Context
现有 `closeout-batch.ts` 已采用 SQLite 事务内收集多目标结果、完成后合并通知的模式。`bot-v2.ts` 的 `checkDeliveries()` 与 `wakeJob()` 已负责自动发布核查驱动。

## Goals / Non-Goals
- 保留各目标独立核查、独立落库和完整证据。
- 只增加通知合并表 `pending_release_notices` 与无状态 AI 汇总调用；不建任务依赖图、发版状态机、定制流程引擎或新调度器。
- 宿主不靠关键词分类异常类别，只记录结构化事实（核查结果、待交付缺口、已即时提醒标记、独立的会话归档结果/原因）。
- 不改问题卡片交互，不执行正式发布。

## Decisions
1. **二次复核规则对齐**：`release` 的 `review_result` 使用 `deliveryRule + recheckRule`，同时通过 `outcome` 保留 `publication`、`commitHistory`、`deliveryPlan`、`deliveryFact`、`tasks` 与 `coverageKeys`。
2. **发布结果与会话归档解耦**：`sessionOnly` 归档成功写 `visible: false` 内部记录，不再生成重复主聊答复；归档失败或暂缓明确提示“目标已完成，但关联会话暂未归档/暂不归档”。若该目标仍在未发送的发布批次中，归档异常记入批次字段一并由 AI 汇报；若批次已结束，则即时提示该会话异常。
3. **合并发送条件**：同一 `(scope, publication.identity)` 自动核查结果在事务内写入 `pending_release_notices`。当全部预计目标已落定（且无待决 `sessionOnly` 归档，或超时 `RELEASE_NOTICE_TIMEOUT_MS` 到期）时，以租约 `claimId` 独占领取批次，调用模型生成单条公开总结；超时先发时记录已汇报目标及摘要，后续完成只补报新增目标，不重复播报。
4. **即时反馈保留**：`manual`（`deliveryCheck`）以及自动核查中的 `decision` / `acceptance` 仍即时写入可见提示；并在批次内标记 `immediateNotified: true`，供 AI 汇总避免遗漏或重复。

## Risks / Trade-offs
- 汇总模型临时不可用时采用退避重试，达到有界上限后输出纯事实兜底通知，不丢失结果也不无限重试。
- `claimId` 租约保护并发唤醒不重复发送；服务切换中断时租约释放或过期后可由下一实例继续。
