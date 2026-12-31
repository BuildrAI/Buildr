# buildr-web-workspace-application Specification

## Purpose

定义 Buildr Workspace 产品切片在新源码分层中的职责、本机应用入口、受控 metadata 修改、并发保护和 Agent prompt 边界。

## Requirements

### Requirement: Workspace 产品能力必须遵守新源码分层
Buildr MUST 将 Workspace 实体与纯约束放入 Domain，将用例和 ports 放入 Application，将 Manifest 持久化放入 filesystem Infrastructure，并将 CLI、HTTP 和 Web 放入 Interfaces。

#### Scenario: interface 读取 Workspace
- **WHEN** CLI、本机 HTTP 或 Web 请求读取 Workspace
- **THEN** interface MUST 调用 Application 暴露的 Workspace 用例
- **AND** interface MUST NOT 直接解析 `.buildr/workspace.yml` 或 `skills/manifest.yml`

#### Scenario: Domain 保持存储无关
- **WHEN** 架构 verifier 检查 Workspace Domain imports
- **THEN** Domain MUST NOT 导入 YAML、filesystem、HTTP、CLI、process、runtime、test 或 repository implementation
- **AND** Domain MUST 只表达 Workspace entity、identity 格式和字段约束

#### Scenario: filesystem adapter 持久化 Workspace
- **WHEN** Workspace Application 通过 repository port 读取或保存 Workspace
- **THEN** filesystem adapter MUST 负责 Manifest path、YAML parse/render 和 canonical bytes revision
- **AND** adapter MUST NOT 自行决定页面字段白名单、identity 冲突取舍或 Agent prompt 内容

### Requirement: Workspace 页面必须支持查看和低风险修改
Buildr MUST 提供 Workspace 总览与编辑页面，只允许修改 `name` 和 `description`。

#### Scenario: 查看 Workspace
- **WHEN** 用户打开 Workspace 总览
- **THEN** 页面 MUST 展示 Workspace `id`、`name`、`description`、root path 和当前 revision
- **AND** `id`、root path 与 schema identity MUST 为只读信息

#### Scenario: 修改 Workspace metadata
- **WHEN** 用户基于当前 revision 提交合法的 `name` 或 `description`
- **THEN** Application MUST 使用 Workspace transaction 和 atomic writer 更新 `.buildr/workspace.yml`
- **AND** 写后 MUST 重新校验 canonical schema
- **AND** 响应 MUST 返回更新后的 Workspace 和新 revision

#### Scenario: 拒绝非白名单字段
- **WHEN** 页面或调用方尝试修改 Workspace `id`、root path、schemaVersion 或任意未知字段
- **THEN** Application MUST 在写入前拒绝整个请求
- **AND** `.buildr/workspace.yml` MUST 保持不变

### Requirement: 页面修改必须防止覆盖外部变化
Buildr MUST 返回基于 canonical Manifest bytes 的 revision，并对页面修改执行 compare-and-swap。

#### Scenario: revision 匹配
- **WHEN** 修改请求携带的 revision 与写入前实际 revision 相同
- **THEN** Application MUST 继续执行字段校验和受控写入

#### Scenario: revision 冲突
- **WHEN** Agent、Git、编辑器或另一个页面会话已经改变 Manifest，导致请求 revision 过期
- **THEN** Application MUST 返回稳定 conflict 结果
- **AND** MUST NOT 自动 merge 或覆盖实际文件
- **AND** 页面 MUST 提示用户刷新后重新判断

### Requirement: 新增 Workspace 必须生成可复制 Agent prompt
Buildr SHALL 保留可复制智能体（Agent）指令作为可选能力，并提供选择本机目录后直接初始化、登记与准备的主要入口。普通添加 MUST NOT 要求用户复制指令、理解同步或运行时投射。

#### Scenario: 添加普通目录
- **WHEN** 用户选择目录并确认名称
- **THEN** MUST 自动初始化、登记、准备入口和检查结果，成功后说明选择该目录即可开始新对话

#### Scenario: 已有目录或准备失败
- **WHEN** 目录已有身份或之前准备失败
- **THEN** MUST 接续同一身份并允许重试，MUST NOT 重复登记或覆盖未知用户内容

#### Scenario: 生成 Workspace 新增 prompt
- **WHEN** 用户选择可选智能体指令并填写名称、说明和位置
- **THEN** MUST 返回可复制指令并保留目标核对与授权说明

#### Scenario: 复制 prompt
- **WHEN** 指令复制成功
- **THEN** MUST 说明复制不等于创建

### Requirement: 本地应用写 API 必须使用最小安全边界
Buildr MUST 保护本地页面的写操作，避免其他网页或任意路径输入利用本地应用修改 Workspace。

#### Scenario: 合法同源写请求
- **WHEN** 写请求来自当前应用 Origin，携带有效 session token、JSON content type、允许大小的请求体和当前 revision
- **THEN** Buildr MUST 将请求交给对应 Application 用例

#### Scenario: 非法写请求
- **WHEN** 写请求缺少有效 session token、Origin 不匹配、content type 不合法、请求体超限或包含任意目标 path
- **THEN** Buildr MUST 在 Application mutation 前拒绝请求
- **AND** Workspace 文件 MUST 保持不变

#### Scenario: 离线静态资源
- **WHEN** 用户加载本地应用页面
- **THEN** 页面 MUST 使用 Buildr npm package（或等价 launcher bundle）内已包含的 Buildr Web 构建产物静态资源
- **AND** MUST NOT 依赖 CDN、远程字体、远程脚本或远程图片
- **AND** MUST NOT 要求运行时从远程仓库拉取前端源码

### Requirement: 本地应用必须提供 Project 列表与详情
Buildr MUST 在固定 Workspace 的本地应用中提供 Project read model，且 Interfaces MUST 通过 Project Application 查询。

#### Scenario: 查看 Project 列表
- **WHEN** 用户打开本地应用的 Projects 视图
- **THEN** 页面 MUST 展示每个 Project 的 code、name、description、source type 和 path
- **AND** 页面 MUST 标识 registry migration state

#### Scenario: 查看 Project 详情
- **WHEN** 用户选择一个 Project
- **THEN** 页面 MUST 展示 id、workspaceId、code、name、description、source declaration 和 registry revision
- **AND** Git Project MUST 展示可用的实时 Git observation 与 declared/observed diagnostics

#### Scenario: Git 状态不可用
- **WHEN** Git adapter cannot observe a Project within its bounded query
- **THEN** page MUST show an unavailable diagnostic without treating guessed values as facts
- **AND** Workspace and other Project information MUST remain readable

### Requirement: Project 页面必须支持低风险 metadata 修改
Buildr MUST allow Project `name` and `description` edits while keeping identity and source read-only.

#### Scenario: 保存 Project metadata
- **WHEN** 用户基于当前 registry revision 保存合法 name 或 description
- **THEN** HTTP interface MUST invoke Project Application update with compare-and-swap
- **AND** page MUST refresh the returned canonical Project and revision

#### Scenario: Project revision 冲突
- **WHEN** Agent、Git、编辑器或另一个页面会话 changed `projects/manifest.yml` after the page loaded
- **THEN** API MUST return conflict without write
- **AND** page MUST ask the user to refresh and reassess

#### Scenario: v1 registry 只读
- **WHEN** registry requires migration
- **THEN** page MUST keep Project data readable and disable mutation
- **AND** page MUST show a copyable Agent instruction for canonical update or sync

### Requirement: 新增 Project 必须生成可复制 Agent prompt
Buildr MUST 保留“交给 Agent”的指令生成入口，生成或复制指令不代表执行；资源页面的直接登记遵循统一资产管理交互，代码克隆保持独立动作。

#### Scenario: 生成最小 Project 意图 prompt
- **WHEN** 用户选择“交给 Agent”入口，且用户填写 Project 名称和用途，并且没有填写 code、source 或 Git 声明
- **THEN** Application MUST 返回要求 Agent 核对当前 Workspace、提出可读 code、确认 source boundary、执行 canonical Project creation 并验证结果的 prompt
- **AND** 页面 MUST 明确说明复制 prompt 不会创建 Project
- **AND** 页面 MUST NOT 要求用户先理解 Project asset repo、remote 或 integration branch

#### Scenario: 生成 workspace Project prompt
- **WHEN** 用户选择“交给 Agent”入口，且用户填写名称、用途和可选 code，并明确选择 workspace source
- **THEN** prompt MUST 保留用户提供的声明并要求 Agent 确认目标 Workspace、物化路径和 root Git boundary
- **AND** prompt MUST 要求 Agent 使用 canonical Project creation 并验证结果

#### Scenario: 生成 Git Project prompt
- **WHEN** 用户选择“交给 Agent”入口，且用户提供独立 Project asset Git URL、remote 或 integration branch
- **THEN** prompt MUST 保留已经提供的声明并要求 Agent 校验 remote identity、路径、授权和稳定集成目标
- **AND** 未提供的技术声明 MUST 由 prompt 要求 Agent 解析或询问，不得由页面猜测
- **AND** prompt MUST NOT 要求 Buildr 盲目切换、stash 或重连既有 checkout

### Requirement: Project HTTP 写操作必须复用本地应用安全边界
Project write routes MUST use the same fixed-target, same-origin, token, JSON and body-size controls as Workspace writes.

#### Scenario: 合法 Project 写请求
- **WHEN** request comes from the current Origin with valid token, JSON body, allowed size and current revision
- **THEN** server MUST pass only Project code, allowed metadata and revision to Application

#### Scenario: 非法 Project 写请求
- **WHEN** request contains target path, filesystem path, invalid token/origin/content type, oversized body or unknown mutation fields
- **THEN** server MUST reject it before Application mutation
- **AND** Project registry MUST remain unchanged

### Requirement: 本地应用必须提供 Service 列表与详情
固定 Workspace 的本地应用 MUST 按 Project 展示 Service Domain、声明 source 与实时观察状态。

#### Scenario: 查看 Service 列表
- **WHEN** 用户选择一个 Project
- **THEN** 页面 MUST 展示该 Project 的 Service code、name、type、description 与 source 类型

#### Scenario: 查看 Git Service 详情
- **WHEN** 用户选择 Git Service
- **THEN** 页面 MUST 分开展示 Domain 声明和 current branch、HEAD、dirty、upstream、ahead/behind、remote URL 与 comparison findings

### Requirement: Service 页面必须支持低风险 metadata 修改
本地应用 MUST 只允许修改 Service `name`、`description` 与 `type`。

#### Scenario: 保存 Service metadata
- **WHEN** 用户提交允许字段和当前 revision
- **THEN** HTTP API MUST 通过 Service Application 原子保存并刷新真实结果

#### Scenario: Service registry 需要迁移
- **WHEN** 当前 registry 是 legacy schema
- **THEN** 页面 MUST 保持修改只读并展示由 Agent 执行显式 update/sync 的提示

### Requirement: 新增 Service 必须生成可复制 Agent prompt
Buildr MUST 保留“交给 Agent”的指令生成入口，生成或复制指令不代表执行；资源页面的直接登记遵循统一资产管理交互，代码克隆保持独立动作。

#### Scenario: 生成最小 Service 意图 prompt
- **WHEN** 用户选择“交给 Agent”入口，且用户选择一个已登记 Project，填写 Service 名称和用途，并且没有填写 code、type 或 repo ref
- **THEN** 页面 MUST 生成要求 Agent 核对 Project identity、确认是否存在代码仓或可执行资产、补齐必要声明并调用 canonical CLI 的 prompt
- **AND** prompt MUST NOT 假设每个 Project 都必须创建 Service

#### Scenario: 生成本地来源 prompt
- **WHEN** 用户选择“交给 Agent”入口，且用户选择 canonical Project 并提供本地目录
- **THEN** 页面 MUST 生成要求 Agent 核对来源、物化路径、Git boundary、code/type 候选、调用 canonical CLI 并验证的完整 prompt
- **AND** 页面 MUST NOT 直接复制目录、创建外部链接或写 registry

#### Scenario: 生成 Git 来源 prompt
- **WHEN** 用户选择“交给 Agent”入口，且用户选择 canonical Project 并提供 Git URL、remote 或 integration branch
- **THEN** prompt MUST 保留已经提供的稳定声明并要求 Agent 在写入前检查既有 repo、metadata identity 和授权
- **AND** 未提供的 code、type、remote 或 integration branch MUST 由 Agent 解析或询问，不得由页面猜测

#### Scenario: 拒绝未知所属 Project
- **WHEN** 用户选择“交给 Agent”入口，且Service prompt 请求中的 Project 不属于当前 Workspace 或已经不存在
- **THEN** Application MUST 在生成 prompt 前拒绝请求
- **AND** MUST NOT 回退到第一个 Project 或其他 Workspace

### Requirement: Service HTTP 写操作必须复用本地应用安全边界
Service API MUST 复用 fixed target、loopback、session token、Origin、JSON、body size 与 revision conflict 约束。

#### Scenario: 非法写请求
- **WHEN** Service PATCH 或 prompt 请求缺少任一写安全条件
- **THEN** server MUST 拒绝请求且零写入

### Requirement: Workspace 概览必须提供真实且可解释的摘要
Buildr MUST 将 Workspace 概览呈现为“开始”页，根据真实 Workspace、全部 Project 与 Service read model 展示当前工作范围、完整性和一个明确的下一步；页面 MUST NOT 持久化第二套 onboarding 状态、Project 选择状态，或把 Service 数量作为 Workspace readiness 的硬门禁。

#### Scenario: Workspace 没有 Project
- **WHEN** Workspace 与 Project read model 可读取且 Project registry 为空
- **THEN** 开始页 MUST 用普通语言说明 Workspace 与 Project 的关系
- **AND** MUST 将“让 Agent 创建第一个 Project”作为主要下一步
- **AND** MUST NOT 优先展示 Change、Rules、Skills 或技术 identity

#### Scenario: Workspace 有多个 Project
- **WHEN** Project read model 返回多个 Project
- **THEN** 开始页 MUST 展示整个 Workspace 的 Project 数量和进入项目目录的明确入口
- **AND** MUST NOT 在开始页要求、保存或锁定当前 Project
- **AND** MUST NOT 猜测当前业务范围或把任一 Project 标记为唯一正确选择

#### Scenario: Workspace 中没有 Service
- **WHEN** 全部可读取 Project 的 Service read model 均为空
- **THEN** 开始页 MUST 解释 Service 是代码仓、应用、模块或可执行资产
- **AND** MUST 说明 Service 对开始工作是可选范围，而非 Workspace 完成门槛
- **AND** MUST NOT 将该 Workspace 显示为未完成或不可用

