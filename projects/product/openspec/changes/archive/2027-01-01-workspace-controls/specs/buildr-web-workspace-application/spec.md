## REMOVED Requirements

### Requirement: 新增 Workspace 必须生成可复制 Agent prompt
**Reason**: 删除单独生成工作空间创建指令的能力。
**Migration**: 使用添加工作空间抽屉，选择本机目录并确认准备。

### Requirement: 新 Workspace 动作必须统一表达为交给 Agent
**Reason**: 直接添加不需要转交智能体执行。
**Migration**: 直接添加与其他领域的指令入口分离。

## MODIFIED Requirements

### Requirement: 全局应用必须提供 Workspace 级应用外壳与路由
Buildr MUST 提供解释 Workspace 心智的全局 Workspace 页面，并 MUST 在选定 Workspace 下提供任务列表、设置、Project、Service 和 Change 等既有稳定路由；应用外壳 MUST 将工作台、工作空间和代码作为原工作区左侧竖向一级图标入口，并将资源入口放入对应区域可悬停查看或固定展开的二级导航，设置入口归属顶部工作空间选择菜单，进入 Workspace 后 MUST 直接打开任务列表，且 MUST NOT 再提供独立的 Workspace 开始/详情页作为默认落地页。

#### Scenario: 打开全局首页
- **WHEN** 用户打开根路由
- **THEN** 页面 MUST 展示全部已登记 Workspace 的真实身份和可用状态
- **AND** MUST 用普通语言说明 Workspace 是用户与 Agent 共同工作的顶层目录
- **AND** MUST 提供直接添加 Workspace、移除登记和进入 Workspace 的明确操作
- **AND** MUST 说明登记只保存本机入口，不移动或修改 Workspace 源资产

#### Scenario: 进入 Workspace
- **WHEN** 用户选择一个可用 Workspace
- **THEN** 页面 MUST 导航到 `/workspaces/:workspaceId/tasks`
- **AND** Workspace 内导航 MUST 保持该 `workspaceId` 上下文

#### Scenario: 展示核心导航层级
- **WHEN** 用户在选定 Workspace 中浏览
- **THEN** 应用壳（App Shell）MUST 在原工作区左侧一级图标列依次展示“工作台”“工作空间”“代码”，任务和概览依次位于工作台二级导航，项目、服务、代码库、技能和文章位于工作空间二级导航，代码保持其原有二级入口；设置 MUST 位于顶部工作空间选择菜单及工作空间卡片
- **AND** MUST NOT 将“开始”作为常驻主导航项
- **AND** 用户 MUST 能通过品牌标识或工作空间切换到达当前 Workspace 的任务列表
- **AND** `/workspaces/:workspaceId/` MUST 重定向到 `/workspaces/:workspaceId/tasks` 展示任务列表，`/workspaces/:workspaceId/overview` MUST 继续保留并展示工作概览
- **AND** Service 视图 MUST 显示当前所属 Project，breadcrumb 或页头 MUST 表达 Workspace、Project 与 Service 层级
- **AND** Change 与未来 Rules、Skills 等能力 MUST 进入次级区域但保持既有路由可访问

#### Scenario: 保持既有深链接
- **WHEN** 用户直接访问合法的 Project、Service、Change 详情或编辑 URL
- **THEN** HTTP interface MUST 继续返回本机应用 shell并恢复同一 canonical 上下文
- **AND** 本变更 MUST NOT 因导航重组破坏既有 `/projects`、`/services?project=`、详情或编辑路由

#### Scenario: 切换 Workspace
- **WHEN** 用户从 Workspace 内选择另一个已登记 Workspace
- **THEN** 页面 MUST 切换到目标 Workspace 的 canonical route
- **AND** MUST NOT 改变任一 Workspace 源资产

#### Scenario: 恢复最近使用项
- **WHEN** 全局实例启动且最近使用的 Workspace 仍可用
- **THEN** Buildr MUST 允许启动入口直接打开该 Workspace 的任务列表
- **AND** 最近使用状态 MUST NOT 写入 Workspace 源资产

