# 变更提案：实施开发工作台重设计

## 为什么做
当前开发工作台在多工作空间并行协作中存在以下核心问题：
1. **缺少按真实工作空间直接筛选与归属模型**：所有开发任务混在单一列表，无法直点「全部 / 各已登记工作空间 / 未关联」快速收敛；同时历史任务尚无显式 `workspaceIds` 字段，需要严格可证明的兼容回读策略。
2. **「需人处理」优先级与动作路径分散**：旧版待验收提示仅作只读展示，确认/退回仍需另开表单；同时未区分「待验收（`acceptance`）」与「需决策（`decision`）」，也缺少仅展示需人处理任务的聚焦入口。
3. **信息层级与宽窄屏适应不足**：列表常驻「下一步」列挤压了任务名、工作空间与操作；详情区先放机器字段，用户动作与结论/资料靠后；低频维护按钮平铺增加噪音。

## 做什么
依已批准的 Neon 原型（`prototypes/workbench-redesign.html`）与约束落地开发工作台前后端重设计：
- **后端与 CLI（`projects/product/services/buildr`）**：
  - 扩展 `WorkTask` 与 `WorkSummary`：`workspaceIds?: string[]`（显式 `0/1/N` 个已登记工作空间）、`workspaces` 展示投影、`materialCount`、`attention.kind` 支持 `'acceptance' | 'decision'`。
  - 实现老任务严格可证明归属回读：显式 `workspaceIds` 优先；否则仅合并去重 `formalTaskKeys[].workspaceId` 与 `materials[].workspaceId`（例如只有集鲜资料的验收任务可直接出现在「集鲜」），不猜测标题/预期文本，不把执行会话所属项目混作任务所属空间；无法证明的进入「未关联」。
  - 扩展 `list` 与 `/focus`：支持 `workspace` 筛选（`all` / `unassigned` / `<workspaceId>`）、按列表统计 `facets`、`open` 视图下待处理任务置顶分页、深链接可选带 `workspace` 联动定位；保持既有未传 `workspace` 或空字段响应形态向后兼容。
- **前端（`projects/product/services/buildr-web`）**：
  - 保持顶栏工作空间切换器原有产品行为；在开发工作台内新增基于真实已登记工作空间的筛选条（宽屏直排、窄栏可横滑与展开/收起，含 `全部` 与 `未关联`）。
  - 保留并组合搜索、状态标签（`未结束`、`需我处理`、`进行中`、`待办`、`已完成`、`已取消`、`全部`）、游标分页与深链接「返回原筛选」恢复条，提供按条件区分的空状态引导。
  - 列表移除常驻「下一步」列，突出标题、所属工作空间、状态与单次需人处理提醒；详情按「身份与空间标签 -> 单主动作卡片（区分待验收/需决策，普通任务无确认控件）或终态结论/取消原因 -> 任务资料（源空间标注 + 放大阅读模态框） -> 进展/下一步/预期结果 -> 执行会话与关联正式任务」排序，低频维护收纳到 `···` 菜单；表单支持多选工作空间与选择提醒类型。
  - 界面保持克制：无原型工具栏、无装饰性重复徽标、同一决策点只保留一个醒目主动作。

## 影响范围
- `projects/product/services/buildr/src/modules/workbench/`（领域模型、应用逻辑、HTTP/CLI 接口）
- `projects/product/services/buildr-web/src/features/workbench/`（工作台页面、样式、资料/正式任务/执行会话组件）
- `projects/product/services/buildr/docs/cli-reference.md` 与相关运维/交接文档
- `projects/product/services/buildr/test/`（集成、HTTP 契约与 E2E `workbench` 旅程测试）