#### Scenario: 已有可用工作范围
- **WHEN** Workspace、Project 与可读取 Service read model 均可读取
- **THEN** 开始页 MUST 展示当前 Workspace、Project 总数和可选 Service 总数
- **AND** MUST 将“用 Agent 开始”作为主要动作
- **AND** Project 数、Service 数、identity、schema 和 revision MUST 保持为次级摘要或技术信息

#### Scenario: 开始任务时选择临时范围
- **WHEN** 用户从开始页打开“用 Agent 开始”
- **THEN** 应用 MUST 在生成 prompt 前要求用户选择本次任务的 Project，并允许选择该 Project 的 Service
- **AND** 此选择 MUST 只用于当前 prompt
- **AND** 关闭、刷新或重新打开开始页后 MUST NOT 作为 Workspace 或开始页状态恢复

#### Scenario: 部分 Service 汇总不可用
- **WHEN** 至少一个 Project 的 Service read model 无法读取或需要迁移
- **THEN** 开始页 MUST 将 Service 汇总和 onboarding completeness 标识为部分不可用
- **AND** MUST NOT 将未知数量显示为完整事实
- **AND** Workspace 与可用的 Project 信息 MUST 继续展示

#### Scenario: 存在迁移要求
- **WHEN** Workspace、Project 或 Service read model 报告 migration required
- **THEN** 开始页 MUST 展示需要 Agent 执行显式 update 或 sync 的提示和可复制 Agent Action
- **AND** 打开开始页 MUST NOT 触发任何迁移写入

#### Scenario: 旧 Project 查询参数打开开始页
- **WHEN** 用户访问带有 `project` 查询参数的开始页 URL
- **THEN** HTTP interface MUST 忽略该参数并返回 Workspace 范围的开始页 projection
- **AND** MUST NOT 将该参数保存、回显为当前 Project 或传给 Agent 工作动作

### Requirement: Workspace 设置必须承载受控 metadata 修改
Buildr MUST 将明确目标 Workspace 的 metadata 编辑放在共用设置抽屉，并继续复用现有白名单、迁移只读和 revision compare-and-swap 契约。

#### Scenario: 查看 Workspace 设置
- **WHEN** 用户通过顶部工作空间选择菜单、工作空间卡片或旧设置地址打开设置
- **THEN** 抽屉 MUST 明确目标工作空间并展示可编辑的 `name`、`description`
- **AND** MUST 只以辅助辨认的一行显示只读 root path，不展示 `id`、schema identity 和 revision；程序继续保留其身份和并发校验用途

#### Scenario: 保存 Workspace 设置
- **WHEN** 用户基于当前 revision 保存合法的 `name` 或 `description`
- **THEN** 页面 MUST 调用 Workspace Application 写入并刷新新 revision
- **AND** App Shell 中的当前 Workspace 名称 MUST 同步刷新

#### Scenario: Workspace 设置发生 revision conflict
- **WHEN** 外部 Agent、Git、编辑器或其他页面会话已改变 Workspace manifest
- **THEN** 抽屉 MUST 保留用户输入，并提供最新内容供重新判断
- **AND** MUST NOT 自动 merge 或覆盖真实文件

#### Scenario: 从其他工作空间卡片编辑
- **WHEN** 用户从目录中的某张工作空间卡片打开设置
- **THEN** 读取与保存 MUST 显式使用该卡片身份，不借用当前全局工作空间或目录清单版本
- **AND** 保存 MUST 更新该卡片，只有修改当前工作空间时才刷新其顶部名称；页面位置和浏览范围 MUST 保留

#### Scenario: 取消或异常
- **WHEN** 用户取消修改，或工作空间存在迁移要求、身份冲突、路径不可用
- **THEN** 取消 MUST 零写入；异常 MUST 只限制相关保存并给出明确诊断

### Requirement: 项目与服务独立视图必须保留现有能力
Buildr MUST 为项目与服务提供独立管理视图和稳定的项目详情上下文，且二者现有 read、metadata update、diagnostic 和 prompt-only 行为 MUST 保持可用。

#### Scenario: 打开项目视图
- **WHEN** 用户访问 `/projects`
- **THEN** 页面 MUST 以表格只展示当前工作空间的项目目录和项目管理入口
- **AND** 每个项目 MUST 在操作栏提供进入其 canonical 详情 URL 和按项目过滤的服务管理入口
- **AND** PC 表格整行 MUST NOT 作为默认操作入口
- **AND** MUST NOT 同时渲染服务管理内容

#### Scenario: 直接打开项目详情
- **WHEN** 用户访问或刷新合法的 `/projects/:projectCode`
- **THEN** HTTP interface MUST 返回本机应用 shell
- **AND** 页面 MUST 展示对应项目的身份、说明、来源声明、实时观察和诊断状态
- **AND** 浏览器历史导航 MUST 能恢复同一项目上下文

#### Scenario: 项目详情展示所属服务
- **WHEN** 对应 Project 与 Service read model 均可读取
- **THEN** 项目详情 MUST 展示该项目的服务数量与服务列表
- **AND** MUST 提供进入服务管理和创建服务 Agent Action 的入口
- **AND** 创建服务 MUST 自动携带当前项目 code

#### Scenario: 项目没有服务
- **WHEN** 项目详情中的 Service read model 返回空列表
- **THEN** 页面 MUST 展示当前项目尚未登记服务的空状态
- **AND** MUST NOT 渲染虚构的服务详情或状态

#### Scenario: 项目不存在
- **WHEN** 项目详情 API 对 URL 中的 projectCode 返回 not found
- **THEN** 页面 MUST 展示项目不存在的明确错误状态
- **AND** MUST 提供返回项目目录的入口
- **AND** MUST NOT 回退展示其他项目

#### Scenario: 展示后续项目资产入口
- **WHEN** 项目详情展示 OpenSpec、规则、验证或命令入口但本阶段尚未提供对应 read model
- **THEN** 页面 MUST 明确标记该能力属于后续阶段
- **AND** MUST NOT 展示未经真实来源证明的数量、健康度或可编辑状态

#### Scenario: 打开服务视图
- **WHEN** 用户访问 `/services` 或携带合法项目查询参数
- **THEN** 页面 MUST 以表格明确展示当前所属项目并只列出该项目的服务
- **AND** 用户 MUST 能切换已登记项目来查看对应服务
- **AND** 每个服务 MUST 通过明确的“详情”操作进入现有详情与 metadata 修改能力
- **AND** PC 表格整行 MUST NOT 作为默认操作入口

#### Scenario: 窄屏查看管理表格
- **WHEN** 用户在窄屏查看项目或服务管理视图
- **THEN** 页面 MUST 保持信息可读且关键操作可用
- **AND** MAY 使用表格横向滚动而无需提供独立移动端管理流程

#### Scenario: 当前项目没有服务
- **WHEN** 当前所属项目的 Service read model 返回空列表
- **THEN** 页面 MUST 展示该项目尚未登记服务的空状态与创建服务入口
- **AND** MUST NOT 渲染空的服务详情表单

#### Scenario: 使用项目或服务写操作
- **WHEN** 用户在独立视图修改项目或服务 metadata 或生成创建 prompt
- **THEN** HTTP API MUST 继续执行已有 session、Origin、JSON、body size、字段白名单和 revision conflict 约束

### Requirement: 新 Workspace 动作必须统一表达为交给 Agent
全局目录 SHALL 提供直接添加工作空间入口；可选智能体（Agent）指令仍不得把复制冒充创建。顶栏交给智能体按钮 SHALL 仅在进入某空间后显示。

#### Scenario: 目录中添加
- **WHEN** 用户打开全局目录
- **THEN** MUST 能选择本机目录、确认并查看真实准备及失败重试结果

#### Scenario: 生成新 Workspace prompt
- **WHEN** 用户选择可选指令入口
- **THEN** MUST 调用既有指令生成能力并展示完整结果

#### Scenario: 复制新 Workspace prompt
- **WHEN** 指令被复制
- **THEN** MUST 保留当前空间上下文并说明尚未创建

#### Scenario: 顶栏交给 Agent 仅在工作空间内显示
- **WHEN** 用户停留在全局目录
- **THEN** MUST 隐藏顶栏交给智能体按钮并保留直接添加入口

### Requirement: 项目与服务创建必须使用抽屉式 Agent Action
Buildr MUST 将直接对象登记与“交给 Agent”入口区分。创建项目使用抽屉并支持可选服务，新增服务使用抽屉，内联新增代码库；顶栏继续提供不产生登记副作用的智能体动作。

#### Scenario: 从项目区域创建项目
- **WHEN** 用户点击项目目录的创建按钮
- **THEN** 系统 MUST 打开项目创建抽屉，允许选择已有服务、就地新增或不关联服务

#### Scenario: 从服务区域创建服务
- **WHEN** 用户点击服务目录或关联选择器的新增服务
- **THEN** 系统 MUST 打开服务抽屉，选择唯一代码库或内联填写新 Git 来源；不要求唯一父项目

#### Scenario: 用户未提供技术声明
- **WHEN** 用户选择智能体动作而缺少可靠代码来源
- **THEN** 系统 MUST 允许表达目标并让智能体查明必要信息，不编造地址、分支或代码位置

#### Scenario: 从工作空间内顶栏入口选择创建类型
- **WHEN** 用户打开顶栏“交给 Agent”
- **THEN** 系统 MUST 保留项目、服务及开始工作等指令入口，并说明生成或复制不代表执行

### Requirement: 界面领域名词必须使用中文主称
Buildr 本机应用 MUST 在用户可见界面中使用“工作空间”“项目”“服务”作为领域对象的主要名称，英文名称只能作为首次解释或技术辅助信息。任务页面及其直接的 Task-scoped 入口 MUST 对任务记录、审查结果与验证结果使用纯中文或“中文（English Term）”主称，不得使用英文-only 标题或操作名。

#### Scenario: 展示导航和页面标题
- **WHEN** 应用展示工作空间、项目或服务的导航、面包屑、页面标题、按钮、状态或说明
- **THEN** 领域对象 MUST 分别使用“工作空间”“项目”“服务”
- **AND** MUST NOT 只使用 Workspace、Project 或 Service 作为用户可见主称

#### Scenario: 展示任务页面与直接入口
- **WHEN** 应用展示任务目录、任务详情页签、专业区块或 Task-scoped Change 的审查入口
- **THEN** 已有稳定中文名称的任务对象、专业能力、状态与操作 MUST 使用纯中文或“中文（English Term）”形式
- **AND** MUST NOT 只使用 Task Record、Task Review、Task Verification、Planning Review 或 Completion Review 作为用户可见主称

#### Scenario: 展示技术字段
- **WHEN** 应用展示 Workspace ID、schemaVersion、digest、字段名、路径、Git 或 API 等精确技术标识
- **THEN** 应用 MAY 保留不可误译的英文标识和原始枚举值
- **AND** 标签与对象主称仍 MUST 使用中文，必要时在首次出现时补充英文术语

#### Scenario: 展示任务专业状态
- **WHEN** Task 页面展示 current、stale、missing、unknown、ready、passed、not-passed、proceed 或 blocked 等专业枚举
- **THEN** 用户可见主状态 MUST 使用稳定中文文案
- **AND** 原始枚举仅 MAY 作为次级技术信息，不得成为唯一可读结论

### Requirement: 本机应用必须使用统一的资源目录与独立详情模型
Buildr 本机应用 MUST 将已登记工作空间作为全局目录；进入工作空间后，Project、Service 和 Change MUST 分别提供资源目录和可刷新、可返回的独立详情 URL。资源目录 MUST NOT 承载完整详情或主编辑表单。

#### Scenario: 从服务目录进入详情
- **WHEN** 用户在 `/services` 中选择某个服务的“详情”操作
- **THEN** 页面 MUST 导航到 `/services/:projectCode/:serviceCode`（在工作空间 URL 前缀内）
- **AND** 服务目录 MUST NOT 在表格下方展开详情或编辑表单

#### Scenario: 直接打开服务详情
- **WHEN** 用户访问或刷新合法的 `/services/:projectCode/:serviceCode`
- **THEN** HTTP interface MUST 返回本机应用 shell，页面 MUST 读取并展示对应 Service
- **AND** 浏览器历史导航 MUST 恢复相同 Project 与 Service 上下文

#### Scenario: 详情页承载低风险编辑
- **WHEN** 用户在 Service 详情页保存合法的 name、description 或 type
- **THEN** 页面 MUST 使用既有 Service metadata API 和 revision CAS
- **AND** 保存、冲突和迁移只读反馈 MUST 明确且不得影响目录页

### Requirement: 本机应用必须以控制台级信息层级呈现资源
Buildr 本机应用 MUST 使用紧凑的工作控制台信息层级：中文为主语言、技术身份与 Git observation 为次级信息、稳定 metadata 编辑与资源目录分离，对象登记使用明确表单，代码准备等执行动作仍通过智能体（Agent）进行。

#### Scenario: 查看资源列表
- **WHEN** 用户打开项目、服务、代码库或技能目录
- **THEN** 页面 MUST 提供一致的标题、数量、过滤、刷新控件与“新增 xxx”主操作；技能受管内容仍通过智能体动作维护
- **AND** 表格操作 MUST 使用一致的低强调详情链接或按钮，资源行本身不得同时承担主编辑流程

#### Scenario: 查看资源详情
- **WHEN** 用户打开 Project、Service 或 Change 详情
- **THEN** 页面 MUST 按页头、概览、稳定 metadata、技术信息和关联资源的层级展示真实 read model
- **AND** UUID、revision、路径、source 和 Git observation MUST 不占用主标题或主概览视觉

#### Scenario: 反映真实导航层级
- **WHEN** 用户在工作空间内浏览目录或详情
- **THEN** 应用壳（App Shell）MUST 在顶栏显示可理解的工作空间名称，在一级图标列联动当前悬停或固定展开的导航组，并在其二级导航中标记对应资源
- **AND** 工作空间切换器 MUST 展示当前名称，并提供返回工作空间目录的明确入口

### Requirement: 工作空间目录与资源视图必须在窄屏保持可用
Buildr 本机应用 MUST 在桌面、约 1024px 和 390px 宽度保持可读且主要操作可用，不让页面主容器发生横向溢出。

#### Scenario: 查看工作空间目录
- **WHEN** 用户在宽屏、中屏或窄屏打开工作空间目录
- **THEN** 工作空间 MUST 按单列等高两行展示，首行为名称和说明或诊断，第二行为路径；长内容在各自位置省略，不挤走状态和操作
- **AND** 可用记录的主区域 MUST 仍可进入工作空间，移除为次级行为，完整内容可以查阅

#### Scenario: 在窄屏查看和编辑资源
- **WHEN** viewport 宽度为 390px
- **THEN** 资源目录、详情、稳定 metadata 表单与“交给 Agent”操作 MUST 可见并可操作
- **AND** 必要的表格横向滚动 MUST 限定在表格容器内

