# Bot 产品模式

Bot 是用户的协作入口。用户与 Bot 确认目标、范围和验收条件，Bot 决定何时委托执行，核对成果后向用户回报。用户可以沿工作台的记录追到对应项目、执行会话和验证证据。

![Bot 产品模式的职责与关系](../../archify/flows/development-bot-handoff.html)

## 谁负责什么

- **Bot** 与用户达成共识，决定委托，复核交付。遇到超出已确认范围的决定时，回到原对话请用户确认。
- **handoff（调度）** 保存委托的受理记录，选择目标项目和执行 session。同一事项有补充时，优先定位原任务和原 session，投递或追加请求，接收回执并接续处理。宿主可以承载这一职责。
- **工作台** 持续记录目标、任务、进展、下一步由谁处理，以及成果和证据入口。任务可以接续，也可以关联多个 session。
- **项目** 提供执行所需的规则、代码和交付环境。
- **session（Agent 执行）** 是 Agent 在项目中展开一次执行的现场。Agent 按项目规则工作，交回成果和验证证据。执行结束后，目标和任务记录仍可继续更新。

## 两种产品模式

| 模式 | 用户怎样推进工作 |
| --- | --- |
| Session（对话）产品模式 | 用户直接找 session，逐步指挥执行，自行切换 session 并复验结果。 |
| Bot 产品模式 | 用户从 Bot 交代目标，Bot 借助 handoff 协调执行与回报。用户仍可追到具体项目和 session。 |

## 一次交付怎样接续

用户请 Bot 修复订单导出的日期格式。执行中，用户补充旧订单也要兼容。Bot 通过 handoff 把补充追加到原任务，接续原 session。Agent 在项目中提交改动和新旧订单的验证证据。Bot 按验收条件复核，在工作台记录「改动已交付，生产环境待部署」，标明下一步由谁处理，并把成果和验证链接带回原对话。

[工作台与会话关联](../../../openspec/specs/workbench-session-continuity/spec.md) · [交付说明与代码外准备](../../../openspec/specs/agent-task-workflows/spec.md#requirement-开发收尾-must-give-a-deployment-handoff-based-on-observed-delivery) · [项目收尾与资源清理](../architecture/task-system.md#收尾把成果交到约定位置)
