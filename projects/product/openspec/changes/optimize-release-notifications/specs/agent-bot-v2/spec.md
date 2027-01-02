## ADDED Requirements

### Requirement: 发版核查统一汇总与即时反馈
系统 MUST 保留各待交付目标的独立发布核查与完整证据。自动发布核查的二次复核（`review_result`）MUST 持有与首轮复核一致的发布判定规则与发布依据。针对同一空间与同一发布事件的自动核查，系统 MUST 在事务内收集结构化结果，并在全部预计目标结束或达到发送超时后，由 AI 在主聊统一汇报一次已完成、仍待交付（含 `pendingDeliveryGoals`）、异常及仍在进行的目标；不得逐目标播报或重复发送已汇报的发版结果。宿主 MUST NOT 通过关键词推断异常类别，MUST NOT 另建发版状态机、依赖图或调度器。真正阻塞（含无需用户决定的 `outcome === 'gap'` 或 `verdict === 'wait'` 且 `blocked: true`）、待用户决定、待验收及用户主动发起的核查（`deliveryCheck`）MUST 继续即时反馈。已完成目标的后续会话归档成功 MUST 静默记录；归档暂缓或失败 MUST 与发布结果明确区分，不得误报为目标未完成。

#### Scenario: 多目标自动发布核查合并汇报
- **WHEN** 同一空间收到同一 `buildr.delivery-event/v1` 发布记录，且多个待交付目标分别独立核查结束
- **THEN** 每个目标独立保存发布结果与证据，主聊不逐目标播报，而是在批次完成后由 AI 发送一条统一总结

#### Scenario: 发布已完成但后续会话归档失败
- **WHEN** 目标已完成发布确认并写入交付事实，随后 `sessionOnly` 会话归档失败或暂缓
- **THEN** 发布结果保持已完成，归档成功时不重复发送主聊答复；归档失败或暂缓明确说明“目标已完成，但关联会话暂未归档/暂不归档”，不误报为未确认目标已完成

#### Scenario: 超时先发且后续不重复播报
- **WHEN** 部分目标已完成自动发布核查，另一目标超过发送超时仍未结束
- **THEN** AI 先汇报已完成目标并说明仍待核查目标；剩余目标稍后完成时仅汇报新增结果，不重复发送已汇报目标

#### Scenario: 待决定、待验收与主动核查即时反馈
- **WHEN** 自动发布核查结论需要用户决定或本人验收，或用户主动发起单目标交付核查
- **THEN** 系统立即向主聊反馈，不等待同批其他目标完成；单目标仅需即时反馈且无其他目标或会话异常时，不重复生成第二条汇报

#### Scenario: 区分待交付目标的纳入状态、卡点与处理建议
- **WHEN** 发版后主聊生成统一汇总或即时反馈，且存在仍待交付或待处理目标
- **THEN** 系统基于客观 `release.history` 透出 `inclusion`（`included` / `partial` / `unknown`；自动发布中零提交纳入的 `excluded` 目标静默跳过，不核查、不发提示、不进汇总、不预告下次发版、不覆盖右侧进展）；汇报 MUST 明确区分「已纳入但无法完成最终核对」「部分纳入本次版本」与「尚不能确认是否纳入」，说清具体卡点且不把代码纳入等同于完成；需要用户介入时写明要做什么和从哪里操作，无需介入时直说「无需你处理」并标记 `informational: true`，前端对该类通知不叠加「请注意：」或「查看任务/查看目标」按钮；对已即时播报且无新增会话异常的条目，批次汇总 MUST 仅通过 `alreadyNotifiedTitles` 作简短不重复索引，省略冗余 `summary`/`gap`/`inclusionMissing`，不得重复播报相同结果、卡点和处理指引

#### Scenario: 二次复核使用发布规则和完整依据
- **WHEN** 自动发布核查进入 `review_result` 二次复核
- **THEN** 模型输入同时包含发布判定规则（含 `deliveryPlan`、`upgradeRequired`、`needsAcceptance`、`keep`、`coverage` 与 `needsUser` 说明）以及 `publication`、`commitHistory`、`deliveryPlan`、`deliveryFact`、`tasks` 和 `coverageKeys`

#### Scenario: 批次建立前已核查同版本的目标不再误报为待核查或超时
- **WHEN** 某目标在当前发布批次建立前已对同一 `publication.identity` 记录 `deliveryPlan.checked` 或 `deliveryFact.publication.identity`，随后另一目标触发该版本的批次收集
- **THEN** 系统 MUST 将该已核查目标排除出 `pendingGoals`，不得因此等待超时或将其误报为未知/仍在核查/超时，也不得重复播报；真正尚未对该版本得出结论的目标仍按原有等待与超时机制汇报；已收齐全部真实待核目标时 `timedOut` MUST 为 `false`