#### Scenario: 窄屏仍能使用主导航
- **WHEN** viewport 宽度为 390px 且用户位于选定 Workspace
- **THEN** “任务”“项目”“服务”“文章”导航 MUST 仍可打开（直接显示或经明确菜单）
- **AND** MUST NOT 把主导航藏进没有入口的侧栏

### Requirement: 资源详情与修改必须使用独立操作
Buildr 本机应用 MUST 将 Project 与 Service 的详情呈现保持为只读，并以统一的标签和值展示资源身份、稳定 metadata 与来源事实；技术信息 MUST 在折叠区内沿用相同的标签和值形式。Project 与 Service 常用编辑入口 MUST 使用右侧抽屉，且 MUST NOT 改变当前页面 URL；既有独立编辑 URL MUST 保持兼容。Project 与 Service 详情 MUST NOT 内嵌所属关联资源的目录、卡片或跳转入口。Project 列表行 MUST 只展示标题与说明；Service 关联资源跳转 MUST 由服务目录行的操作列提供。

#### Scenario: 查看只读资源详情
- **WHEN** 用户打开 Project 或 Service 详情
- **THEN** 页面 MUST 展示资源身份、说明、稳定 metadata 与技术信息
- **AND** 主事实与展开的技术信息 MUST 使用统一的标签和值形式
- **AND** 页面 MUST NOT 直接展示可编辑 input、textarea、保存按钮或关联资源跳转入口

#### Scenario: 从资源目录开始修改
- **WHEN** 用户在 Service 目录中选择“编辑”操作
- **THEN** 页面 MUST 在当前目录打开对应资源的右侧编辑抽屉
- **AND** 编辑页面 MUST 保持现有 metadata 白名单、revision CAS、迁移只读与反馈语义

#### Scenario: 从项目详情开始修改
- **WHEN** 用户打开项目详情
- **THEN** 详情右上角 MUST 提供“编辑项目”操作
- **AND** 该操作 MUST 打开右侧编辑抽屉且不离开当前详情 URL
- **AND** 项目列表 MUST NOT 再提供编辑入口

#### Scenario: 从资源目录访问关联资源
- **WHEN** 用户查看任一 Project 行
- **THEN** 该行 MUST 只展示项目标题与说明
- **AND** 进入详情 MUST 通过选择该行完成
- **WHEN** 用户查看任一 Service 行
- **THEN** 操作列 MUST 提供所属 Project 详情入口
- **AND** Project 与 Service 详情 MUST NOT 重复提供这些关联资源跳转

#### Scenario: 侧边栏指示当前资源
- **WHEN** 用户打开项目、服务目录或其详情/编辑页
- **THEN** 二级导航中的资源项 MUST 显示明显的当前状态，一级区域图标 MUST 仅联动当前悬停或固定导航组，不随浏览路由改变
- **AND** 其他导航项的样式 MUST NOT 取代当前资源项的高亮

#### Scenario: 编辑抽屉保存与关闭
- **WHEN** 用户编辑项目或服务
- **THEN** 抽屉 MUST 明确显示对象名称并在底部固定保存和取消操作
- **AND** 保存成功 MUST 关闭抽屉并原位更新当前页面，不重置阅读位置
- **AND** 保存失败 MUST 保持抽屉和当前输入，沿用原有并发冲突保护

#### Scenario: 保护未保存内容
- **WHEN** 有未保存修改时用户点击取消、关闭、遮罩或按 Escape
- **THEN** MUST 直接关闭抽屉，不再显示放弃修改二次确认，未保存内容不得写入数据
- **AND** 保存中 MUST 阻止重复提交和关闭
- **AND** 无修改时 MUST 可直接关闭

#### Scenario: 手机编辑
- **WHEN** viewport 宽度为390px
- **THEN** 编辑抽屉 MUST 使用屏幕全宽，表单可滚动且底部操作仍可达

### Requirement: 本机应用必须管理多个已登记 Workspace
Buildr MUST 在现有 Workspace 产品能力中维护本机登记 root 列表，并 MUST 以各 root 的 `.buildr/workspace.yml` 作为 Workspace 信息的事实来源。

#### Scenario: 登记已有 Workspace
- **WHEN** 用户选择包含有效 canonical `.buildr/workspace.yml` 的目录进行登记
- **THEN** Application MUST 将规范化 root 原子加入本机登记列表
- **AND** 页面 MUST 使用目标 Workspace 的真实 id、name 和 description 展示该项
- **AND** 登记 MUST NOT 修改目标 Workspace

#### Scenario: 重复登记同一路径
- **WHEN** 用户再次登记已经存在的同一规范化 root
- **THEN** Application MUST 返回已有 Workspace 并保持登记列表幂等

#### Scenario: 移除 Workspace 登记
- **WHEN** 用户确认从 Buildr Web 移除已登记 Workspace
- **THEN** Application MUST 只删除本机 root 记录
- **AND** MUST NOT 修改或删除目标目录及其中任何资产

#### Scenario: 已登记路径不可用
- **WHEN** 已登记 root 不存在、不可读取或不再包含有效 Workspace
- **THEN** 全局页面 MUST 显示可解释的不可用状态
- **AND** 其他已登记 Workspace MUST 继续可用

#### Scenario: Workspace identity 冲突
- **WHEN** 不同已登记 root 解析为相同 canonical Workspace id
- **THEN** Buildr MUST 报告 identity conflict
- **AND** MUST NOT 自动选择、合并或改写任一 Workspace

### Requirement: 全局应用必须通过已登记 Workspace 身份隔离请求
Buildr MUST 让 Workspace 内页面和 API 使用已登记 `workspaceId` 作为上下文，并 MUST 在调用既有 Application 用例前由 server 解析和重新验证真实 root。

#### Scenario: 访问已登记 Workspace
- **WHEN** 请求包含已登记且 identity 匹配的 `workspaceId`
- **THEN** HTTP interface MUST 只把该 Workspace 的 root 交给对应 Application 用例
- **AND** 返回结果 MUST NOT 混入其他 Workspace 的事实

#### Scenario: 普通请求提交路径
- **WHEN** Workspace、Project、Service 或 Change 请求包含 target、root、path 或其他 filesystem path
- **THEN** HTTP interface MUST 在读取或修改 Workspace 前拒绝请求

#### Scenario: 访问未知 Workspace
- **WHEN** 请求中的 `workspaceId` 未登记、不可用或与 root 中的 canonical identity 不匹配
- **THEN** HTTP interface MUST 返回稳定的不可用或冲突结果
- **AND** MUST NOT 回退到当前目录或其他 Workspace

### Requirement: 全局应用必须提供 Workspace 级应用外壳与路由
Buildr MUST 提供解释 Workspace 心智的全局 Workspace 页面，并 MUST 在选定 Workspace 下提供任务列表、设置、Project、Service 和 Change 等既有稳定路由；应用外壳 MUST 将工作台、工作空间和代码作为原工作区左侧竖向一级图标入口，并将资源入口放入对应区域可悬停查看或固定展开的二级导航，设置入口归属顶部工作空间选择菜单，进入 Workspace 后 MUST 直接打开任务列表，且 MUST NOT 再提供独立的 Workspace 开始/详情页作为默认落地页。

#### Scenario: 打开全局首页
- **WHEN** 用户打开根路由
- **THEN** 页面 MUST 展示全部已登记 Workspace 的真实身份和可用状态
- **AND** MUST 用普通语言说明 Workspace 是用户与 Agent 共同工作的顶层目录
- **AND** MUST 提供登记已有 Workspace、让 Agent 创建 Workspace、移除登记和进入 Workspace 的明确操作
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

### Requirement: 全局 Workspace 登记必须使用最小本机安全边界
Buildr MUST 将任意目录选择限制在显式登记用例中，并 MUST 保护登记文件和 Workspace 源资产不被普通 Web 请求越权访问。

#### Scenario: 合法登记请求
- **WHEN** 当前同源 session 通过受控目录选择或兼容 CLI 提供候选 root
- **THEN** Application MUST 在写登记列表前验证候选目录的 canonical Workspace identity

#### Scenario: 非法登记目录
- **WHEN** 候选目录不是有效 Buildr Workspace、不可读取或与已有 identity 冲突
- **THEN** Application MUST 拒绝登记或返回明确冲突
- **AND** 登记列表和候选目录 MUST 保持不变

#### Scenario: 并发修改登记列表
- **WHEN** 登记或移除请求携带的 registry revision 已过期
- **THEN** Application MUST 返回 conflict
- **AND** MUST NOT 覆盖另一页面或进程已经完成的修改

### Requirement: Workspace onboarding 状态必须由真实资产派生
Buildr MUST 通过 Application 组合现有 Workspace、Project 与 Service read model 生成只读 Getting Started projection，并 MUST 区分完整、部分可用和需要处理的事实；该 projection MUST NOT 成为 Workspace readiness 或资源关系的第二事实源。

#### Scenario: 生成派生 onboarding phase
- **WHEN** 本机应用请求当前 Workspace 的 Getting Started projection
- **THEN** Application MUST 根据实际 Project 数、当前选择、Service 数和诊断生成 phase、primary action 与 completeness
- **AND** MUST 返回 primary action 所需的 canonical entity references
- **AND** MUST NOT 写入 Workspace、Project、Service 或用户级 Registry

#### Scenario: 资产状态随后变化
- **WHEN** Agent、Git 或另一个页面创建、删除、迁移或修改 Project/Service 后重新请求 projection
- **THEN** Application MUST 从最新 read model 重新计算结果
- **AND** MUST NOT 依赖已完成步骤、dismissed flag 或旧缓存决定下一步

#### Scenario: Service 对当前 Project 不适用
- **WHEN** 用户选择直接开始不含 Service 的 Project 工作
- **THEN** 页面 MUST 允许生成 Project-scoped 开始工作 prompt
- **AND** MUST NOT 创建虚构 Service 或持久化“跳过 Service”状态

### Requirement: 本机应用必须提供范围明确的开始工作 Agent 交接
Buildr MUST 允许用户从当前 Workspace 选择 canonical Project、可选 Service 并填写工作目标，生成可复制的开始工作 prompt；该能力 MUST 只完成范围交接，不得连接、启动或托管 Agent 会话。

#### Scenario: 生成 Project-scoped 开始工作 prompt
- **WHEN** 用户选择当前 Workspace 中存在的 Project、未选择 Service并填写非空目标
- **THEN** Application MUST 生成包含 Workspace 与 Project 可读身份和用户目标的 prompt
- **AND** prompt MUST 要求 Agent 读取适用工作资产、确认必要歧义、推进任务并按 Project policy 验证

#### Scenario: 生成 Service-scoped 开始工作 prompt
- **WHEN** 用户选择当前 Project 下存在的 Service 并填写非空目标
- **THEN** Application MUST 生成包含 Workspace、Project、Service 可读身份和用户目标的 prompt
- **AND** prompt MUST NOT 把 current branch、dirty 或其他瞬时 observation 写成稳定声明

#### Scenario: 开始工作范围无效
- **WHEN** Project 不属于当前 Workspace、Service 不属于当前 Project或任一 entity 已不存在
- **THEN** Application MUST 在生成 prompt 前拒绝请求
- **AND** MUST NOT回退到其他 Workspace、Project 或 Service

#### Scenario: 复制开始工作 prompt
- **WHEN** 浏览器成功复制开始工作 prompt
- **THEN** 页面 MUST 提示用户回到 Agent 对话中粘贴该指令
- **AND** MUST 明确任务尚未在 Buildr Web 中开始或完成

#### Scenario: 开始工作写安全边界
- **WHEN** prompt 请求包含 filesystem path、未知字段、无效 session、错误 Origin、非 JSON 或超限 body
- **THEN** HTTP interface MUST 在 Application 处理前拒绝请求
- **AND** MUST 保持 Workspace 源资产和用户级 Registry 零写入

### Requirement: 文章读取必须保护 Workspace 与 publication 资源边界

文章列表、详情和资源 API MUST 只接受已登记 Workspace 身份、合法项目及已发现的 publication ID 和固定目录内的合法相对资源名；MUST 拒绝任意 `target`、`root`、`path`、路径穿越、符号链接和固定 publication root 之外的文件。

#### Scenario: 拒绝任意文件系统路径

- **WHEN** 文章 API query 或 request body 携带 `target`、`root` 或 `path`
- **THEN** API MUST 返回明确的参数拒绝诊断
- **AND** MUST NOT 读取请求指定的文件系统位置

#### Scenario: 文章图片可安全读取

- **WHEN** 有效文章引用固定 publication root 下的 regular image file
- **THEN** API MUST 以对应图片 content type 返回该文件
- **AND** 响应 MUST 保持 no-store 并限制在 canonical publication root 内

#### Scenario: 文章图片越界或为符号链接

- **WHEN** 图片资源名包含路径穿越、指向 publication root 外部或解析为符号链接
- **THEN** API MUST 拒绝请求并返回明确诊断
- **AND** MUST NOT 返回文件内容

#### Scenario: 下载文章附件
- **WHEN** 有效文章引用 `assets/` 下允许类型的普通附件
- **THEN** API MUST 按受控类型返回文件，并以下载方式提供非图片附件
- **AND** HTML、脚本及其他可执行内容 MUST NOT 以内联文档执行

### Requirement: 当前本机浏览器产品必须采用 Buildr Web 分层术语
当前用户能力 MUST 命名为 Buildr Web（本机 Web 界面）；`buildr-web` Service MUST 命名为 Buildr Web Frontend Service；`buildr` Service 中负责 loopback HTTP、session、安全与 Application 调用的部分 MUST 命名为 Buildr Web Runtime；平台图形入口 MUST 命名为 Buildr Web Launcher。Buildr Desktop MUST 保留给未来真正的桌面应用，当前产品、帮助、页面与 Launcher MUST NOT 使用该名称。

#### Scenario: 用户打开当前本机界面
- **WHEN** 用户通过 CLI、npm、checkout 或平台图形入口打开浏览器中的本机界面
- **THEN** 可见产品名称 MUST 为 Buildr Web
- **AND** 页面、帮助、错误、日志说明与安装提示 MUST NOT 将其称为 Buildr Web 或 Buildr Web

#### Scenario: 维护者定位组件责任
- **WHEN** 维护者阅读 architecture、Service knowledge 或实现说明
- **THEN** 文档 MUST 区分 Buildr Web、Buildr Web Frontend Service、Buildr Web Runtime 与 Buildr Web Launcher
- **AND** MUST NOT 将 Frontend Service、Runtime 或 Launcher 描述为第二个产品或第二套 authority

#### Scenario: Buildr Desktop 保留给未来桌面产品
- **WHEN** 当前 Buildr Web 产品表面需要命名图形入口或本机 Runtime
- **THEN** MUST 使用 Buildr Web Launcher 或 Buildr Web Runtime
- **AND** MUST NOT 以 Buildr Desktop 名义注册当前命令、bundle display name、shortcut 或帮助主题

