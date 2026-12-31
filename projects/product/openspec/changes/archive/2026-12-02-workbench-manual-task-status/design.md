## Context

独立工作台以 `active` 和 `attention` 组成待验收或需决策状态。当前普通更新只允许原有向前流转。

## Goals / Non-Goals

- 给已读取详情的用户提供可发现、可确认的手动状态操作，并复用现有列表筛选。
- 让状态调整独立于旧客户端的普通更新及项目正式任务。
- 沿用现有存储结构。部署时机与自动流转不在此变更范围。

## Decisions

- HTTP `PATCH /api/v1/development-workbench/tasks/:id/status` 与 CLI `development-workbench change-status <id> --input JSON` 调用同一个应用操作。该操作仅接受已读版本、目标状态和必要说明，复用普通更新的版本条件写入。
- 待验收和需决策映射为进行中加对应的 `attention`；普通进行中及其它状态清理 `attention`。退出终态时延用已有 `result`，详情将其标为此前的结论。
- 完成和取消沿用结论输入限制。保留已有状态、列表视图、可访问性检查和关联字段。

## Risks / Trade-offs

- 已结束任务重新出现时需要清楚区分当期状态和已有结论。详情保留当前验收提示及对应筛选，旧结论仅作记录。
- 对话和详情可能同时操作同一任务。使用各自实际读取的版本，冲突后先刷新。
