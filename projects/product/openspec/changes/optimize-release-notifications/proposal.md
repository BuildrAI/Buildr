## Why
自动发版核查（`buildr.delivery-event/v1`）目前逐目标向主聊发送可见 `notice`，自动归档（`sessionOnly`）成功后又再次发送一条可见 `assistant` 答复，导致逐目标播报和重复发送；同时 `release` 二次复核缺少完整发布判定规则，且已完成目标的后续会话归档失败时仍提示“未确认目标已完成”，混淆了发布结果与会话处理问题。

## What Changes
- 保持各待交付目标独立核查架构及其完整证据。
- 补齐 `release` 二次复核（`review_result`）的发布判定规则（`deliveryRule` 与 `recheckRule`）及候选建议核对说明，并保留 `publication`、`commitHistory`、`deliveryPlan`、`deliveryFact` 与 `tasks`。
- 区分发布结果与后续会话归档问题：`sessionOnly` 归档成功静默记录，不再重复发送主聊答复；归档暂缓或失败时明确表述为“目标已完成，但关联会话暂未归档/暂不归档”。
- 复用事务收集思路新增 `pending_release_notices`，按空间与 `publication.identity` 合并自动发版核查的结构化事实；在全部预计目标核查结束或超时时，由 AI 统一组织一条主聊汇报（含已完成、仍待交付、异常及仍在进行中的目标）；超时先发后不重复播报已汇报目标。
- 待用户决定、待验收及用户主动发起的 `manual` / `deliveryCheck` 核查仍即时反馈。

## Capabilities
### Modified Capabilities
- agent-bot-v2

## Impact
限定于主程序 workbench 的发版复核、归档提示、通知合并存储与汇报调用。不改问题卡片交互，不新增定制流程引擎、发版状态机或调度器，不执行正式发布。