### Requirement: Buildr Web Runtime 必须保持现有本机安全与 authority 不变量
Buildr Web Runtime MUST 只绑定 loopback、按需启动并复用现有随机端口、session token、Origin 校验、单实例、Workspace Registry 与 Application 接口。未运行 `buildr web` 或明确 preview/Launcher 路径时 HTTP 服务 MUST NOT 启动。Buildr Web MUST NOT 创建新数据库、第二 writer、Web 专用业务状态或远程服务。

#### Scenario: no-open 启动隔离服务
- **WHEN** 调用方运行 `buildr web --no-open`
- **THEN** Runtime MUST 在 loopback 上启动或复用 matching 单实例并通过 authenticated health/readiness 检查
- **AND** MUST NOT 打开浏览器、绑定非 loopback 地址或绕过 session/Origin 安全边界

#### Scenario: Workspace 事实写入
- **WHEN** Buildr Web 执行允许的 metadata 或 Task action
- **THEN** HTTP interface MUST 调用现有 Application，由 Workspace Registry、SQLite 或对应 canonical authority 执行写入
- **AND** Web/React 层 MUST NOT 直连 SQLite、复制 validator 或建立第二份业务状态

### Requirement: Buildr Web 必须以单实例本机 Web 服务运行
Buildr MUST为npm/released与development各启动或复用一个只监听loopback的channel-scoped本机Web服务，并 MUST在服务就绪后按调用选项打开默认浏览器。同一channel内 MUST保持单实例；不同channel MUST拥有独立Data Root、instance、启动锁和Workspace registry，且 MUST允许同时运行。

#### Scenario: 首次启动 App
- **WHEN** 当前用户在目标channel没有健康的Buildr Web实例
- **THEN** `buildr web` MUST在该channel Root启动一个实例、记录可验证runtime state并打开默认浏览器
- **AND** MUST NOT复用或清理另一channel实例

#### Scenario: 重复启动 App
- **WHEN** 当前channel已经存在通过Buildr health handshake且profile匹配的实例
- **THEN** 启动入口 MUST复用已有实例并重新打开浏览器
- **AND** MUST NOT再启动同channel的第二个server

#### Scenario: 另一channel已有健康实例
- **WHEN** released与development中的另一channel已有协议兼容的健康实例
- **THEN** 当前channel MUST忽略该实例并在自己的Root启动或复用实例
- **AND** MUST返回不同PID和loopback URL

#### Scenario: 恢复陈旧实例状态
- **WHEN** 当前channel runtime state指向不存在、无法通过带实例secret的health handshake或profile不匹配的进程
- **THEN** Buildr MUST只在ownership可证明时安全替换当前channel陈旧状态并启动新实例
- **AND** MUST保留当前channel Workspace登记列表及另一channel全部状态

#### Scenario: 开发环境不打开浏览器
- **WHEN** 调用方使用`buildr web --no-open`
- **THEN** Buildr MUST启动或复用matching channel实例但 MUST NOT打开浏览器

#### Scenario: 兼容指定 Workspace 启动
- **WHEN** 调用方使用`buildr web --target <workspace>`
- **THEN** Buildr MUST先通过channel management fence验证并登记该Workspace，再启动或复用matching channel实例并打开其Workspace route
- **AND** 冲突时 MUST在任何Workspace SQLite打开或migration之前失败

### Requirement: Buildr Web 首次启动必须引导建立 Workspace 上下文
Buildr MUST 在用户级 Workspace Registry 为空时提供可理解的首次运行页面，解释 Workspace → Project → Service 最小模型，并 MUST 复用全局 Web 应用而不是在 installer 中维护第二套 Workspace 流程。

#### Scenario: 首次打开空 Registry
- **WHEN** 用户第一次打开 Buildr Web 且 Workspace Registry 为空
- **THEN** 页面 MUST 说明 Workspace、Project 与 Service 分别代表什么以及三者关系
- **AND** MUST 将“添加已有工作空间”作为主操作，将“让 Agent 创建工作空间”作为次操作
- **AND** MUST NOT 首先展示 Change、Rules、Skills、runtime 或 CLI 教学

#### Scenario: 选择已有 Workspace
- **WHEN** 首次运行用户选择一个包含合法 Buildr Workspace identity 的目录
- **THEN** Buildr MUST 登记该 Workspace 并进入其“开始”页
- **AND** MUST NOT 复制、迁移或修改 Workspace 源资产

#### Scenario: 选择未初始化目录
- **WHEN** 用户通过 native directory picker 选择可读取但尚未初始化的目录
- **THEN** Buildr MUST 保持 Registry 不变并显示该目录尚不是 Buildr Workspace
- **AND** 页面 MUST 提供重新选择和生成带该 candidate 位置的 Workspace 初始化 Agent Action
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

### Requirement: Buildr Web Task 视图必须只消费 Workspace structured Task read model
Buildr Web MUST 继续通过 Task Record Application 列出、查看和维护 Workspace Task，并 MUST 将 SQLite repository 保持为 interface 后的本地 infrastructure。页面和 HTTP interface MUST NOT 读取旧 `task.yml`、打开数据库、执行 SQL、解释 migration ledger 或暴露 database path/table/row id。Buildr Web MUST 先通过已登记 Workspace identity 将请求解析为 root，再由 Task Application 消费该 root 的 structured Task read model；对已经解析 root 的只读调用 MUST NOT 执行 Git/worktree provenance 校验或 `git rev-parse`。Buildr Web 的 Task mutation MUST NOT 添加、移除或以其他方式维护 Change 引用。

#### Scenario: 浏览 SQLite-backed Task 列表
- **WHEN** 用户进入已登记 Workspace 的 Task 列表
- **THEN** API MUST 通过 Task Application 返回该 Workspace root 的 SQLite authority 中真实 Task 的排序 read model
- **AND** 页面 MUST NOT 扫描 `.buildr/tasks/`、合并旧 YAML 或按 Task 专业目录推断缺失记录

#### Scenario: canonical root 读取不依赖 Git
- **WHEN** 已登记 Workspace registry 将 `workspaceId` 解析为 canonical root，且用户读取 Task 列表或详情
- **THEN** API MUST 通过 Application 和 Structured Store 返回 read model
- **AND** 该只读路径 MUST NOT 调用 Git/worktree observer、`git rev-parse` 或重新判断 root provenance

#### Scenario: candidate 或 validation root 读取自身 store
- **WHEN** candidate 或 validation Workspace 已有自身 local structured store，且 Application 读取该 Workspace 的 Task
- **THEN** API MUST 只读取该 root 的 store
- **AND** MUST NOT 打开 retained canonical store 或修改任一 store

#### Scenario: 数据库尚未初始化
- **WHEN** 已登记 Workspace 尚无 structured store 且用户打开 Task 列表
- **THEN** API MUST 返回成功的空 Task 集合
- **AND** GET 请求 MUST NOT 创建数据库、目录或 migration ledger

#### Scenario: 数据库不可用
- **WHEN** Task Application 返回 schema drift、version newer、busy、corruption 或 integrity diagnostic
- **THEN** Buildr Web MUST 显示稳定、可操作的 Workspace Task unavailable 状态
- **AND** MUST NOT 静默显示空列表、自动重建数据库、回退旧 YAML 或把 SQL/本机 path 暴露给浏览器

#### Scenario: Buildr Web 修改 Task
- **WHEN** 用户通过受保护的 Task API 创建、更新、完成或放弃 Task
- **THEN** HTTP interface MUST 只提交明确 action input 和适用的 `expectedRecordDigest` 给 Task Application
- **AND** Buildr Web update input MUST NOT 接受 `addChanges` 或 `removeChanges`
- **AND** HTTP interface MUST NOT 接受 SQL、database path、table、row id、migration version 或完整 next-state document

### Requirement: Buildr Web 必须动态投影和维护 Parent Task 层级
Buildr Web Task 列表与详情 MUST 通过 Task Record Application read model 展示直接 Parent/Children；active Task 的创建与编辑 MUST 允许选择或清除合法 Parent，并 MUST 复用 expected `recordDigest` 冲突边界。

#### Scenario: 查看协调 Task
- **WHEN** 用户打开拥有直接 Children 的 Task 详情
- **THEN** 页面 MUST 展示可导航的直接 Child 列表及每个 Child 的真实 status
- **AND** MUST NOT 把 Child completed 自动显示为 Parent completed 或整体目标已满足

#### Scenario: 查看 Child Task
- **WHEN** 用户打开带 Parent 的 Child Task
- **THEN** 页面 MUST 展示可导航的 Parent identity、title 与真实 status
- **AND** MUST NOT 复制 Parent 的专业 Result 到 Child

#### Scenario: 编辑 Parent 发生冲突
- **WHEN** 页面读取后 Parent/Child 关系已被其他产品动作改变
- **THEN** mutation MUST 因 expected `recordDigest` 陈旧而 fail closed
- **AND** 页面 MUST 要求刷新而不是自动合并

#### Scenario: terminal Task 层级只读
- **WHEN** Task 已 completed 或 abandoned
- **THEN** 页面 MUST 保留 Parent/Children 投影并禁用关系 mutation
- **AND** MUST NOT 提供自动处置关联 Task 的按钮

### Requirement: Buildr Web 必须提供独立文章入口

Buildr Web MUST 在 Workspace 级工作空间区域左侧提供独立的“文章”导航入口，并 MUST 提供文章列表页与文章详情页；文章页面 MUST 支持受控新建、编辑、删除确认及资源引用；外部平台发布与同步仍需独立授权和真实能力。

#### Scenario: 从工作空间导航打开文章

- **WHEN** 用户在已选定 Workspace 的 Buildr Web 中点击“文章”
- **THEN** 应用 MUST 导航到该 Workspace scoped 的文章列表页
- **AND** 导航项 MUST 在文章列表或详情页保持 active 状态

#### Scenario: 打开文章详情

- **WHEN** 用户从文章列表选择一篇有效文章
- **THEN** 应用 MUST 展示文章标题、发布状态、发布目标和渲染后的 Markdown 正文
- **AND** 页面 MUST 提供返回文章列表的可用链接
- **AND** 页面 MUST 提供基于当前版本的正文与稿件状态编辑，并将平台发布记录与当前稿件分开表达

#### Scenario: 阅读与列表往返
- **WHEN** 用户搜索、按项目或稿件状态筛选、收藏文章并打开阅读页后返回
- **THEN** 页面 MUST 保留原列表条件，以工作空间、项目和文章标识识别同一资料
- **AND** MUST 提供正文目录、原文、导出、资源及相关材料的阅读入口

#### Scenario: 智能体写作交接
- **WHEN** 用户准备起草、润色、审校或平台改写请求
- **THEN** 页面 MUST 携带真实项目、文章和当前来源版本，并明确仅准备请求、尚未执行
- **AND** 用户修改目标或材料后 MUST 重新准备请求，不得复制旧目标的结果

### Requirement: Buildr Web 必须从 canonical publication source 只读投影文章

Buildr Web MUST 通过 Application read model 读取已登记 Workspace 中可读取受控项目的 `docs/publications/` Markdown 文件；HTTP/Web MUST NOT 直接扫描任意 root/path、读取 SQLite 中的文章副本或创建第二份文章正文。

#### Scenario: 读取文章列表

- **WHEN** Buildr Web 请求当前 Workspace 的文章列表
- **THEN** Application MUST 根据 registered Workspace 和每个明确 Project source 解析固定 publication root
- **AND** MUST 返回有效文章的项目标识、稳定 ID、标题、摘要、类型、稿件状态、发布日期、更新时间、当前版本和发布目标
- **AND** MUST 排除 `README.md`、隐藏文件和缺少有效文章 ID/标题的 Markdown 文件

#### Scenario: publication 目录不存在或为空

- **WHEN** 一个受控 Project 没有 `docs/publications/` 目录或目录中没有有效文章
- **THEN** API MUST 返回成功的空列表或明确的 `empty` read-model 状态
- **AND** Buildr Web MUST 展示“暂无文章”空状态
- **AND** MUST NOT 阻塞工作空间、项目、服务、任务或变更页面

#### Scenario: 文章详情不存在

- **WHEN** 用户请求不存在或已移除的 publication ID
- **THEN** API MUST 返回稳定的 not-found 诊断
- **AND** Buildr Web MUST 展示文章不可用状态及返回文章列表的链接

#### Scenario: 相同文章标识存在于两个项目
- **WHEN** 两个项目各自维护相同 publication ID
- **THEN** 列表、详情、编辑、资源和收藏 MUST 按项目与文章的组合身份区分
- **AND** 旧 `/publications/:id` 和旧文章页面地址 MUST 继续解析 Product 项目，不猜测其他项目

#### Scenario: 单个项目不可读取
- **WHEN** 一个项目不在受控范围或来源暂时不可读
- **THEN** 聚合目录 MUST 表达该项目局部诊断，其余可读取项目继续提供内容

### Requirement: Buildr Web Markdown 视图必须支持受控本地图片

Buildr Web Markdown renderer MUST 支持标准 Markdown 图片语法，并 MUST 只将由当前正文所属受控资源接口解析的本地相对图片转换为本机同源资源 URL；不受控图片路径 MUST NOT 绕过既有内容安全策略。文章图片 MUST 继续由文章资源 API 解析并保持原有路径限制；项目文档及任务材料 MUST 遵守 document-images 的当前正文、实际来源和范围约束。

#### Scenario: 渲染文章本地图片
- **WHEN** 文章正文包含 `![alt](assets/<filename>)` 且资源 API 能解析该文件
- **THEN** 文章详情 MUST 渲染同源图片并保留 alt 文本
- **AND** 图片 MUST 使用当前 Buildr Web 的资源 URL

#### Scenario: 不受控图片路径
- **WHEN** Markdown 图片为远程、绝对、反斜杠、越过其所属根或未通过当前正文受控映射，或文章图片路径包含 `..`
- **THEN** renderer MUST NOT 加载该图片
- **AND** 页面 MUST 保留安全文本或对应局部不可用提示

#### Scenario: 项目与任务材料图片
- **WHEN** 用户在项目文档、任务材料或由任务打开的项目文档中阅读合法本地图片
- **THEN** renderer MUST 使用对应主体和已观察正文/来源的同源图片接口
- **AND** MUST 保留当前阅读布局、原文切换与导航，不要求将普通图片登记为技术图

### Requirement: Buildr Web 必须将 Change 限定为 Task-scoped 只读内容
Buildr Web MUST 只通过当前 Task 的已保存 Change 引用读取 Change 内容。HTTP/Web MUST NOT 提供 Buildr Web 的 Change 创建、修改、关联、移除、继续、审查、同步或归档操作；这些 Change 动作 MUST 保持为 Agent 在 Task 过程中使用相应 authority 推进的工作。