#### Scenario: 切换工作空间不改变已有对话归属
- **WHEN** 用户保留内部对话并切换浏览另一个工作空间（Workspace）
- **THEN** 工作页面 MUST 使用新选择的工作空间（Workspace）身份，已有对话 MUST 保留自己的工作空间（Workspace）与起始目录（CWD）
- **AND** 全局对话入口 MUST 保持可达，MUST NOT 将页面切换自动变成执行指令或修改任一工作空间（Workspace）源资产

### Requirement: Buildr Web 首次启动必须引导建立 Workspace 上下文
Buildr MUST 在用户级 Workspace Registry 为空时提供可理解的首次运行页面，解释 Workspace → Project → Service 最小模型，并 MUST 复用全局 Web 应用而不是在 installer 中维护第二套 Workspace 流程。

#### Scenario: 首次打开空 Registry
- **WHEN** 用户第一次打开 Buildr Web 且 Workspace Registry 为空
- **THEN** 页面 MUST 说明 Workspace、Project 与 Service 分别代表什么以及三者关系
- **AND** MUST 提供直接添加工作空间的主操作，不提供智能体创建指令
- **AND** MUST NOT 首先展示 Change、Rules、Skills、runtime 或 CLI 教学

#### Scenario: 选择已有 Workspace
- **WHEN** 首次运行用户选择一个包含合法 Buildr Workspace identity 的目录
- **THEN** Buildr MUST 接续该 Workspace 的身份并展示准备结果
- **AND** MUST NOT 复制、迁移或修改 Workspace 源资产

#### Scenario: 选择未初始化目录
- **WHEN** 用户通过 native directory picker 选择可读取但尚未初始化的目录
- **THEN** Buildr MUST 保持 Registry 不变并显示该目录尚不是 Buildr Workspace
- **AND** 旧目录检查 MUST 只返回候选位置及诊断，不生成初始化指令；用户可重新选择或通过直接添加流程确认初始化
- **AND** 页面 MUST NOT 自动执行 init

#### Scenario: 选择需要迁移或修复的目录
- **WHEN** picker 选择的目录存在 migration required、invalid metadata 或可恢复诊断
- **THEN** Buildr MUST 保持 Registry 不变并展示稳定、可理解的诊断类别
- **AND** 页面 MUST 提供重新选择和生成 canonical sync/repair Agent Action
- **AND** MUST NOT 自动选择 identity、覆盖文件或执行迁移

#### Scenario: 选择不可读或 identity 冲突目录
- **WHEN** picker 选择的目录不可读或与已登记 Workspace identity 冲突
- **THEN** Buildr MUST 保持 Registry 不变并说明不能登记的原因
- **AND** MUST NOT 生成声称可以安全自动修复的结果

#### Scenario: 暂不登记 Workspace
- **WHEN** 用户选择稍后处理
- **THEN** Buildr MUST 保持全局应用可退出
- **AND** MUST NOT 创建虚构 Workspace 或自动扫描磁盘

### Requirement: 工作空间管理与目录使用计划的页面和操作模式
工作空间管理 MUST 与计划共享侧栏导航模式；管理和目录 MUST 使用统一的工具栏、按状态计数筛选、搜索、刷新、两行列表、空态、抽屉和操作反馈。

#### Scenario: 管理与编辑
- **WHEN** 用户从侧栏查看工作空间并打开记录
- **THEN** 详情抽屉展示完整信息，不切换工作范围；编辑与助手设置使用共用设置抽屉，取消或关闭保留列表上下文，未保存的输入不会静默丢弃
- **AND** 用户可通过侧栏切到计划或回到原会话

#### Scenario: 添加与准备
- **WHEN** 用户从管理、目录或快捷入口添加工作空间
- **THEN** 同一抽屉支持选择目录、确认、初始化、登记、后台准备和失败重试；已有目录接续同一身份，不重复登记、不覆盖未知内容；快捷入口保留发起现场及未发送草稿

#### Scenario: 移除登记
- **WHEN** 用户请求移除
- **THEN** 先核对目标，确认时说明只取消登记、不删除文件，取消零写入，版本冲突不得覆盖

#### Scenario: 直接添加取代创建指令
- **WHEN** 打开管理页、全局目录或空间内智能体动作选择器
- **THEN** MUST NOT 提供工作空间创建指令，原专属请求不再生成指令；目录保留直接添加，顶栏交给智能体仅在空间内显示并保留项目、服务等动作
