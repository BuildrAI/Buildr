# Delta Spec: workbench-session-continuity

## ADDED Requirements

### Requirement: 工作台任务支持多空间归属与老任务可证明推导
开发工作台任务必须（SHALL）支持显式关联 0 个、1 个或多个已登记工作空间，并在历史任务缺少显式工作空间字段时仅基于可证明的外键记录兼容归属，不得基于标题、文本描述或执行会话所在项目猜测归属。

#### Scenario: 显式配置多空间并在各空间独立筛选命中且全量去重
- **WHEN** 用户或客户端为工作台任务显式设置 `workspaceIds: [wsA, wsB]`
- **THEN** 服务端校并保留有效且去重的已登记工作空间标识
- **THEN** 按 `workspace=wsA` 或 `workspace=wsB` 查询列表时均返回该任务，按 `workspace=all` 查询时该任务仅出现一次

#### Scenario: 历史任务无显式工作空间时仅从正式任务与资料来源推导
- **WHEN** 历史任务未存储 `workspaceIds` 字段，且仅关联了属于工作空间 `集鲜` 的任务资料（无 `formalTasks` 关联）
- **THEN** 该任务的有效工作空间包含 `集鲜`，按 `workspace=<集鲜id>` 查询必须返回该任务
- **THEN** 即使该任务同时绑定了安装于其他空间的执行会话或标题包含其他空间名称，也不得将其推导进那些空间

#### Scenario: 无法证明归属的任务进入未关联视图
- **WHEN** 任务既未显式设置工作空间（或显式设为空数组 `[]`），也不存在任何 `formalTasks` 或 `materials` 工作空间外键
- **THEN** 该任务在 `workspace=unassigned` 视图下可见，且列表中保留清晰的未关联标识

### Requirement: 列表支持工作空间组合筛选及需人处理置顶分页
开发工作台列表查询与深链接定位接口必须（SHALL）支持按工作空间（`all`、`unassigned` 或具体工作空间标识）、状态视图与关键词组合筛选、分页统计与需人处理优先排序。

#### Scenario: 未结束视图下需人处理任务置顶并随分页输出维度计数
- **WHEN** 客户端查询 `status=open` 且包含多条有 `attention` 与普通进行中/待办任务
- **THEN** 列表响应中带有 `attention` 的任务排列在普通进行中与待办任务之前，并保持稳定的 `cursor` 翻页语义
- **THEN** 响应携带 `facets` 计数，反映当前条件与各工作空间、`unassigned`、`attention` 的匹配数

#### Scenario: 带工作空间参数的深链接定位优先保真或提示联动切换
- **WHEN** 客户端携带 `workspace`、`status` 与目标 `reference`/`id` 请求 `/api/v1/development-workbench/focus`
- **THEN** 服务端返回目标任务及其是否匹配当前状态/搜索/工作空间条件，供前端联动扩展筛选并支持返回原筛选条件
- **WHEN** 客户端未传入 `workspace` 参数请求 `/api/v1/development-workbench/focus`
- **THEN** 响应保持原有字段集合，不破坏既有 HTTP 契约调用方

### Requirement: 需我处理事项区分待验收与需决策
开发工作台进行中任务登记需人处理事项（`attention`）时，必须（SHALL）严格区分待验收（`acceptance`）与需决策（`decision`），防止普通无 `attention` 任务出现确认完成误操作。

#### Scenario: 区分 acceptance 与 decision 的变更与清理语义
- **WHEN** 对进行中任务登记 `attention: { kind: "decision", reason: "..." }`
- **THEN** `review`（「需我处理」）筛选命中该任务且详情展示决策提示
- **THEN** 完成、退回或提交决策清除 `attention` 后，该任务移出「需我处理」视图
