## Context
目标记录用 attention（decision/acceptance）与 delivery（idle/keep）表达状态；调度此前只在有待决定时被要求给出处置结论。用户要求把当前状态和可选下一状态交给决策模型，由其决定下一状态。

## Decisions
宿主维护状态集合与转移表：active→[active,keep]、decision→[decision,active]、acceptance→[acceptance,active]、keep→[keep,active]，并把每个目标的当前状态与 next 组放进调度输入。调度输出必填 `state:[{goal,revision,next}]`，覆盖本批作用到的每个目标；`next` 必须在该目标的可选组内，版本须一致，未作用到的目标不得改变状态。宿主按结论落库：active 清 attention，keep 写 delivery，其余保持。解除待决定仍需本批消息与目标版本绑定（普通派发还需列入 instructionIds；收尾按单条消息绑定）。终态（completed/abandoned）仍由收尾归档与取消流程决定，避免模型凭空完成。

## Risks
模型可能选错或漏选；漏选与未知选项按无效决定反馈重试，未作用到目标改状态被拒。触发窗口紧张时提示变长，相应放宽压力测试模型窗口并保持断言。
