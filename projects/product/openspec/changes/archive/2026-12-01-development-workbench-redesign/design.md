# 技术设计：开发工作台重设计

## 关键架构与契约决策

### 1. 工作空间归属解析与老任务兼容
- **显式归属优先**：`WorkTask` 新增可选字段 `workspaceIds?: string[]`。当创建或更新显式传入 `workspaceIds`（包括明确置为 `[]` 表示未关联）时，服务端按已登记工作空间列表校验并去重持久化；后续筛选与 `workspaces` 投影完全以该显式数组为准（`source: 'explicit'`）。
- **老任务可证明推导**：当历史记录未持久化 `workspaceIds`（即 `workspaceIds === undefined`）时，仅从持久化结构字段推导并去重：
  1. `formalTaskKeys[].workspaceId`
  2. `materials[].workspaceId`
  严格**禁止**解析任务 `title`、`expected`、`progress`、`nextStep`、`links` 或 `executionSessions` 来猜测所属空间。无法从以上两类显式外键推导时，有效归属为空集合，仅能在「全部」与「未关联」视图可见。
- **多空间与全部去重**：同一任务可属于多个工作空间，在任一已归属工作空间筛选时均可见；在 `all` 与 `unassigned` 视图中按任务 `id` 唯一展示，并基于过滤后的任务列表统计 `facets`（各工作空间计数、`unassigned`、`all`、`attention`）。
- **向后兼容约束**：仅当任务存在有效 `workspaceIds` 时附带 `workspaceIds`/`workspaces`（或在更新显式清空为 `[]` 时保留兼容语义），未传 `workspace` 查询参数到 `/focus` 时不额外注入 `workspace` 响应键，确保既有契约测试与调用方兼容。

### 2. 需人处理分类：`acceptance` 与 `decision`
- 将 `attention.kind` 从单值 `'acceptance'` 扩展为 `'acceptance' | 'decision'`，仅允许在 `status === 'active'` 时登记：
  - `acceptance`：代表开发/验证结果待用户验收确认（详情卡片主动作为「确认通过并完成」，次动作为「退回继续处理」）。
  - `decision`：代表任务需用户决策拍板（详情卡片主动作为「提交决策并继续」，可附补充说明/决定文本写入 `progress` 并清除 `attention` 回到 `进行中`，避免误将尚未完成的决策任务直接标为完成；同时支持退回补充方案）。
  - 普通 `todo` 与无 `attention` 的 `active` 任务不显示确认/决策卡片，避免误触发确认完成。

### 3. 列表与详情交互结构（克制原则）
- **筛选组合与 URL 同步**：
  - 筛选状态由 `workspace`（默认 `'all'`）、`status`（默认 `'open'`）、`q`、分页游标与 `focus` 组成，均反映于 URL 查询参数（`/development-workbench?workspace=...&status=...&q=...&focus=...`）。
  - 通过共享引用/深链接跳转且目标任务被当前筛选隐藏时，前端记录进入定位前的 `previousFilters`，联动扩展目标筛选项并展示「返回原筛选」恢复条，点击可一键回到定位前组合。
- **列表列精简**：
  - 删除常驻「下一步」列；保留任务标题（附 `未关联` 或多空间简标）、工作空间徽标、状态+单次需人处理提醒（不在同一行/卡片内重复堆叠同义徽标）、操作列；支持宽屏（`>=640px`）表格与 Cindy 窄栏（`<640px`）紧凑卡片双形态平滑切换，零横向溢出。
- **详情优先级与低频操作收敛**：
  - 顺序：`Identity + Workspaces` -> `单主动作卡（待验收/需决策）` 或 `终态结论/取消原因` -> `任务资料（显式标出 本地 · <工作空间> · <格式>，支持内联预览与全屏/放大阅读模态框）` -> `进展 / 下一步 / 预期结果` -> `执行会话（支持直接打开及低频 改显示名/解除关联 收纳进菜单）` -> `关联的空间正式任务（解除关联收纳进菜单）`。
  - 顶部状态/操作栏仅保留核心推进按钮与单行元数据，编辑与拷贝引用统一收纳于 `WorkDetailMenu`（`···`）。
- **顶栏行为不变**：保留 `AppLayout` 顶栏现有空间切换器逻辑，不改造全局顶栏语义；工作台页面内自行请求 `associationWorkspaces()` 渲染真实工作空间直选条。

## 预览与原型
- 已批准原型文件：[workbench-redesign.html](prototypes/workbench-redesign.html)
- 真实实施严格去除原型工具栏、示例数据开关、装饰性重复徽标，并仅在存在已登记工作空间与真实任务时渲染对应操作。