#### Scenario: 查看关联 Change 的完整 artifacts
- **WHEN** 用户从 Task 概览打开关联 Change
- **THEN** 页面 MUST 只通过 `/tasks/<task-id>/changes/<project>/<change>` 的 Task-scoped read model 展示 Brief、proposal、design、specs 和 tasks
- **AND** 页面 MUST 验证该 Change 引用属于当前 Task

#### Scenario: Buildr Web 尝试通过 Change 修改 Task
- **WHEN** 浏览器请求包含 `addChanges`、`removeChanges` 或 Change-specific prompt 的 Buildr Web 路由
- **THEN** HTTP interface MUST 在 Application mutation 前拒绝该请求
- **AND** Task Record 与 OpenSpec artifacts MUST 保持不变

#### Scenario: 未关联真实 Task 的 Change
- **WHEN** Workspace 中存在没有真实 Task Record 引用的 Change
- **THEN** Buildr Web MUST NOT 在本次能力中列出、扫描、关联或处置该 Change
- **AND** Buildr Web MUST NOT 将其显示为待处理 Task 或空态计数

### Requirement: Buildr Web HTTP interface 必须托管构建产物并支持 SPA 深链
Buildr Web HTTP interface MUST 从 Buildr Web 构建产物目录提供 `index.html` 与静态资产，并 MUST 在注入本机 session token 与可选 preview identity 后返回 shell。对已登记 Workspace 的应用深链（非 `/api/`），当请求不是已声明的静态资产时，HTTP interface MUST 返回同一注入后的 `index.html`，以便 React Router 恢复路由。静态托管 MUST 限制为构建产物内可证明的资产，MUST NOT 递归托管任意未纳入产物清单的远程或用户路径。

#### Scenario: 深链恢复
- **WHEN** 用户直接打开 `/workspaces/<workspaceId>/tasks/<taskId>` 之类的 Buildr Web 深链
- **THEN** HTTP interface MUST 返回注入 session 的构建产物 `index.html`
- **AND** 客户端 MUST 能够恢复对应 Task 详情路由

#### Scenario: API 与静态资源分离
- **WHEN** 请求路径以 `/api/` 开头
- **THEN** HTTP interface MUST 走既有 API 处理
- **AND** MUST NOT 将 API 请求回退为 `index.html`

#### Scenario: preview meta 保持
- **WHEN** Buildr Web 以 preview 实例启动
- **THEN** 返回的 shell MUST 继续注入 preview identity 信息
- **AND** 页面 MUST 能显示 preview 身份条且不得改写 `Buildr Web Dev.app` identity

### Requirement: Buildr Web 静态资源托管必须继续归属 buildr 且不因前端 Service 拆分改变安全模型
在 `buildr-web` 拥有前端源码后，Buildr MUST 继续由 `product/buildr` 的 Buildr Web HTTP interface 在 loopback 上同源托管已纳入的构建产物。写保护 MUST 继续要求当前应用 Origin、有效 session token 与 JSON content type。拆分 MUST NOT 引入分域 CORS 写路径、远程 CDN 静态依赖，或要求运行时读取 `buildr-web` 源码树。

#### Scenario: 拆分后仍同源托管 dist
- **WHEN** 用户通过 `buildr web`、已安装 npm package 或 launcher 打开 Buildr Web
- **THEN** 页面 MUST 使用 `buildr` 内已包含的 Buildr Web 构建产物静态资源
- **AND** MUST NOT 依赖 CDN、远程字体、远程脚本或远程图片
- **AND** MUST NOT 要求运行时从 `buildr-web` 或其他远程位置拉取前端源码

#### Scenario: 拆分后写保护不变
- **WHEN** 写请求来自当前应用 Origin，携带有效 session token、JSON content type、允许大小的请求体和当前 revision
- **THEN** Buildr MUST 将请求交给对应 Application 用例
- **AND** Origin 不匹配或缺少有效 session 时 MUST 在 Application mutation 前拒绝

### Requirement: npm Buildr Web Launcher 必须提供显式可恢复 lifecycle

Buildr MUST 只从 formal npm installation 提供 `buildr web launcher install|status|repair|uninstall`。普通 npm install MUST NOT 修改 Applications、Desktop 或 Start Menu；所有 Launcher mutation MUST 由显式命令或同 ownership npm update 后的受限 refresh 触发。macOS 未显式给出 `--target` 时 Launcher 默认目标 MUST 为 `/Applications/Buildr Web.app`；该默认位置不可写或写入失败时 MUST fail closed 返回可解释错误并指引 `--target` 参数，MUST NOT 静默改用 `~/Applications`。`status`、`repair`、`uninstall` 与 npm update refresh 未显式给出 `--target` 时 MUST 先核对 `/Applications`，缺席时再核对遗留的 `~/Applications` 位置，并按真实目标操作同一 ownership 的 Launcher；`install` 在新目标成功创建后 MUST 移除同一 installation slot 在 `~/Applications` 的既有 Launcher，使本机只保留一份正式版图形入口。

#### Scenario: 显式安装 Launcher

- **WHEN** 用户从 formal npm installation 执行 `buildr web launcher install`
- **THEN** Buildr MUST 原子创建本机 Launcher 与 closed binding，并返回 ownership、target、Host Node、package entry、prefix 与 payload identity
- **AND** macOS 默认目标 MUST 为 `/Applications/Buildr Web.app`
- **AND** target 已由 foreign installation 管理时 MUST fail closed 且不得覆盖

#### Scenario: 默认目标不可写

- **WHEN** macOS 默认 `/Applications` 因权限等原因不可写且未提供 `--target`
- **THEN** install MUST 返回可解释错误并明确 `--target` 用法
- **AND** MUST NOT 静默写入 `~/Applications` 或请求提权

#### Scenario: 旧位置遗留 Launcher 的读取与迁移

- **WHEN** Launcher 位于遗留 `~/Applications` 而 `/Applications` 无该入口
- **THEN** `status`、`repair`、`uninstall` 与 npm update refresh MUST 按真实旧目标操作并在结果中如实呈现 target
- **AND** `install` 默认目标成功创建后 MUST 移除该 installation slot 的旧位置 Launcher

#### Scenario: 查询与修复 Launcher

- **WHEN** 用户执行 `launcher status` 或 `launcher repair`
- **THEN** status MUST 只读返回 `ready|stale|invalid|absent` 与精确诊断，repair MUST 只从当前已验证 npm installation 重建同 ownership binding
- **AND** repair MUST NOT 从 PATH 搜索 Node、npm 或 Buildr，也不得改绑另一个 prefix

#### Scenario: 卸载 Launcher

- **WHEN** 用户执行 `launcher uninstall`
- **THEN** Buildr MUST 只删除 binding 与 target ownership identity 精确匹配的 `.app` 或 shortcut
- **AND** MUST 保留 npm package、Workspace Registry、SQLite、日志、Workspace data 与 Agent runtime

### Requirement: npm 用户必须能够启动和退出本机 Buildr Web
普通 npm 用户 MUST 能通过 `buildr web` 或显式安装的 `Buildr Web` Launcher 启动同一 npm Buildr Web Runtime，并 MUST 能通过公开退出动作停止实例。图形 Launcher MUST 只执行其 binding 记录的 Host Node + package entry + `web`；当前产品 MUST NOT 要求或声称存在平台 installer、Product Node 或 SEA。Runtime MUST 将同 profile 的运行兼容性与 Launcher 连续性所有权分别判断，并 MUST NOT 让 Launcher 仅复用一个无法证明由当前 binding 托管的实例后退出。

#### Scenario: 命令行启动
- **WHEN** 用户从 npm installation 执行 `buildr web`
- **THEN** Buildr MUST 启动或复用本机单实例 HTTP runtime，并在 ready 后按选项打开浏览器
- **AND** 非 Web CLI MUST NOT 启动 HTTP 服务

#### Scenario: 图形入口启动
- **WHEN** 用户点击已验证的 `Buildr Web` 本机 Launcher
- **THEN** wrapper MUST 使用绝对 Host Node 与 package entry 执行 `web --launcher-binding <binding>`，由同一Buildr runtime等待health/readiness并打开浏览器
- **AND** MUST NOT 启动第二份 Buildr、复制 runtime、使用 shell PATH 或嵌入桌面 WebView

#### Scenario: binding 已漂移
- **WHEN** Launcher 记录的 Node、entry、package root、prefix、payload 或 ownership identity 与当前文件事实不符
- **THEN** Launcher MUST fail closed、写入可诊断日志并提示 `buildr web launcher repair`
- **AND** MUST NOT 尝试 PATH 中的另一个 `buildr`

#### Scenario: Launcher 复用当前 binding 实例
- **WHEN** Launcher 发现同 released profile 的健康实例，且实例 `launcherIdentity.bindingIdentity` 与当前 binding 精确匹配
- **THEN** Runtime MUST 复用该实例并打开其页面
- **AND** MUST NOT 重启实例或创建第二个后台 runner

#### Scenario: Launcher 接管同 installation 的前台 CLI 实例
- **WHEN** Launcher 发现同 released profile 的健康实例，实例没有 `launcherIdentity`，且其 npm installation、payload 与 protocol identity 均与当前 binding 匹配
- **THEN** Runtime MUST 在 profile-scoped 单实例锁内重新认证实例，通过公开 instance secret 优雅停止旧实例，并按当前 binding 端口策略启动新实例
- **AND** Launcher MUST 只在新实例 health 返回当前 binding identity 后打开浏览器并报告成功
- **AND** 新实例 MUST 不依赖原 CLI 终端继续存活

#### Scenario: Launcher 受控替换同 slot 的旧 binding 实例
- **WHEN** 健康实例由旧 Launcher binding 启动，且其 installation slot 与 Launcher ownership 可证明和当前 binding 连续
- **THEN** Runtime MUST 在同一单实例锁内优雅停止旧实例并启动当前 binding 实例
- **AND** MUST NOT 并行运行两个 released writer

#### Scenario: Launcher handoff ownership 无法证明
- **WHEN** 健康实例属于另一 profile、另一 installation slot、foreign Launcher，或缺少完成安全交接所需的身份事实
- **THEN** Runtime MUST fail closed 并保留现存实例与 receipt
- **AND** MUST NOT 强杀、覆盖、跨 profile 停止或启动第二个实例

#### Scenario: Launcher handoff 超时
- **WHEN** 可接管实例未在有界时间内完成认证退出，或并发 Launcher 未等到当前 binding 的健康实例
- **THEN** Runtime MUST 返回可诊断失败并保留可恢复现场
- **AND** MUST NOT 把旧 CLI 实例或任意健康实例报告为 Launcher 托管成功

#### Scenario: 前台实例收到 SIGHUP
- **WHEN** 非 Windows Buildr Web Runtime 收到 `SIGHUP`
- **THEN** Runtime MUST 按优雅关闭路径停止 HTTP server 并清理仍匹配本实例的 receipt
- **AND** 该清理 MUST NOT 把普通 CLI 启动解释为 Launcher 托管

### Requirement: npm Launcher 必须暴露可诊断身份和失败反馈
Buildr MUST 让 Launcher status 展示 channel、Buildr version、Host Node version/executable identity、package entry、npm prefix、protocol/payload identity、ownership identity与target，并让图形启动失败在平台可见输出中提示status/repair动作。输出 MUST 不泄露 token、完整环境变量或 Workspace secret。

#### Scenario: Launcher ready
- **WHEN** binding、target、Host Node、entry 与 formal npm origin 全部匹配
- **THEN** `launcher status --json` MUST 报告 `ready` 和稳定 closed identity fields
- **AND** CLI version、Web health 与 Launcher binding MUST 报告相同 Buildr/protocol/payload/installation identity

#### Scenario: 图形启动失败
- **WHEN** Host Node 不兼容、entry 不存在、payload 漂移或 Web readiness 失败
- **THEN** wrapper MUST 给出用户可见的简短失败反馈、日志位置和 repair/retry 动作
- **AND** MUST NOT 静默启动未知安装或暴露敏感参数

### Requirement: development 与 npm Launcher 必须安全独立更新
Development launcher MUST继续以checkout-backed `Buildr Web Dev`独立存在，并 MUST与npm-owned `Buildr Web`使用不同名称、binding schema、target、ownership identity和默认Web Data Root。两者都 MUST是无Node/源码复制的薄投射，且 Launcher安装、更新、停止与重启 MUST只作用于matching channel实例。

#### Scenario: 重建 development launcher
- **WHEN** 当前checkout identity改变并执行canonical development launcher更新
- **THEN** Buildr MUST在staging验证checkout、development Host Node、entry、development profile与Web readiness后原子替换`Buildr Web Dev`
- **AND** MUST NOT修改npm-owned Launcher、released instance或released Workspace registry

#### Scenario: npm Launcher 更新
- **WHEN** npm package update刷新已存在Launcher
- **THEN** Buildr MUST只刷新同ownership npm binding并继续使用released默认Root
- **AND** MUST NOT修改development checkout、runtime、`Buildr Web Dev`或development instance

### Requirement: npm Launcher 卸载必须保留用户工作资产
Launcher uninstall MUST 只移除 Launcher target、binding、owned shortcut metadata 与 Launcher 自身日志索引，并 MUST 保留 npm installation 与全部 Workspace/Agent/user data。

#### Scenario: npm Launcher 卸载
- **WHEN** matching npm installation 执行 `buildr web launcher uninstall`
- **THEN** Buildr MUST 删除其拥有的 `Buildr Web.app` 或 Start Menu shortcut 与 binding
- **AND** npm package、Workspace Registry、Workspace SQLite、Workspace assets、Agent runtime 与日志内容 MUST 保留

#### Scenario: ownership 无法证明
- **WHEN** target 或 binding 缺失、损坏或属于另一 installation
- **THEN** uninstall MUST fail closed 并列出未删除的精确 target
- **AND** MUST NOT 递归清理 Applications、Start Menu、npm prefix 或 user data root

### Requirement: 旧 Launcher 入口必须由 closed ownership 控制
新 npm Launcher install/repair MUST NOT 自动接管旧 development、SEA、平台 installer或foreign wrapper。只有当前closed npm Launcher binding与同installation slot ownership精确匹配时才能原子刷新；其他旧入口 MUST 原样保留并要求用户决定。

#### Scenario: 刷新现有 npm wrapper
- **WHEN** install或npm update发现现有入口持有当前schema且绑定同一 npm package root/prefix installation slot
- **THEN** Buildr MUST 先验证新binding与wrapper结构，再原子替换现有投射
- **AND** MUST NOT复制旧Node、源码或runtime到新Launcher

#### Scenario: 发现平台或 foreign 入口
- **WHEN** target 由旧平台 installer、legacy无closed binding入口、其他 npm prefix、development channel 或外部应用拥有
- **THEN** install/repair MUST fail closed 并报告冲突 ownership
- **AND** MUST NOT 删除、覆盖或重新签名该入口

