# Bot 开发模式

在已配置的 Cindy 原对话交代目标，Bot 委托项目会话执行，复核后回原对话交付。

![委托、执行与查看入口](../../archify/flows/development-bot-handoff.html)

## 在哪里看

| 入口 | 能看到什么 |
| --- | --- |
| Cindy 原对话 | 原需求、需要你决定的问题、复核结论和可打开的交付物 |
| Buildr 开发工作台 | 本次任务的进展、资料、待办和待验收事项。可跳到项目正式任务或原执行会话 |
| 项目正式任务 · 原执行会话 | 正式任务保存目标、范围、状态和结果。执行会话保留实施过程、工具输出和证据 |

## 一次委托怎样走完

1. **交代目标。** 在原对话确认范围、交付位置和你能看到的通过条件。补充或纠正同一事项时，Bot 接续原任务和原执行会话。运行中且宿主支持时可插话，已排队的消息可尝试转为插话，其余沿用原会话队列。
2. **执行并回报。** Cindy 宿主把委托送到所选 Harness。执行会话在目标项目实施并提交成果和证据。工作台通过显式关联汇集查看入口。
3. **从原需求独立复核。** Bot 对照原需求、已确认的方案和通过条件，从用户实际入口核验结果与采用版本。失败时把入口、步骤、预期和实际交回原任务，修复后复验。超出原授权或需要你决定时回原对话确认。
4. **交付。** 按约定收尾并回读成果，Bot 在原对话给出结论和可打开的入口。涉及部署时，在交付说明标出各环境已启用、待启用或未核实的状态，以及 SQL、配置等代码外准备的已做、待做、顺序、接手人和验收动作。准备和部署按已有授权执行。

已配置的本机流程已有验收记录。换设备或宿主时，派发、插话、原会话续接及链接定位需在目标环境重新核对。

[工作台与会话关联](../../../openspec/specs/workbench-session-continuity/spec.md) · [交付说明与代码外准备](../../../openspec/specs/agent-task-workflows/spec.md#requirement-开发收尾-must-give-a-deployment-handoff-based-on-observed-delivery) · [项目收尾与资源清理](../architecture/task-system.md#收尾把成果交到约定位置) · [Cindy 派发、续办与回报实现](https://github.com/elevenching/cindy/blob/eed5feddc0b10b5aebf17599d0b5ed542b82bb74/apps/desktop/src/main/maker-ipc/buddyActivity.ts)