### Requirement: Buildr 当前必须只通过 npm 提供完整 Web
Buildr 当前 MUST NOT 提供或宣传平台安装。完整 Buildr Web MUST 由 npm package 提供；图形 Launcher 只作为 npm installation 的显式本机投射，并 MUST 在缺少兼容 Host Node 或 formal npm origin 时拒绝安装。

#### Scenario: 普通 npm 安装
- **WHEN** 用户完成 `npm install -g @buildr-ai/buildr`
- **THEN** 完整 CLI 与 `buildr web` MUST 可用
- **AND** 系统 MUST NOT 自动生成 `.app`、Start Menu shortcut、SEA、PKG/MSI 或登录启动项

#### Scenario: 请求无需 Node 的平台安装
- **WHEN** 用户请求当前不支持的 self-contained 平台安装
- **THEN** 文档与诊断 MUST 明确当前正式渠道需要兼容 Node/npm
- **AND** MUST NOT 提供未验证的下载链接、unsigned installer 或隐藏 SEA fallback

### Requirement: npm Buildr Web runtime 必须只按显式 web 命令启动
npm Buildr Web HTTP/runtime MUST 只在图形 Launcher 或用户显式执行 `buildr web` 时启动。`buildr --help`、version、Doctor、status、Task 与其他普通 CLI 命令 MUST NOT 启动、探测复用或遗留 HTTP listener，除非公开契约明确要求访问现有 Web instance。

#### Scenario: 图形入口启动 Web
- **WHEN** 用户打开 npm-owned `Buildr Web` Launcher
- **THEN** wrapper MUST 通过 binding 执行同一 npm package 的 `web` command 并等待 health/readiness 后打开浏览器
- **AND** MUST NOT 启动第二份 runtime executable 或桌面 WebView

#### Scenario: 普通 CLI 不启动服务
- **WHEN** 用户在无现有实例的环境执行 `buildr --help` 或代表性非 Web CLI
- **THEN** 命令 MUST 正常完成且没有 Buildr HTTP listener 或后台 server process
- **AND** 退出后 MUST 不留下 Web instance identity、port receipt 或 launcher-owned process

### Requirement: Buildr Web HTTP 必须提供全局 Release Awareness 只读接口
Buildr Web Runtime MUST 提供不依赖 Workspace 的全局只读 Release Awareness API，返回与 CLI 相同的 GA/RC snapshot，并 MUST NOT提供从网页执行 npm 更新的 mutation endpoint。

#### Scenario: 全局页面读取版本发布感知
- **WHEN** Buildr Web 客户端请求 `/api/v1/release-awareness`
- **THEN** HTTP interface MUST返回当前安装、stable/candidate 轨道、notices、freshness与next actions
- **AND** MUST NOT要求 workspaceId 或 filesystem target

#### Scenario: Web 查询失败
- **WHEN** Release Awareness 查询不可用
- **THEN** HTTP interface MUST返回可解释的非阻断状态
- **AND** Workspace、Task、Project、Service与文章 API MUST继续可用

#### Scenario: 拒绝网页更新
- **WHEN** 客户端尝试通过 Release Awareness API提交 npm 更新
- **THEN** Buildr Web Runtime MUST不登记对应写路由
- **AND** 用户只能复制命令或把选择交给 Agent

### Requirement: Web HTTP Host 必须按职责拆分
Buildr Web HTTP MUST保留 `server.ts` 作为唯一 server lifecycle/组装入口，并 MUST将请求路由、session/request security、静态资源处理和 response mapping 拆为独立窄模块。拆分后的依赖 MUST从 server 单向指向这些模块，router MUST不拥有 listen、Secret 生成或 resource cleanup。

#### Scenario: 创建本机 Web Server
- **WHEN** Web module 调用 `createLocalWorkspaceServer`
- **THEN** server MUST生成或接收 session/instance secret、创建 loopback HTTP server、管理 listen/close 与 read executor 生命周期
- **AND** route 实现 MUST由独立 router 执行

#### Scenario: 架构验证职责边界
- **WHEN** architecture verifier 检查 `src/web/http`
- **THEN** router、session/request security、static files 与 responses MUST具有独立 owner 文件
- **AND** `server.ts` MUST不重新内联这些职责

### Requirement: Web HTTP 拆分必须保持安全与响应行为
结构迁移 MUST保持现有 Session token、Origin、JSON content type、32 KiB body limit、instance Secret、loopback bind、静态路径穿越防护、CSP/安全 headers、shutdown、route order、HTTP status/body 与 error mapping 行为等价。

#### Scenario: 非法写请求
- **WHEN** 写请求缺少匹配 Origin/session、使用非 JSON content type、body 超限或提交禁止路径字段
- **THEN** Host MUST在 Application mutation 前返回与迁移前相同的 status、error code 和 response envelope

#### Scenario: 静态资源与 App Shell
- **WHEN** 客户端请求 App Shell、合法 dist asset、缺失资源或路径穿越输入
- **THEN** Host MUST保持 index 注入、content type、CSP、安全 header、404 与拒绝行为等价

#### Scenario: health 与 shutdown
- **WHEN** 客户端以正确或错误 instance Secret 访问 health/quit-instance，或以 session 写请求退出应用
- **THEN** Host MUST保持 Secret 校验、ready/stopping 状态、202/403/503 响应、server close 与 onShutdown 行为等价

#### Scenario: HTTP contribution 顺序
- **WHEN** top-level 或 workspace-scoped contribution 匹配请求
- **THEN** router MUST按迁移前顺序调用 contribution
- **AND** Task query guard、fallback 404 与 API error mapping MUST保持等价

### Requirement: 当前本机产品的所有公开 surface 必须使用 Buildr Web 分层术语
当前本机浏览器产品的 CLI、HTTP、页面、日志、安装入口、Launcher、规则和架构说明 MUST 使用 Buildr Web、Buildr Web Runtime、Buildr Web Frontend Service、Buildr Web Launcher 或 Buildr Web Preview；MUST NOT 新增 Buildr Web 或 Buildr Web 的用户可见称呼。

#### Scenario: 检查当前源资产
- **WHEN** 维护者检查非归档的当前源代码和产品文档
- **THEN** 用户可见产品命名 MUST 统一为 Buildr Web 分层术语
- **AND** 已批准的 wire、环境、SQLite/persistent compatibility identity MUST 被明确标为内部兼容标识

### Requirement: 独立完成事实必须隔离专业记录异常
已完成任务的展示 MUST保留任务记录的完成状态；研发、审查、验证或旧收尾记录不可用时 MUST仅报告相关诊断，不伪造机器交付证据。

#### Scenario: 旧研发记录损坏
- **WHEN** 任务已完成且研发记录无法读取
- **THEN** 完成结果仍可读，相关专业信息标记不可用

#### Scenario: 无旧证据
- **WHEN** 完成任务没有候选或收尾运行
- **THEN** 展示 completed，不声称 delivered

### Requirement: 父任务界面必须展示成果和明确完成确认
Buildr Web MUST 展示整体目标、计划入口、实际子任务及结果、独立父任务状态和完成依据；父任务完成确认 MUST 展示所观察范围，要求总体验收说明、子任务处置和明确确认，再通过同一任务应用写入。

#### Scenario: 旧父任务
- **WHEN** 有子任务但没有旧专用计划
- **THEN** MUST 仍显示子任务结果和父任务完成确认。

#### Scenario: 明确确认
- **WHEN** 用户阅读当前结果后确认完成父任务
- **THEN** MUST 提交当前观察身份、验收与界面授权来源；不递归修改子任务。

#### Scenario: 冲突
- **WHEN** 提交前其他入口改变结果
- **THEN** MUST 显示冲突并刷新，旧确认不自动重放。

#### Scenario: 历史完成
- **WHEN** 旧完成结果没有授权依据
- **THEN** MUST 如实展示历史未记录，不补造授权。

### Requirement: Task详情必须只读展示current任务验证报告
Buildr Web MUST 在开发实现节点按需展示任务验证报告（Task Verification Report）的存在性、内容版本、Task scope、测试地图、实际 checks、gaps、结论、report digest、完成时间和现有 current/stale/unknown applicability。页面 MUST 通过任务验证应用（Task Verification Application）读取，MUST 不从 Development gate 或 Execution Record 派生报告。检查的执行状态、未覆盖理由与业务不适用 MUST 分别表达；没有报告 MUST 只表示未记录，不自动推断通过、失败或不适用。

#### Scenario: 查看已有报告
- **WHEN** 用户打开有 current 任务验证报告的开发实现节点
- **THEN** 页面 MUST 显示实际测试体系、选择范围、targets、结果、未覆盖项和结论
- **AND** GET MUST 不执行测试、观察 Git 或修改 Task 事实

#### Scenario: 报告不存在
- **WHEN** Task 尚无报告
- **THEN** 页面 MUST 显示未记录的真实空状态，可提供交给智能体（Agent）按目标判断与验证的入口
- **AND** 其他 Task 专业视图 MUST 正常工作，MUST NOT 因没有 Change 或报告而把验证表述为不适用

#### Scenario: 检查未覆盖而非执行失败
- **WHEN** 报告的 gaps 表明必要范围未执行、环境不可用或缺少测试，而 checks 保留实际 passed/failed 结果
- **THEN** 页面 MUST 分别呈现实际执行结果、缺口与原结论，保留具体原因
- **AND** MUST NOT 新增检查枚举、把所有缺口统一显示为“未通过”或把必要但未完成改成不适用

### Requirement: Buildr Web必须生成独立Task Verification Agent prompt
证据页Agent Action MUST只提交Task ID并生成指导Agent读取Task、改动、测试地图和项目测试事实、直接执行测试、最后record报告的prompt。Buildr Web MUST不生成测试Plan、target identity、Candidate或报告内容。

#### Scenario: 用户请求开始验证
- **WHEN**用户触发“交给智能体验证”
- **THEN**prompt MUST说明开发中的测试不记录、开发完成后才保存有意义报告
- **AND**复制prompt MUST NOT修改报告

### Requirement: Buildr Web必须把Review展示为独立可选意见
Task证据页 MUST独立读取并展示Planning/Completion v2 slots，以`已记录|未记录`、subject identity、method、实际覆盖、未覆盖、发现和`已接受|要求修改`表达Review。页面 MUST不显示current/stale、adopted、gate或统一下一步。

#### Scenario: Review与Development状态不同
- **WHEN** Review已有结果而Development缺失、变化或不可读
- **THEN** Review区块 MUST继续展示保存的Result
- **AND** MUST不根据Development重标Review状态

### Requirement: Buildr Web不得依赖后端Task Review prompt
Review Agent action MUST只在前端形成携带Task ID、review type与必要Task-scoped上下文的短指令，指导Agent读取Skill、inspect current Result和真实subject；MUST不调用后端Review prompt API。

#### Scenario: 用户交给Agent审查
- **WHEN** 用户从Review slot发起Agent action
- **THEN** 前端 MUST生成最小指令且不修改Review Result
- **AND** 后端 MUST不存在Task Review prompt route或DTO

### Requirement: Buildr Web Task Verification Agent action不得依赖后端prompt
Buildr Web MUST在前端形成携带Task ID的最小指令，要求Agent读取项目验证技能（project-verification）与真实现场。前端 MUST不调用、声明或依赖Verification prompt API；后端不存在该route。

#### Scenario: 用户交给Agent验证
- **WHEN** 用户在证据页发起Task Verification Agent action
- **THEN** 前端 MUST生成短指令且不修改Verification Report
- **AND** Agent自行选择并调用已有测试工具

### Requirement: Buildr Web Task 页面必须退出研发与旧交付历史
Buildr Web MUST 以任务记录（Task Record）为任务短目标、状态和结果权威，以独立任务材料应用（Task Materials Application）的引用与真实文件为说明及过程材料来源，按需读取 Review、Verification、Parent facts 与 Task Record 拥有的本机复盘文档。页面 MUST 不请求或展示 Development、Task Environment、Task Candidate、Handoff、Task Planning Identity、Terminal Delivery、旧 Finish history 或独立 Retrospective Application。材料与专业结果 MUST 不被复制为 Web 专用业务状态或统一完成决定。

#### Scenario: 查看没有Development的Task
- **WHEN** 用户打开任意todo、active、completed或abandoned Task
- **THEN** 页面 MUST 正常展示概览、适用任务材料、原型和专业证据；todo 的意向边界 MUST 保持不变，读取不自动形成正文
- **AND** 概览中的复盘卡片缺少登记时 MUST 保持简单空态且不自动提示或写入

#### Scenario: 完成任务
- **WHEN** 用户通过现有Task Record动作完成Task
- **THEN** 页面 MUST展示Task Record保存的结果
- **AND** MUST不要求或查询Development、Environment、Finish history或Retrospective结果证明

### Requirement: Buildr Web Task 详情必须使用唯一 DOM identity
Task 详情加载态与已加载视图 MUST不同时生成重复 `id="task-detail-id"`。真实任务编号的 DOM hook MUST在每个页面最多出现一次。

#### Scenario: 打开已加载详情
- **WHEN** Browser 打开任意 Task detail
- **THEN** `#task-detail-id` MUST恰好匹配一个元素并显示当前 Task ID
- **AND** Task Record facts 内的重复展示 MUST使用不同 hook 或无 ID

### Requirement: Buildr Web 任务信息流必须按 50 条滚动续载
Buildr Web Task 列表 MUST 保持连续滚动的信息流形态，并 MUST 显式以每批 50 条请求 Task query projection。页面 MUST 在用户浏览到当前批次约第 40 条时预取下一批并追加结果，不得要求用户操作传统页码控件。

#### Scenario: 浏览到当前批次第 40 条
- **WHEN** 当前批次有后续结果且用户滚动到该批次约第 40 条
- **THEN** Web MUST 使用当前 `nextCursor` 发起且只发起一次下一批请求
- **AND** 成功结果 MUST 追加到现有信息流，不清空已显示 Task

#### Scenario: 下一批正在读取
- **WHEN** 预取请求尚未结束
- **THEN** Web MUST 保留当前已加载内容并显示局部续载反馈
- **AND** 重复进入预取位置 MUST NOT 为同一 cursor 创建并发重复请求

#### Scenario: 下一批读取失败
- **WHEN** 首批读取成功但后续批次失败
- **THEN** Web MUST 保留已加载 Task 并提供局部重试
- **AND** MUST NOT 把续载失败显示为整个列表为空或首次读取失败

#### Scenario: 已加载最后一批
- **WHEN** 响应返回 `hasMore=false`
- **THEN** Web MUST 停止观察和请求后续批次
- **AND** 信息流 MUST 保留全部已追加结果

### Requirement: Task 信息流搜索与筛选必须作用于完整结果集
Buildr Web MUST 把已防抖关键词、Project、Service、status、hasChildren 与 retrospectiveState 一并提交给 Task query projection。Workspace 或任一查询条件变化时，Web MUST 取消陈旧请求、清空旧分页状态并从第一批重新读取；旧响应不得覆盖或追加到新查询结果。

#### Scenario: 输入搜索关键词
- **WHEN** 用户修改任务搜索词且短防抖结束
- **THEN** Web MUST 从第一批请求服务端完整筛选结果
- **AND** MUST NOT 只过滤当前已加载批次

#### Scenario: 修改筛选条件
- **WHEN** 用户确认新的状态、Project、Service、Child 或复盘筛选
- **THEN** Web MUST 废弃旧 cursor 与已追加批次，并按新条件读取首批 50 条

#### Scenario: 新旧续载响应交错
- **WHEN** 旧查询的首批或续载响应晚于新查询响应到达
- **THEN** Web MUST 只采用当前 Workspace、查询条件与请求代次匹配的响应
- **AND** 旧响应 MUST NOT 改变 tasks、匹配数量、filter options、续载状态或空状态

### Requirement: Task 信息流排序必须由服务端保持跨批一致
分页查询 MUST在服务端按`active → todo → completed → abandoned`状态优先、`updatedAt DESC`和`taskId ASC`排序，并使用同一顺序的索引与cursor。客户端 MUST按批次顺序追加，不得在单批或已加载集合中重新排序而破坏全局顺序。

#### Scenario: 多批次包含不同状态和相同更新时间
- **WHEN** 完整筛选结果跨越多个批次，并包含四种状态或相同`updatedAt`的Task
- **THEN** 用户观察到的完整信息流 MUST保持active、todo、completed、abandoned，再按`updatedAt`倒序和`taskId`正序排列
- **AND** 批次边界 MUST不产生重复或遗漏

#### Scenario: 后续批次不覆盖首批元数据
- **WHEN** Web使用cursor追加第二批及以后Task
- **THEN** Hook MUST保留首批filter options和匹配计数，并只追加当前批次Task与更新hasMore/nextCursor
- **AND** 后续响应的空filter options MUST不清空筛选控件

### Requirement: Buildr Web任务目录必须默认展示四态信息流
Buildr Web Task列表首次进入和清除筛选 MUST使用`status=open`，并 MUST按进行中、待办顺序连续展示；显式`all`时 MUST按进行中、待办、已完成、已放弃顺序连续展示；`open|todo|active|completed|abandoned` MUST继续作为显式状态筛选。选择复盘筛选时 MUST保持`all`，除非用户随后主动选择其他状态。

#### Scenario: 首次进入列表
- **WHEN** Workspace同时包含todo、active、completed与abandoned Tasks
- **THEN** 页面首个Task list请求 MUST携带`status=open`
- **AND** 信息流 MUST按active、todo顺序展示首批与后续批次，用户可显式选择全部历史

#### Scenario: 清除筛选
- **WHEN** 用户清除Task列表筛选
- **THEN** 页面 MUST恢复`status=open`并从未结束信息流首批重新读取

#### Scenario: 显式查看未结束任务
- **WHEN** 用户选择“未结束”筛选
- **THEN** 页面 MUST提交`status=open`并只显示active与todo
- **AND** 排序 MUST保持active先于todo

### Requirement: Task搜索必须保持百万级索引边界
Buildr Web MUST只在普通搜索关键词达到3个Unicode字符后提交服务端查询；不足3个字符时 MUST显示简短提示并保留当前结果，不得发起全表回退搜索。以`#`开头的完整合法Task ID MUST允许立即精确查询。

#### Scenario: 输入短关键词
- **WHEN** 用户输入1至2个Unicode字符且不是完整`#task-id`
- **THEN** 页面 MUST提示“至少输入3个字符”并停止新的搜索请求
- **AND** MUST不清空或替换当前已加载信息流

#### Scenario: 输入可索引关键词
- **WHEN** 用户输入至少3个Unicode字符且短防抖结束
- **THEN** 页面 MUST从第一批请求服务端FTS筛选结果

### Requirement: 技能页必须支持连续浏览真实工作方法
工作空间技能页 MUST 提供紧凑列表、名称标识用途搜索、来源筛选和数量。点击技能 MUST 打开同类复用的右侧详情分屏，提供说明/原文、相关资料和管理信息。关闭 MUST 保留列表上下文，切换工作空间 MUST 丢弃旧内容与陈旧响应。

#### Scenario: 查找并阅读资料
- **WHEN** 用户搜索技能并打开说明中的技能内相对文档链接
- **THEN** 页面 MUST 在当前分屏内读取资料并支持返回，不要求操作资源管理器

#### Scenario: 空结果与读取失败
- **WHEN** 筛选无结果或详情读取失败
- **THEN** 页面 MUST 区分无匹配与错误，提供清除筛选或局部重试

### Requirement: 技能维护交接必须表达真实执行边界
添加已有来源、描述需求创建、调整及启停 MUST 生成携带当前工作空间和目标技能事实的可复制智能体指令。生成或复制 MUST NOT 修改技能状态、安装内容或声称执行成功；必需技能 MUST 不提供停用动作。需求 MUST 在同页实时渲染为完整指令并支持一键复制；关闭二级抽屉 MUST 保留本页按技能隔离的草稿，刷新或离开页面清除。一级详情 MUST 保持挂载及阅读状态，关闭二级或 Esc 仅回到一级。复制失败 MUST 明确提示并选中完整指令供手动复制。

#### Scenario: 调整已有技能
- **WHEN** 用户描述调整需求并复制指令
- **THEN** 指令 MUST 包含当前工作空间与技能标识，要求核对当前源及维护归属，页面明确技能尚未修改

#### Scenario: 添加技能
- **WHEN** 用户提交目录、来源链接或创建需求
- **THEN** 页面 MUST 仅形成可查看的交接指令，不在网页自动读取任意目录、下载、创建或安装

#### Scenario: 启停交接
- **WHEN** 用户请求启用或停用非必需技能
- **THEN** 页面 MUST 交接必要依赖与同步检查，保留原清单状态，执行后可刷新查看真实事实

#### Scenario: 技能页直接访问与刷新
- **WHEN** 用户直接打开或刷新合法工作空间的 `/skills` 地址
- **THEN** HTTP MUST 返回页面并重新读取当前工作空间技能，不返回资源不存在

#### Scenario: 连续调整与复制
- **WHEN** 用户在资料阅读中打开调整抽屉、输入需求并复制
- **THEN** 指令 MUST 实时更新且不要求生成或返回修改步骤
- **AND** 关闭二级后 MUST 恢复原资料及焦点，重新打开保留草稿
- **AND** 修改需求后 MUST 清除针对旧指令的已复制反馈

### Requirement: 文章修改必须使用当前项目文件版本
文章新建、更新和删除 MUST 写入已登记受控项目的 `docs/publications/`；读取 MUST 零写入。更新和删除 MUST 校验当前文章版本，保留未修改的前置元数据（Front Matter）和平台发布记录，不创建数据库正文副本。所有 HTTP 写入 MUST 复用本机会话、同源及有界请求检查。

#### Scenario: 创建和修改文章
- **WHEN** 用户在明确项目中新建或基于当前 revision 保存合法标题、摘要、正文和稿件状态
- **THEN** 应用 MUST 返回实际保存的同一文章及新 revision，重新打开仍可读取
- **AND** 既有 `id`、平台记录和非本次修改的元数据 MUST 保留

#### Scenario: 外部修改发生冲突
- **WHEN** 文件已被其他入口修改，而保存或删除使用旧 revision
- **THEN** 应用 MUST 拒绝覆盖，页面 MUST 保留用户输入并允许读取最新稿件比较

#### Scenario: 删除含共享资源的文章
- **WHEN** 用户确认删除当前版本的文章
- **THEN** 应用 MUST 只删除该文章，MUST NOT 自动删除同目录资源或外部发布内容

### Requirement: 编辑器必须管理文章的本地资源与引用
编辑器 MUST 展示当前文章引用的图片与附件，并能浏览所属项目 `docs/publications/assets/` 的资源。上传 MUST 使用明确文章身份和 revision，生成不覆盖已有文件的名称；成功后 MUST 返回真实相对路径，可插入图片或附件 Markdown 引用。上传成功与正文保存 MUST 分别表达。

#### Scenario: 编辑已有图片文章
- **WHEN** 用户打开含 `![alt](assets/name.webp)` 的既有文章
- **THEN** 编辑器和阅读页 MUST 展示该图片与路径，保存未修改正文后引用 MUST 仍可使用

#### Scenario: 上传并插入图片和附件
- **WHEN** 用户上传允许类型和体积内的图片或附件
- **THEN** 文件 MUST 写入所属项目固定 `assets/` 目录，返回唯一相对名称，页面 MUST 可预览或下载并插入正确引用
- **AND** 同名文件 MUST NOT 被静默覆盖；未插入或未保存正文 MUST NOT 被表示为引用已保存

#### Scenario: 不安全的资源输入
- **WHEN** 上传或读取包含路径穿越、符号链接、未允许类型、伪造图片或超限内容
- **THEN** 操作 MUST 局部拒绝并保留已有文章与资源，其余阅读仍可用

### Requirement: installation status 必须区分同槽位旧版本实例与外来实例

Buildr 的公开 `installation status` MUST 在健康探测就绪之外比对运行中实例的产品身份与当前安装身份。released 实例健康但 `productIdentity`/`launcherIdentity` 所示安装身份与当前登记安装不一致时，Buildr MUST 判断该实例是否与当前安装属于同一安装槽位（installation slot）：由 Launcher 启动的实例以其 `launcherIdentity.installationSlotIdentity` 对比当前 binding；无 `launcherIdentity` 的实例以 `productIdentity.installationIdentity` 对比产品安装登记中同 `entryPath`/`productRoot` 的相邻记录。可证明同槽位时 MUST 将 `instances.released.status` 报告为 `stale` 并说明运行版本落后于安装版本、可经 Launcher 完成重启交接；无法证明同槽位时 MUST NOT 报告为可重启状态，保留可供消费方 fail closed 的身份事实。development 实例不因版本差异报告 `stale`。

#### Scenario: 同槽位旧版本实例报告可重启

- **WHEN** npm 安装更新后，同一安装槽位启动的旧版本 released 实例仍健康运行
- **THEN** `installation status` MUST 将 `instances.released.status` 报告为 `stale`，并保留实例地址、PID 与已观察身份
- **AND** `reason` MUST 说明运行版本与当前安装版本不一致且可经 Launcher 重启交接

#### Scenario: 同槽位旧版本实例触发入口重启

- **WHEN** 实例因同槽位旧版本报告为 `stale`，且消费方执行 Launcher 启动
- **THEN** Runtime MUST 走既有 Launcher handoff 语义：优雅停止旧实例并按当前 binding 启动新实例
- **AND** MUST NOT 并行运行两个 released 实例或强杀未经认证的进程

#### Scenario: 外来实例保持拒绝语义

- **WHEN** 健康 released 实例的安装槽位无法证明属于当前安装，或 channel 为 `profile-conflict`
- **THEN** status MUST NOT 将其报告为 `stale` 可重启，消费方的既有身份匹配拒绝行为继续生效
- **AND** MUST NOT 丢失实例已观察身份与 URL 事实

#### Scenario: development 实例不因版本报告 stale

- **WHEN** development 实例健康运行且其构建版本与登记开发安装不一致
- **THEN** status MUST 保持既有开发实例判定，不因版本差异降级为 `stale`

### Requirement: 普通任务材料必须独立于 OpenSpec 读取并复用文件边界
任务材料命令行与任务限定超文本传输协议（HTTP）入口 MUST 调用同一独立材料应用（Task Materials Application），通过正式任务查询确认任务存在，再按已登记项目范围和受管工作树（Worktree）证据复用普通 Markdown 文件读取边界。普通材料读取 MUST 不依赖 OpenSpec Query、Change availability 或 Change artifact 发现。清单 MUST 固定为主工作空间（Canonical Workspace）的 `.buildr/local/task-materials/<task-id>/materials.json`，只保存唯一说明及零到多个方案、实施、交付的逻辑引用；正文 MUST 来自同任务本机 Markdown 或 Task scope 内的项目相对 Markdown，不复制入清单或 Task Record。

#### Scenario: 没有 Change 的普通任务
- **WHEN** 任务存在且合法材料引用指向任务本机或 scope 内项目正文，但没有 OpenSpec Change
- **THEN** 命令行与 HTTP MUST 返回相同材料引用、当前正文、来源、实际摘要和逐项诊断
- **AND** MUST NOT 为读取调用 OpenSpec 查询、扫描 Change 或要求创建虚假项目及 Change

#### Scenario: 项目正文位于候选工作树
- **WHEN** 合法项目来源引用对应可证明身份的 matching Worktree
- **THEN** 普通读取 MUST 使用该候选实际文件根及未提交正文，并保持后续相对导航的任务现场
- **AND** 缺失或身份冲突 MUST 返回局部诊断，MUST NOT 静默回退 retained 同名旧正文

#### Scenario: 归档后读取稳定任务说明入口
- **WHEN** 用户在 active 或 archived Change Brief 中点击 `@project/tasks/<task-id>/brief.md` 形式的限定项目根逻辑引用
- **THEN** 文档解析 MUST 在同一已确认任务及项目范围内打开相同任务说明，不按 Change 目录深度拼接
- **AND** 普通相对 Markdown 引用 MUST 保持原语义，逻辑前缀 MUST NOT 成为任意 Workspace 路径入口

#### Scenario: 材料读取零写入
- **WHEN** 客户端 inspect、打开或刷新任务材料
- **THEN** 应用 MUST 只返回当前材料事实，不更新清单、Task Record、系统时间、状态或专业结果
- **AND** Task 列表 MUST 不扫描材料正文，不批量生成或迁移历史说明

### Requirement: 任务材料接口必须保护身份范围和独立观察版本
任务材料接口（API）MUST 先解析已登记 Workspace 与真实 Task，使用固定 task-local 或限定 project-relative 来源，不接受任意 root、target、绝对路径或工作树物理路径。路径穿越、符号链接、非普通文件、非法编码与超限正文 MUST 被拒绝，单项失效 MUST 只影响相应材料。关联写入 MUST 使用已观察 `expectedCurrent`，任务本机正文写入 MUST 使用已观察 `expectedDocumentDigest`，保持各自版本保护与原子发布；项目正文继续通过真实工作树文件工具维护，HTTP MUST 不提供任意项目文件写入。写请求 MUST 复用同源、session、JSON、请求体大小与未知字段拒绝边界。

#### Scenario: 陈旧引用或正文写入
- **WHEN** 关联清单或任务本机正文在读取后已被另一入口修改
- **THEN** 对应写入 MUST 明确返回冲突且保留现有事实，调用方 MUST 重读后判断
- **AND** MUST NOT 静默覆盖、自动重放或通过 Task Record mutation 保存材料版本

#### Scenario: 删除失效引用
- **WHEN** 旧材料引用失效而调用方按当前关联版本明确解除该引用
- **THEN** 应用 MUST 允许可独立验证的解除关联，不因其他未新增旧引用不可用阻塞整个更新
- **AND** 解除引用 MUST 不删除正文、任务或专业结果

#### Scenario: 伪造其他任务或任意路径
- **WHEN** 请求指向不存在任务、其他任务固定目录、scope 外项目或越界路径
- **THEN** 接口 MUST 在对应文件读写前拒绝请求且零副作用
- **AND** MUST NOT 回退当前目录、其他任务或同名主目录文件

#### Scenario: 任务材料不接管专业权威
- **WHEN** 某项材料写入或读取失败，但 Task Record 与专业结果自身有效
- **THEN** 页面及命令行 MUST 保留其他安全可读事实，材料应用 MUST 不计算审查适用性、验证结论或任务完成许可
- **AND** MUST NOT 自动修改旧 brief、归档、专业历史或任务状态

### Requirement: Task 说明必须由记录字段提供正文
Buildr Web MUST 在任务详情的说明节点，通过任务记录应用读取 Task Record.brief 的真实 Markdown 正文，MUST NOT 以 OpenSpec Change、intent 或聊天作为唯一说明来源。Task title、intent、范围和其他专业事实 MUST 保持各自可读。任务可以关联零到多个 Change，变更说明（Change Brief）MUST 作为具体规范变化的辅助阅读来源；旧任务 brief 为空时 MUST 显示真实缺失并在方案辅助来源保留 Change Brief 只读入口，不将其作为任务正文，不合并多个 Brief，也不选主 Change。

#### Scenario: 查看含 Brief 的关联 Change
- **WHEN** 用户打开含有可解析 Change 引用且该 Change 提供 Brief 的任务
- **THEN** 页面 MUST 保留该 Change Brief 原文和 Change identity 的只读阅读入口，并与独立任务说明区分
- **AND** 页面 MUST 提供从当前 Task 进入该 Change 技术 artifacts 的 Task-scoped 链接

#### Scenario: 一个 Task 关联多个 Change
- **WHEN** Task Record 保存多个 Change 引用
- **THEN** 页面 MUST 按每个已保存引用分别提供可用 Change Brief 或其不可用状态，独立说明节点仍读取唯一 Task Brief
- **AND** 页面 MUST NOT 推断、标记或合并任一“主 Change”，也不得用旧 Brief 覆盖记录 brief

#### Scenario: Brief 或关联 Change 不可用
- **WHEN** 已保存的 Change 引用无法解析，或可解析 Change 没有 Brief
- **THEN** 页面 MUST 展示该引用的真实 unavailable 状态
- **AND** Task 的 title、intent、独立材料和其他可用事实 MUST 继续可读
- **AND** 页面 MUST NOT 生成、保存、推断或从全局目录查找 Brief

#### Scenario: Task 没有关联 Change
- **WHEN** Task Record 没有 Change 引用
- **THEN** 页面 MUST 显示明确的无关联 Change 状态，并直接读取记录 brief，其他正式任务材料按需读取
- **AND** 页面 MUST NOT 扫描 Workspace、Project 或 Worktree 以发现 Change，也不得因空 `changes` 而跳过说明读取

#### Scenario: 已有关联说明当前不可读
- **WHEN** 任务记录 brief 为空或详情读取失败
- **THEN** 页面 MUST 如实显示未填写或记录读取失败，不依赖文件来源诊断
- **AND** MUST NOT 自动改用 Change Brief、intent 或其他同名文档伪装说明已齐备

### Requirement: 文章页必须发现任务工作树草稿

文章应用 MUST 依据已登记的任务工作树证据发现任务范围内项目 `docs/publications/` 中新增或修改的有效文章。发现 MUST 读取证据登记的检出位置，并以文件系统观察核对：检出目录存在且路径不经过符号链接、其 `.git` 登记指向证据记录的来源仓库 Git 公共目录、当前分支与登记一致；文件系统核对不一致或检出位置缺失的来源 MUST 不列出其草稿，并作为局部诊断上报。它 MUST 将这些候选作为草稿并返回来源任务标识与标题；MUST 区分主目录及不同任务的同名文章，且 MUST NOT 因任务已完成而隐藏仍存在的稿件。未变化的主目录文章副本 MUST NOT 重复列入。草稿的正文、原文、图片读取与保存 MUST 在访问时重新核对任务范围、项目登记及工作树身份，列表发现本身不替代该核对。

#### Scenario: 已完成任务中的新文章

- **WHEN** 已完成任务的有效工作树中有主目录尚不存在的文章
- **THEN** 文章页 MUST 显示该草稿及可打开的来源任务，支持正文和原文预览

#### Scenario: 多个来源有同名文章

- **WHEN** 主目录及两个任务工作树包含同一项目同一文章标识的不同稿件
- **THEN** 列表、深链接、阅读、收藏及资源 MUST 分别绑定对应来源，不能覆盖或混淆

#### Scenario: 未变化的文章副本

- **WHEN** 工作树稿件与当前主目录稿件内容版本相同
- **THEN** 文章页 MUST 保留主目录文章并排除重复候选

#### Scenario: 登记来源已漂移

- **WHEN** 工作树证据存在，但登记的检出位置被移除、为符号链接、其 Git 登记不指向证据来源或当前分支与登记分支不一致
- **THEN** 列表 MUST 跳过该来源的草稿并给出局部诊断，MUST NOT 退回同名主目录稿件或以未核对目录顶替

#### Scenario: 开发入口与安装包行为一致

- **WHEN** 用户通过开发入口或已安装产品包的普通文章页查看当前工作空间
- **THEN** 两种入口 MUST 都能发现合法任务工作树草稿并读取对应正文、来源任务和图片，不能依赖临时预览模式

### Requirement: 工作树文章预览必须保持来源与读取边界

工作树文章详情、保存与资源 MUST 重新核对任务范围、项目登记及工作树身份，并从同一工作树固定文章目录读取。图片与附件 MUST 保持原有类型、相对路径及符号链接限制；MUST NOT 接受任意目录参数或在来源失效时退回同名主目录文件。预览与编辑 MUST 保持来源，不复制、集成或发布稿件，MUST NOT 将工作树稿件暴露为主目录编辑、上传或删除目标。

#### Scenario: 正文和图片来自工作树
- **WHEN** 工作树稿件引用合法本地图片且主目录中有同名不同图片
- **THEN** 阅读器 MUST 显示工作树正文与图片，并标明来源任务

#### Scenario: 工作树失效或资源越界
- **WHEN** 来源工作树被移除、身份变化，或图片路径越界、为符号链接
- **THEN** 对应读取 MUST 返回准确不可用诊断，其他来源文章仍可查看

#### Scenario: 保持主目录写入行为
- **WHEN** 用户查看工作树草稿或编辑主目录文章
- **THEN** 草稿编辑 MUST 作用于原工作树稿件并保留来源任务入口，主目录文章原有受版本保护的编辑行为 MUST 保持有效

### Requirement: 文章阅读必须保持有界且一致的内容宽度

文章阅读器 MUST 在宽屏及展开阅读时保持居中且具有适宜宽度上限的正文列，配图 MUST 与正文使用相同可用宽度；窄屏 MUST 随容器缩小且不产生页面横向溢出。章节目录 MUST 从真实标题生成并能定位对应章节。

#### Scenario: 宽屏展开及窄屏阅读
- **WHEN** 用户在宽屏展开阅读文章，或在窄屏查看带大图和章节标题的文章
- **THEN** 正文与图像 MUST 对齐并保持宽度约束，章节目录 MUST 可用

### Requirement: 人必须能够校准工作树文章措辞

文章页 MUST 复用现有编辑器支持修改工作树稿件的标题、摘要和正文，保存到相同来源任务的原文件，保留其他元数据及资源。保存 MUST 校验已观察的来源身份和内容版本；来源失效或版本变化 MUST 明确拒绝覆盖并保留用户输入，最新稿件对照 MUST 读取同一来源。编辑行为 MUST NOT 自动执行 Git 提交、集成、发布或改变任务状态。

#### Scenario: 修改措辞后保存和回读
- **WHEN** 用户编辑工作树草稿的标题、摘要或正文并保存
- **THEN** 原工作树文件 MUST 保存新内容，列表和阅读器 MUST 更新，主目录及其他任务同名稿件 MUST 保持不变，图片预览 MUST 仍来自原工作树

#### Scenario: 外部修改或来源变化
- **WHEN** 智能体修改了同一稿件，或用户编辑期间来源根、文件身份或工作树有效性发生变化
- **THEN** 保存 MUST 拒绝使用旧观察覆盖当前内容，保留输入并允许从同一来源对照最新稿件，不回退主目录

#### Scenario: 原文内直接修改
- **WHEN** 用户切换到原文并校准措辞
- **THEN** 原文 MUST 能原位编辑并保存或取消，保留同一来源和冲突保护；身份、状态及发布记录不可经该文字入口静默更改，格式错误保留输入并给出提示

#### Scenario: 工作树阅读入口精简
- **WHEN** 用户阅读工作树草稿
- **THEN** 页面 MUST 提供原文内编辑，MUST NOT 在顶部重复展示“编辑文章”按钮；普通文章管理入口、列表编辑及普通文章已有编辑链接 MUST 保持兼容

### Requirement: 共享登记列表拒绝临时根
共享 Profile 的 Workspace 登记列表 MUST 只登记长期真实 Workspace root。是否属于共享登记范围 MUST 按本次写入的登记文件是否就是该 Profile 的共享长期登记文件来决定，按文件真实身份判定并归一符号链接，MUST NOT 以是否设置 `BUILDR_APP_DATA_DIR` 或等价覆盖变量作为判据。当写入目标即共享 Profile 登记文件时，登记入口 MUST 拒绝以下一次性位置：操作系统临时目录或其下任何路径、`/tmp` 与其符号链接目标下的路径、以及路径位于任一 `.worktrees/` 目录内的任务工作树（Worktree）检出。当写入目标是与共享登记文件不同的隔离数据根（预览实例、指向独立目录的显式覆盖与测试环境）时，MUST 继续允许登记其目标，包括临时位置。即使设置了覆盖变量，只要其指向共享 Profile 数据根，仍 MUST 按共享范围拒绝临时位置。

#### Scenario: 共享登记拒绝临时目录

- **WHEN** 通过写入共享 Profile 登记文件的实例登记位于系统临时目录或 `/tmp` 下的 Workspace
- **THEN** Application MUST 以明确错误码拒绝登记，说明该位置为一次性目录
- **AND** 登记列表 MUST 保持不变

#### Scenario: 共享登记拒绝任务工作树检出

- **WHEN** 通过写入共享 Profile 登记文件的实例登记位于 `.worktrees/` 下的 Workspace
- **THEN** Application MUST 以明确错误码拒绝登记
- **AND** 错误信息 MUST 提示使用 Task Preview 或等价隔离入口

#### Scenario: 覆盖变量指向共享数据根仍拒绝临时目录

- **WHEN** 进程设置了 `BUILDR_APP_DATA_DIR` 且其值指向共享 Profile 数据根，登记位于临时目录的 Workspace
- **THEN** Application MUST 以共享范围拒绝登记，错误码为 `workspace_registry_ephemeral_root`
- **AND** 共享登记列表 MUST 保持不变

#### Scenario: 隔离数据根可登记临时位置

- **WHEN** 预览实例或其他写入目标不同于共享登记文件的隔离进程登记位于临时目录的 Workspace
- **THEN** 登记 MUST 写入该实例自身的登记列表并正常返回
- **AND** 共享登记文件 MUST 保持不变

### Requirement: 预览登记列表合并共享条目
持有 `buildr.local-app-preview` owner identity 且数据根已隔离的 Preview 实例，其 Workspace 登记查询 MUST 返回本预览登记列表与共享 Profile 登记列表的合并结果；共享条目标记为只读来源。预览中的移除操作 MUST 只作用于本预览登记列表；目标仅存在于共享列表时 MUST 返回明确诊断而不是静默成功或"未登记"。共享登记文件缺失或损坏 MUST NOT 阻止预览展示本预览登记条目。

#### Scenario: 预览列表可见共享工作空间
- **WHEN** 共享 Profile 已登记真实 Workspace，预览实例启动并查询登记列表
- **THEN** 返回结果 MUST 同时包含共享条目（标记共享来源）与本预览登记条目
- **AND** revision MUST 仍指向本预览登记文件

#### Scenario: 预览移除共享条目返回诊断
- **WHEN** 在预览实例中请求移除仅存在于共享 Profile 登记列表的 Workspace
- **THEN** Application MUST 返回明确诊断说明该条目属于共享登记列表
- **AND** 共享登记文件 MUST 保持不变

### Requirement: 首次开始工作必须触发scope内声明核对
Buildr Web生成Start Work Agent prompt时 MUST要求Agent在任务分流前通过 `buildr` 准备指引与 `project-testing` 只读检查所选Project及可选Service的Preparation与Verification声明。Prompt生成 MUST不读取代码树来生成声明候选，也 MUST不写Project文件。

#### Scenario: Project-only开始工作
- **WHEN** 用户选择Project但不选择Service
- **THEN** prompt MUST触发Project-only 声明核对
- **AND** MUST明确Service不是必需范围

#### Scenario: Service-scoped开始工作
- **WHEN** 用户选择一个Service开始工作
- **THEN** prompt MUST触发Project与该Service的声明核对
- **AND** MUST不检查或安装未选择Service

### Requirement: 工作空间管理与目录使用计划的页面和操作模式
工作空间管理 MUST 与计划共享侧栏导航模式；管理和目录 MUST 使用统一的工具栏、按状态计数筛选、搜索、刷新、两行列表、空态、抽屉和操作反馈。

#### Scenario: 管理与编辑
- **WHEN** 用户从侧栏查看工作空间并打开记录
- **THEN** 详情抽屉展示完整信息，不切换工作范围；编辑与助手设置使用共用设置抽屉，取消或关闭保留列表上下文，未保存的输入不会静默丢弃
- **AND** 用户可通过侧栏切到计划或回到原会话

#### Scenario: 添加与准备
- **WHEN** 用户从管理、目录或快捷入口添加工作空间
- **THEN** 同一抽屉支持选择目录、确认、后台准备和失败重试；快捷入口保留发起现场及未发送草稿

#### Scenario: 移除登记
- **WHEN** 用户请求移除
- **THEN** 先核对目标，确认时说明只取消登记、不删除文件，取消零写入，版本冲突不得覆盖
