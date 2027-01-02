# buildr-web-client Specification

## Purpose

Buildr Web React 客户端源码位置、构建产物、本机 session adapter 与公共 API client 边界，以及与现网路由等价的行为完整性约束。

## Requirements

### Requirement: Buildr Web 必须提供可扩展的 React Web 客户端并保持行为等价
Buildr Web 客户端 MUST 以 React 实现，源码 MUST 位于 `product/buildr-web` Service 的前端工程根，并 MUST 通过构建产物由本机 Buildr Web HTTP interface（归属 `product/buildr`）同源托管。用户可观察的**已挂载路由 path 与功能交互** MUST 保持等价，包括工作空间列表、开始/设置、任务列表与详情页签、Task-scoped Change、项目、服务、文章、Agent Action 抽屉、退出应用与 preview 身份条；视觉呈现、布局密度与动效 MAY 在经确认的 UI 重设计范围内变化，且 MUST NOT 被解释为对路由或功能交互等价的破坏。客户端 MUST NOT 直连 SQLite、manifest 或文件系统 path，MUST NOT create Task，也 MUST NOT 在页面内执行专业任务。新增内部对话 MUST 经受保护的本机应用接口（API）委托原生智能体（Agent）执行，并显示真实执行事件、请求用户回答或授权；前端 MUST NOT 自行实现推理或工具执行循环，也 MUST NOT 绕过现有应用（Application）直接写入任务（Task）或工作资产。

#### Scenario: 生产托管 React shell
- **WHEN** 用户通过 `buildr web`、已安装 npm CLI 启动的本机应用或官方/开发 launcher 打开 Buildr Web
- **THEN** HTTP interface MUST 返回来自构建产物的应用 shell
- **AND** 页面 MUST 成功读取注入的本机 session meta 并加载同源静态资源

#### Scenario: 路由行为等价
- **WHEN** 用户访问既有 Workspace 深链或全局路由
- **THEN** React 客户端 MUST 渲染对应功能视图
- **AND** MUST NOT 要求用户学习新的 URL 方案作为 UI 重设计条件

#### Scenario: 产品边界保持
- **WHEN** 用户在 React Buildr Web 中操作 Task、Project、Service 或 Agent Action
- **THEN** 既有页面动作 MUST 继续只维护允许的低风险 metadata 或生成 Agent prompt；新增内部对话 MUST 仅通过明确的发送、回答、授权或停止操作委托原生智能体（Agent）执行
- **AND** MUST NOT 创造第二套 Task writer 或绕过 Application

#### Scenario: 前端源码根位于 buildr-web
- **WHEN** 维护者检查 Buildr Web React 源码位置
- **THEN** 权威源码根 MUST 为 `projects/product/services/buildr-web`
- **AND** MUST NOT 将 `projects/product/services/buildr/web` 继续作为权威前端源

#### Scenario: 视觉重设计不改变功能交互契约
- **WHEN** Buildr Web 完成经确认范围的视觉/布局/动效重设计
- **THEN** 既有功能步骤（打开工作空间、浏览项目/服务/文章、查看任务与 Agent Action）MUST 仍可在相同路由 path 下完成
- **AND** MUST NOT 以外观或 class 名变化为由要求新的 API、session 或产品能力

#### Scenario: 内部对话委托原生执行
- **WHEN** 用户在内部对话明确发送指令或回应原生执行请求
- **THEN** 客户端 MUST 通过受保护的本机应用接口（API）提交准确对话及请求身份，并显示实际反馈
- **AND** 原生智能体（Agent）对任务（Task）或工作资产的专业操作 MUST 继续使用各自现有能力及授权边界，页面 MUST NOT 成为第二套任务写入者
- **AND** 既有提交说明生成、外部桌面会话与 Agent Action MUST 保持各自原有入口和行为

### Requirement: Buildr Web 客户端必须分离公共 API client 与本机 session adapter
Buildr Web 客户端 MUST 将 HTTP JSON 调用封装为不依赖 DOM 的公共 API client，并 MUST 通过本机 session adapter 为写请求提供 `x-buildr-session`（及其他本机写保护所需信息）。公共 API client MUST 可在不绑定本机 meta session 的情况下描述请求形状，以便未来云端 auth adapter 替换；本能力 MUST NOT 实现云端认证、跨 Origin 写 API 或远程托管部署。

#### Scenario: 本机写请求使用 session adapter
- **WHEN** React 客户端发起写请求
- **THEN** 请求 MUST 经本机 session adapter 附带有效 session，并保持与当前应用 Origin 同源
- **AND** 缺少有效 session 或 Origin 不匹配时 MUST 在 Application mutation 前失败

#### Scenario: 云端扩展点不在本能力交付
- **WHEN** 维护者审查本能力的客户端分层
- **THEN** 设计与实现 MUST 保留可替换的 auth/session adapter 边界
- **AND** MUST NOT 交付云端登录、分域 CORS 写路径或远程静态托管作为本 Change 的完成条件

### Requirement: Buildr Web 构建产物必须可在无开发前端工具链的环境中被服务
Buildr MUST 将 Buildr Web 的发布所需文件定义为 `buildr` 内构建产物目录中的静态资产（由 `buildr-web` 构建输出消费而来）。运行 `buildr web`、launcher 或已安装 npm package 时，主机 MUST NOT 要求存在 Vite 开发服务器、可写的 `buildr-web` 前端源工程，即可托管并打开 Buildr Web。

#### Scenario: 无 Vite 开发服务器仍可打开
- **WHEN** 环境仅有已构建的 web dist 与 Buildr CLI/runtime
- **THEN** Buildr Web MUST 仍可通过 loopback HTTP 打开并完成 shell 级导航
- **AND** MUST NOT 依赖 `buildr-web` 源码目录中的开发依赖在运行时可用

### Requirement: Buildr Web 必须只提交显式协调动作
Buildr Web MUST只通过Task Record Application提交用户明确触发的关系更新、普通任务完成或带完整验收与授权的父任务完成；不得自动创建、完成或abandon Child，不得自动改写Change，也不得维护Parent Plan reconciliation。

#### Scenario: 用户确认Parent reconciliation
- **WHEN** 用户基于current Task Record与父子快照提交完整验收和明确授权
- **THEN** UI MUST展示Application实际结果或冲突
- **AND** 后续Child专业动作与状态 MUST保持独立

### Requirement: Buildr Web UI 重设计必须遵守离线 CSP 与生产托管边界
Buildr Web UI 重设计 MUST 仅修改 `product/buildr-web` 内的视觉、布局与动效实现，MUST 继续由 `product/buildr` 消费构建产物目录 `web-dist` 做同源托管，并 MUST 遵守既有离线 CSP：不得引入 CDN、远程字体或远程脚本。若使用自定义字体，字体文件 MUST 作为同源静态资产随构建产物提供。正式完成证据 MUST 来自 `buildr web`（或测试夹具中的等价 Buildr Web HTTP server）托管的构建产物，MUST NOT 将 Vite 开发服务器或 HMR 会话当作交付完成条件。

#### Scenario: 无远程字体或脚本
- **WHEN** 维护者审查重设计后的前端构建产物与 HTML 入口
- **THEN** 产物 MUST NOT 引用 CDN、googleapis 或其他远程字体/脚本主机
- **AND** 自定义字体（若有）MUST 仅通过同源 URL 加载

#### Scenario: 生产托管验收
- **WHEN** Task 或 Candidate 宣称 UI 重设计完成
- **THEN** 验收 MUST 在生产托管的 `web-dist` 上执行适用的 浏览器端到端检查（E2E） 或 affected selector
- **AND** MUST NOT 仅以 Vite HMR 预览截图或开发服务器会话作为完成证据

### Requirement: Buildr Web 必须区分待办与正式执行 Task
Buildr Web Task 列表 MUST 默认使用 `open` 过滤，并 MUST 提供 `open`、`todo`、`active`、`completed`、`abandoned`、`all` 封闭选项及明确中文标签。页面 MUST 显示每条记录的真实 status，且 MUST NOT提供 todo 创建或激活入口。

#### Scenario: 默认进入 Task 列表
- **WHEN** 用户打开 Workspace Task 页面且未提供 status query
- **THEN** 页面 MUST 请求并显示 todo 与 active Task
- **AND** completed 与 abandoned MUST 仅在用户选择对应过滤时显示

#### Scenario: 查看 todo Task
- **WHEN** 用户打开 todo Task 详情
- **THEN** 页面 MUST 允许编辑顶层字段、无变更完成或放弃，并说明尚未进入正式执行
- **AND** Environment、Development 与 Finish 视图 MUST 不伪造任何占位事实

### Requirement: Buildr Web 必须在全局壳层展示 GA 与 RC 更新

Buildr Web React 客户端 MUST 在全局顶部消费 Release Awareness API并展示 GA/RC 更新提示；提示 MUST 在全局与 Workspace 路由保持一致，不得由各页面重复实现。客户端 MUST 在页面可见时按周期重新检查发布轨道，并 MUST 允许用户随时通过同一入口手动重新检查；有可安装更新时 MUST 在全局顶部入口给出可辨认提示，点击入口 MUST 展示当前版本与两轨道版本详情。

#### Scenario: RC 可更新

- **WHEN** candidate 轨道高于当前安装
- **THEN** 全局入口 MUST给出可辨认更新提示
- **AND** 详情 MUST显示当前版本与 RC 候选版本

#### Scenario: GA 已发布且当前为 RC

- **WHEN** stable 轨道存在高于当前 prerelease 的 GA 版本
- **THEN** 详情 MUST说明 GA 已发布并标记 `buildr update --track stable` 对应轨道

#### Scenario: 用户处理提示

- **WHEN** 用户选择复制命令、交给 Agent 或页面内更新
- **THEN** 复制命令与交给 Agent MUST只生成或复制明确轨道的命令/prompt
- **AND** 客户端 MUST NOT直接调用 npm 或创建 Workspace Task

#### Scenario: 无更新或查询失败

- **WHEN** 两个轨道都没有更高版本或 Release Awareness 暂不可用
- **THEN** 客户端 MUST不阻断主导航与页面内容

#### Scenario: 周期检查不打断使用

- **WHEN** 页面保持打开且处于可见状态
- **THEN** 客户端 MUST按周期在后台重新检查并在有可安装更新时更新入口提示
- **AND** 页面不可见时 MUST暂停周期检查

### Requirement: Buildr Web 壳层必须采用上下结构
Buildr Web 应用壳（App Shell）MUST 保留共同工作空间范围，工作台模式保留顶部品牌及工作空间和代码区域的「交给 Agent」操作。独立智能体模式的左栏顶部 MUST NOT 展示软件品牌或开发版标识。选定工作空间时工作台模式 MUST 保留查找工作与资料及其快捷键，智能体模式 MUST NOT 提供此搜索入口或接管其快捷键；桌面全局对话入口 MUST 收拢到对话侧边图标和面板控制，顶部 MUST NOT 重复呈现，窄屏 MUST 保留可达入口；“工作台”“工作空间”和“代码”三个一级区域 MUST 依次放在原工作区左侧始终可达的竖向图标列中。选定范围的三个区域 MUST 共享相同 workspaceId。三个区域 MUST 共享同一套中屏页面页签与右屏，一级区域入口切换 MUST NOT 清空或替换已打开页签。工作台 MUST 提供任务与概览入口并把任务放在首位；工作空间 MUST 使用对应二级导航承载总览、项目、服务、代码库、连接、技能和文章七个平级入口，导航标签 MUST 使用中文，七个入口 MUST 采用一致的行式呈现（图标 + 文案、相同行高），MUST NOT 在左侧导航内展开项目树或所属服务列表。项目详情与服务详情 MUST 保留右上角编辑入口；视觉 token、Ant Design 5 与离线 CSP 边界 MUST 保持既有约束。

三个区域的内容区 MUST 采用同一套双栏组页签模型，二级菜单 MUST 默认收起；收起时悬停一级图标 MUST 在图标列旁浮出对应二级导航，移入后可继续操作，移出后收回，并支持显式固定展开和收起。一级入口与二级导航 MUST 支持键盘及触屏使用，不依赖悬停才能到达。导航 MUST 独立于中间页面、右侧资料和对话的收起状态；代码区域的资源管理器 MUST 使用单独约 280px 的文件树窄栏及剩余宽度的文件阅读区，MUST 独立保存目录宽度，MUST NOT 继承普通列表或详情的默认均分比例。代码区域左侧 MUST 提供资源管理器和源代码管理两个菜单；源代码管理 MUST 展示真实全部登记实例的分层改动、本机提交历史与文件阅读，读取失败及未知状态明确可辨，不伪造改动或历史结果。

三个区域的双栏规则保持：
- 中屏 MUST 为已打开的目录、工作台概览与任务、工作空间总览、项目主页、适用知识页面及代码区域的资源管理器与源代码管理提供可复用的页面标签；从菜单或一级区域入口打开页面 MUST 新建或激活对应标签，激活已有标签 MUST 保留当前顺序；新普通标签 MUST 追加到普通区末尾，重新打开已固定标签 MUST 恢复其固定区位置。服务详情、代码库详情、技能详情、文章详情及服务知识 MUST 继续使用副屏，不新增详情主标签；页面标签支持关闭并保留同工作空间现场。关闭最后一个页面标签时 MUST 按当前所在一级区域入口补开默认标签：工作台补开任务，工作空间补开工作空间总览，代码补开源代码管理。
- 右组 MUST 跟随当前中屏页面标签并只展示该标签注册的对象级页签：在项目全景、服务全景或代码页内点开文档、变更等对象时，MUST 在右组以页签就地展开，MUST NOT 跳离当前领域页面；切换中屏标签 MUST 切换为该标签的右组内容，没有右组内容时右组 MUST 退场；页面标签关闭时 MUST 一并关闭该标签注册的右组对象页签，右组页签全部关闭时右组 MUST 退场，中屏恢复独占。
- 两组在并排完整展开时 MUST 以贯连的分隔线连接，MUST 支持拖拽调整右组宽度；两组的页签条在分隔线处 MUST 视觉连通；两组内容区 MUST 各自独立滚动。区域收起与暂看 MUST 使用共享内容区的竖向标签和浮窗规则，不关闭已有对象。
- 左组的项目、服务、代码库、技能、文章与任务目录以及工作空间总览、项目主页及组成、知识页面 MUST 铺满可用主区域并保留两侧留白；标题、搜索和表格 MUST 共享对齐边界，打开右组后目录 MUST 填满剩余左组空间，关闭右组或折叠侧栏后 MUST 自动利用新增空间；工作台概览外框 MUST 同样利用可用主区域；长篇正文及表单内容 MUST 独立保持适合阅读的宽度上限，技术图、代码地图和宽表格 MUST 利用内容区可用空间；右组打开且两组完整并排、没有已保存手动比例时，左右两组 MUST 均分信息区可用宽度（不含左侧导航及中间分隔线）；已保存手动比例时 MUST 优先恢复该比例。
- 既有修改项目、修改服务与交给 Agent 等动作 MUST 统一在抽屉层完成，抽屉 MUST 采用一致的壳结构（标识行、标题、副标题、关闭与底部状态区）。
- 壳层与内容区 MUST 使用统一的白底，不得以不同区域底色分割主要分区。

一级图标 MUST NOT 因当前浏览路由显示深色选中背景；悬停预览和固定二级导航时 MUST 使用原选中底色联动对应一级组，不使用小点或线标；收起时鼠标点击一级图标 MUST NOT 跳页或固定；固定展开时 MUST 停止悬停预览，点击其他一级图标 MUST 直接切换固定组，重复点击当前组 MUST 保持展开，固定状态仍由原收起按钮关闭。二级导航浮窗或固定面板 MUST 明确其区域名称，已有内部语义分组及菜单项的当前选择 MUST 保持。对话是原工作内容区之外的独立面板，MUST NOT 改写原中屏及右屏的页签、对象归属和折叠规则。

#### Scenario: 顶栏承载主导航
- **WHEN** 用户在选定 Workspace 中切换工作台、工作空间和代码
- **THEN** 原工作区左侧图标列 MUST 依次呈现“工作台”“工作空间”“代码”，保持同一工作空间范围
- **AND** 工作台 MUST 默认展示任务列表并把任务入口排在概览之前，同时保留概览入口；工作空间 MUST 展示工作空间内容
- **AND** 工作台与工作空间业务菜单 MUST NOT 混入环境维护分组；智能体（Agent）账号配置 MUST 通过独立入口打开，不替代任何业务菜单

#### Scenario: 收起时一级图标预览对应二级导航
- **WHEN** 二级导航收起，鼠标悬停工作台、工作空间或代码图标
- **THEN** MUST 显示其真实二级导航，移开后收回；鼠标点击一级图标 MUST NOT 跳转或固定页面

#### Scenario: 固定导航通过一级图标直接切组
- **WHEN** 二级导航已固定展开，用户悬停或点击其他一级图标
- **THEN** 悬停 MUST NOT 打开临时浮层或替换固定组；点击 MUST 一次切换对应固定二级菜单，并联动一级选中底色及保存所选组
- **AND** 重复点击当前组 MUST 保持展开；键盘及触屏 MUST 可切组；原工作页签、当前网址及菜单宽度 MUST 保留
- **AND** 使用原按钮收起后 MUST 恢复悬停预览
- **AND** 用户点击浮层的展开按钮时 MUST 固定该组并联动一级组标记，已有页面页签及中右工作屏 MUST 保持
- **AND** 键盘和触屏 MUST 有明确的等价展开入口

#### Scenario: 顶部入口打开或聚焦默认页签
- **WHEN** 用户从对应二级导航选择任务、概览、工作空间总览或代码页面
- **THEN** 系统 MUST 激活已打开的目标页签，没有时打开对应目标，代码页保持上次有效入口或源代码管理
- **AND** 已打开的其他页面页签 MUST 保持；一级入口已移至竖向图标列，其鼠标点击 MUST NOT 触发该页面切换

#### Scenario: 进入 Workspace 直接打开任务列表
- **WHEN** 用户进入可用 Workspace、点击品牌或切换工作空间
- **THEN** MUST 打开该 Workspace 的任务列表，不因此固定导航或改变一级图标背景
- **AND** `/workspaces/:workspaceId/` MUST 重定向到 `/workspaces/:workspaceId/tasks` 展示任务列表，`/workspaces/:workspaceId/overview` MUST 继续保留并直接展示工作概览；既有 `/tasks` 与 `/overview` 深链保持

#### Scenario: 平级领域导航
- **WHEN** 用户查看工作空间左侧导航
- **THEN** MUST 呈现总览、项目、服务、代码库、连接、技能、文章七个平级入口，行式一致
- **AND** MUST NOT 在导航内展开项目树或项目所属服务列表
- **AND** 当前领域入口 MUST 有可辨认的选中态

#### Scenario: 收起后的对话可临时操作
- **WHEN** 用户悬停已收起的对话图标
- **THEN** MUST 临时显示同一对话并支持输入、历史、选择执行者、发送及回答授权，自己的下拉浮层 MUST 保持可用
- **AND** 点击对话图标或固定展开按钮 MUST 固定展开，收起按钮 MUST 位于标题栏右侧
- **AND** 临时与固定展示间切换 MUST 保留草稿、当前对话及实际执行；创建的迟到回执 MUST NOT 覆盖较新的收起意图

#### Scenario: 选项与停靠宽度一致
- **WHEN** 用户调整停靠对话宽度或选择执行者、模型和思考档位
- **THEN** 停靠宽度 MUST 限制在320–800px，正文与输入栏 MUST 使用该宽度，不附加产生空白的较小居中容器
- **AND** 智能体（Agent）与模型 MUST 使用两个独立选择器，先选择执行方再选择该执行方的模型；更换执行方 MUST 使用其默认模型并清除原模型及档位，更换模型 MUST 清除不适用档位，选择本身 MUST NOT 创建或发送执行；权限与附件 MUST 位于输入栏左侧，智能体（Agent）、模型、实际支持的思考档位和发送 MUST 位于右侧；选择器 MUST 使用一致的行高、清晰文字、背景和交互状态，菜单开合 MUST NOT 改变输入栏高度，窄屏按完整控件自然换行，不截断正常名称或添加重复说明前缀；账号配置 MUST 从对话内部打开

#### Scenario: 页面级页签生命周期
- **WHEN** 用户从菜单或一级区域入口打开工作台概览、任务、目录、工作空间总览、项目主页、适用知识页面、资源管理器或源代码管理
- **THEN** 中屏 MUST 新建或激活对应可复用页面标签，已打开的页面 MUST 能通过标签恢复且保留当前排序；新普通标签 MUST 追加到普通区末尾，重新打开已固定标签 MUST 恢复其固定区位置
- **AND** 点击既有标签 MUST 恢复对应页面现场，关闭最后一个页面标签 MUST 按当前所在入口补开默认标签
- **AND** 页面级标签集合 MUST 在同一工作空间内跨页面和三个一级区域入口之间保持

#### Scenario: 项目与服务上下文导航
- **WHEN** 用户从项目目录或服务目录选择项目或服务
- **THEN** 项目 MUST 打开可复用主标签，服务 MUST 使用同类复用副屏并保留目录
- **AND** 左侧导航 MUST 保持平级入口且正确标记当前领域，不展开项目树或所属服务列表

#### Scenario: 独立展开与折叠
- **WHEN** 用户在全景内点开或关闭某个文档、变更对象
- **THEN** MUST 只在右组打开或关闭对应对象页签，不跳转当前页面
- **AND** 关闭对象页签 MUST NOT 影响中屏全景的选中与滚动状态；仅收起区域 MUST 保留对象页签、内容及未保存输入
- **AND** 页签与关闭控件 MUST 支持键盘操作并提供可访问名称

#### Scenario: 领域内对象在右组就地展开
- **WHEN** 用户在项目主页打开文档或服务，或在服务副屏打开文档与变更
- **THEN** 主屏项目或目录 MUST 保持；项目文档在右组标签展示，服务下级资料在原副屏位置阅读且可返回
- **AND** 关闭全部右组标签 MUST 恢复原工作内容主区域，不在该工作内容区新增第三分屏；独立对话面板的开关 MUST 保持

#### Scenario: 右屏跟随当前中屏页签
- **WHEN** 用户切换中屏页面标签或关闭一个页面标签
- **THEN** 右组 MUST 切换为当前页面标签注册的对象页签；当前页面标签没有右组内容时右组 MUST 退场
- **AND** 关闭页面标签 MUST 一并关闭该标签注册的右组对象页签，其他页面标签的右组页签 MUST 保留

#### Scenario: 贯连分隔线可调宽
- **WHEN** 右组存在、两组完整并排且用户拖拽两组之间的分隔线
- **THEN** 右组宽度 MUST 随拖拽在允许区间内调整
- **AND** 分隔线 MUST 贯通内容区高度，并在页签条高度处与两条页签条视觉连通
- **AND** 悬停与拖拽时分隔线 MUST 有可辨认的强调态

#### Scenario: 详情保持通栏
- **WHEN** 用户从服务或文章目录进入详情
- **THEN** 详情 MUST 在副屏展示并保留来源目录；为详情增加可用宽度时 MUST 可收起中间页面并复用同一详情内容
- **AND** 当前区域的左侧导航 MUST 保持可达

#### Scenario: 项目与服务路由保持
- **WHEN** 用户通过 URL 直接访问项目或服务的详情及编辑地址
- **THEN** MUST 保留既有 `/projects`、`/projects/:projectCode`、`/services`、服务详情及编辑路由
- **AND** MUST NOT 改变项目和服务的身份、归属或关联语义

#### Scenario: 项目新增入口
- **WHEN** 用户点击项目目录的创建入口
- **THEN** MUST 打开既有项目创建指令交互（抽屉），不直接创建源资产

#### Scenario: 任务页宽屏并排列表与详情
- **WHEN** 用户在宽屏打开任务列表或详情
- **THEN** 工作台内容区 MUST 分别提供完整列表与独立详情，打开详情不得自动选择其他记录；返回 MUST 保留查询范围、分组与已浏览位置
- **AND** `/tasks` 与 `/tasks/:taskId` 路由 MUST 保持不变

#### Scenario: 任务页窄屏避免横向溢出
- **WHEN** viewport 宽度为 390px 且用户打开任务详情
- **THEN** 详情 MUST 可见并可操作
- **AND** 页面主容器 MUST NOT 横向溢出
- **AND** 任务列表与详情 MUST 各自可独立浏览；关联资料在宽屏并排阅读、空间不足时使用可关闭阅读层

#### Scenario: 项目页宽屏并排列表与详情
- **WHEN** 用户在宽屏打开项目目录或项目主页
- **THEN** 项目主页 MUST 使用可复用主标签，展示项目简介、工作入口、文章与知识、关联服务和项目资料
- **AND** 文档与服务 MUST 在副屏打开并保留主页
- **AND** `/projects` 与 `/projects/:projectCode` 路由 MUST 保持不变

#### Scenario: 项目页窄屏避免横向溢出
- **WHEN** viewport 宽度为 390px 且用户打开项目主页
- **THEN** 详情 MUST 可见可操作且主容器无横向溢出
- **AND** 副屏在并排空间不足时 MUST 使用可关闭阅读层，关闭恢复主内容

#### Scenario: 列表筛选保持一行
- **WHEN** 用户打开任务列表或项目、服务目录
- **THEN** 搜索与筛选控件 MUST 出现在标题下方的同一工具行
- **AND** MUST NOT 使用独立竖排筛选表单卡作为默认布局

#### Scenario: 服务菜单名称
- **WHEN** 用户查看工作空间导航
- **THEN** 服务集合入口 MUST 显示“服务”，继续使用原有 `/services` 路由
- **AND** 本次 MUST NOT 改变项目和服务的身份、归属或关联语义

#### Scenario: 窄屏降级
- **WHEN** 可用容器宽度不足以并排阅读且打开右组
- **THEN** 副屏 MUST 使用可关闭、可键盘返回的覆盖式阅读层，关闭后恢复原主屏
- **AND** viewport 宽度为 390px 时主要操作 MUST 可见，页面不得横向溢出

#### Scenario: 克制的视觉反馈
- **WHEN** 用户悬停、聚焦或操作导航、页签与分隔线
- **THEN** MUST 能辨认可操作目标与当前选择，正文阅读区域 MUST 保持清晰层级
- **AND** 减少动态效果偏好 MUST 被尊重，装饰动效 MUST NOT 延迟内容或阻止操作

#### Scenario: 工作空间浏览状态持续
- **WHEN** 用户拖动页面标签或分隔线后重新进入同一工作空间
- **THEN** 浏览器存储可用时 MUST 恢复该工作空间的标签顺序和手动分屏比例
- **AND** 其他工作空间 MUST 使用各自偏好，窗口缩放导致的临时尺寸修正 MUST NOT 覆盖保存的比例
- **AND** 存储不可用或内容损坏 MUST NOT 阻止浏览

#### Scenario: 保持已打开页面
- **WHEN** 用户切换已访问标签或暂时进入工作台再返回
- **THEN** 已打开页面 MUST 保留滚动、筛选、草稿和页面内容，不因切换、收起或暂看清空页签栏或重复整页加载
- **AND** MUST NOT 按隐藏时长自动释放页面；显式关闭或切换工作空间 MAY 释放

#### Scenario: 标签拖动反馈
- **WHEN** 用户拖动页面标签调整顺序
- **THEN** 标签 MUST 跟随指针，相邻标签 MUST 平滑让位并在松手后落位，拖动 MUST NOT 触发页面切换
- **AND** MUST 支持键盘排序和关闭，减少动态效果偏好下 MUST 取消非必要动画

#### Scenario: 项目内服务直接打开主屏主页
- **WHEN** 用户在项目主页点击服务卡片或访问旧服务详情地址
- **THEN** MUST 按登记身份在副屏打开或复用服务详情，MUST NOT 新增服务主标签
- **AND** 项目主页及已有文档现场 MUST 保留；旧地址无法解析时 MUST 显示局部错误而不猜测身份

#### Scenario: 副分屏默认左右均分
- **WHEN** 用户没有保存手动比例并打开副分屏
- **THEN** 左右并排时两组 MUST 等宽，缩放窗口后仍 MUST 等宽
- **AND** 用户 MUST 可以拖动调整并保存工作空间（Workspace）比例；关闭全部副分屏标签后主屏 MUST 恢复全部信息区宽度

#### Scenario: 宽屏资源目录铺满主区域
- **WHEN** 用户在宽屏浏览项目、服务、代码库或技能目录
- **THEN** 标题、搜索与表格 MUST 填满侧栏右侧的可用内容区域并保持两侧留白，不受固定内容上限阻止继续展开
- **AND** 窗口缩窄时 MUST 减少留白并保持搜索与操作可访问，不扩大页面级横向溢出

#### Scenario: 目录与详情并排
- **WHEN** 用户从目录打开详情、拖动分隔线或关闭详情
- **THEN** 目录 MUST 填满当前可用左组区域，搜索和已观察内容 MUST 保持
- **AND** 详情与表单 MUST 保持既有操作行为，长文 MUST 保持适合阅读的宽度约束

#### Scenario: 图表与正文采用不同阅读宽度
- **WHEN** 用户切换知识说明、技术图、代码地图，或展开任务详情
- **THEN** 长文 MUST 保持受限行宽，技术图和宽表格 MUST 能利用可用内容宽度
- **AND** 页面标题和主要操作 MUST 保持对齐，目录及正文 MUST 不叠加重复外层留白

#### Scenario: 窄屏文章目录
- **WHEN** 文章列表所在容器变窄
- **THEN** 项目、稿件状态及更新时间 MUST 在摘要中保持可读，文章及操作 MUST 不依赖横向滚动
- **AND** 原有搜索、筛选、收藏、编辑、查看原文和删除入口 MUST 保持

#### Scenario: 从任意页面进入代码区域
- **WHEN** 用户在任务、项目、文章或其他当前工作空间页面通过“代码”的悬停二级导航选择代码入口
- **THEN** 系统 MUST 激活上次有效的代码页签；没有有效代码页签时 MUST 进入同一工作空间的源代码管理；直接访问 `/code` MUST 使用相同兜底目标，资源管理器 MUST 可由代码区域菜单显式进入，并恢复仍有效的代码库与文件查看状态
- **AND** 左侧 MUST 仅标记当前代码区域菜单，不同时高亮工作空间代码库入口

#### Scenario: 文件树与普通页面宽度独立
- **WHEN** 用户从已调宽的项目详情进入资源管理器
- **THEN** 文件树 MUST 使用自己的保存宽度或约 280px 默认宽度，文件阅读区使用剩余空间
- **AND** 资源管理器中的宽度调整 MUST NOT 改变项目、任务或普通目录的分屏偏好

#### Scenario: 源代码管理分屏
- **WHEN** 用户进入源代码管理并拖动中屏上下或中右边界
- **THEN** 页面 MUST 使用共用分隔组件调整对应尺寸，恢复阅读后保留尺寸与所选文件
- **AND** 提交（Commit）列表 MUST 使用简洁标题及引用、任务（Task）和展开操作，不常驻短提交标识或时间列；完整标识和时间 MUST 通过可选择复制的悬停信息表达，点击记录 MUST 在右屏正式详情展示完整字段、引用、准确任务（Task）入口及不重复标题的正文，详情顶部 MUST 对齐且不留空白占位

#### Scenario: 源代码管理工作树与过滤
- **WHEN** 登记代码库（Repository）具有主目录及多个Git工作树（Worktree），或多个来源显示相同名称
- **THEN** 源代码管理 MUST 在代码库（Repository）内显示全部真实来源名称和状态，各自真实分支（Branch）或完整提交（Commit）标识 MUST 能通过按需信息层及阅读标题核对，代码库（Repository）行即主工作树（Main Worktree）；选择具体来源 MUST 同时控制未提交变更（Uncommitted Changes）和提交历史（Commit History），MUST NOT 按名称聚合或提供独立历史来源过滤
- **AND** 代码库（Repository）目录区域、各来源及比较层 MUST 可折叠，保留有效阅读现场；“未提交变更”和“提交历史” MUST 有清楚选中状态
- **AND** 来源列表 MUST NOT 常驻分支（Branch）摘要列，实际分支（Branch）或完整提交（Commit）标识 MUST 在可选择复制的按需信息层保留，右侧远程、文件及任务（Task）列 MUST 对齐且远程与任务（Task）图标明显区分；完整路径 MUST 按需悬停选择与复制，下方两种模式 MUST 不重复来源栏
- **AND** 主来源及子来源 MUST 使用相同列边界，名称 MUST 利用原分支（Branch）列释放的宽度，数字与无差异标识 MUST 紧凑对齐；右侧阅读标题的完整来源 MUST 仅在点击后于标题下方展开，保留实际路径及分支（Branch）或固定提交（Commit）复制，常规悬停 MUST 不自动显示来源浮窗

#### Scenario: 源代码管理和任务双向关联
- **WHEN** 用户由任务查看全局源码或由明确关联提交查看任务
- **THEN** 两个区域 MUST 仅通过准确来源和返回入口双向关联，原任务“改动与提交”继续在任务内部查看
- **AND** 从任务进入源码 MUST 预选已确认的来源范围，返回 MUST 保留任务标签和文件选择

#### Scenario: 左侧菜单不重复顶部区域名称
- **WHEN** 二级导航收起，用户悬停一级图标或通过键盘、触屏打开该区域导航
- **THEN** 对应二级菜单 MUST 按浮窗展示其真实原有入口与区域名称，临时查看 MUST NOT 改变当前工作页或对话
- **AND** 用户移入浮窗 MUST 能继续操作，移出 MUST 收回；用户 MUST 能固定展开或再次收起导航，一级图标列始终保留
- **AND** 有意义的内部菜单分组、当前菜单项选中状态与窄屏菜单访问 MUST 保持

#### Scenario: 源代码管理图片阅读
- **WHEN** 用户选择所选工作树（Worktree）的可读取图片或固定提交（Commit）中的图片变化
- **THEN** 源代码管理 MUST 在共享阅读壳中按真实比较层显示图像，单侧全宽且不保留不存在版本的占位，双侧宽栏并排、窄栏上下；超限及不支持对象 MUST 保留所在侧和消息，每侧8MiB读取限制明确表达，MUST NOT 用空文字差异（Diff）代替图片
- **AND** 来源、固定完整提交（Commit）及原读取保护 MUST 保持；默认文字、其他二进制、既有完整图片与返回行为 MUST 不变

#### Scenario: 中屏页面激活保留个人排序
- **WHEN** 用户点击、键盘确认、通过导航或程序激活已有中屏页面标签，重复激活当前页面，或关闭当前页面后选择后继
- **THEN** 系统 MUST 保留固定区及普通区的既有顺序，MUST NOT 因激活把页面自动移到首位
- **AND** 新普通页面 MUST 追加到普通区末尾，重新打开已固定页面 MUST 恢复其固定区位置；恢复保存列表 MUST 保留用户排序
- **AND** 当前页面标签 MUST 滚动到可见范围，MUST NOT 为此强制页签条滚回最左；箭头键仅移动焦点时 MUST NOT 改变激活和排序
- **AND** 内容身份、草稿、筛选及正文滚动 MUST 保留

#### Scenario: 激活页签置首并滚回最左
- **WHEN** 用户在右屏对象组新开、点击、键盘确认、通过程序激活对象页签，或关闭当前对象后选择后继
- **THEN** 系统 MUST 将该对象页签移至所属组首位，其余对象保持相对顺序，并只将所属页签条滚回最左；重复点击当前对象 MUST 使用相同行为
- **AND** 各来源页面的对象顺序 MUST 独立保留，手动排序 MUST 继续可用，下一次激活对象时 MUST 再次置首；页内固定视图页签 MUST NOT 因此重排
- **AND** 箭头键仅移动焦点时 MUST NOT 改变激活和排序，内容身份、草稿、筛选及正文滚动 MUST 保留

### Requirement: Task Intent 必须支持可点击的 Project 文档引用
Buildr Web MUST 以受限 Markdown 展示 Task Intent，并 MUST 允许用户点击指向当前 Task scope 内已登记 Project 的 Workspace 相对 `.md` 路径，在 Task 上下文中打开只读文档预览。客户端 MUST 根据 Project registry 的真实 source path 解析引用并复用任务范围文档接口选择当前工作树或保留项目根；MUST NOT 从目录命名猜测 Project、读取绝对路径或获得任意 Workspace 文件访问能力。

#### Scenario: 查看任务引用的架构文档
- **WHEN** Task Intent 包含一个带用户可读名称、且路径位于 Task scope 内已登记 Project 的 Markdown 链接
- **THEN** 页面 MUST 将名称显示为可点击链接
- **AND** 点击后 MUST 展示文档正文、文档名称和 Project 相对路径

#### Scenario: 文档引用不可用
- **WHEN** Intent 链接不是 `.md`、不属于 Task scope 内已登记 Project、文件缺失或路径越界
- **THEN** 页面 MUST 显示明确的不可用提示
- **AND** MUST NOT 扫描 Workspace、改写 Intent 或尝试读取其他路径

#### Scenario: 继续浏览同一 Project 内的 Markdown 文档
- **WHEN** 用户在 Task 文档预览中点击当前文档的相对 `.md` 链接
- **THEN** 页面 MUST 使用同一任务范围文档接口 打开解析后的 Project 内文档
- **AND** 越出 Project 或非 Markdown 的链接 MUST 被拒绝

#### Scenario: Intent 仍由 Task Record 管理
- **WHEN** 用户编辑或读取含 Markdown 文档引用的 Intent
- **THEN** Task Record MUST 继续只保存原有 intent 字符串并保持既有 optimistic concurrency 与搜索语义
- **AND** 系统 MUST NOT 新增附件状态、Planning gate 或第二 Task writer

### Requirement: Buildr Web Task 详情必须提供 UI Prototype 视图
Buildr Web MUST 在任务（Task）方案设计的现有左侧菜单直接列出可发现的关键原型页面，按需读取同一任务关联变更（OpenSpec Change）和任务限定本机目录的成果；MUST NOT 因任务没有关联变更而跳过读取，MUST 不在主阅读区再重复放置页面列表。原型画面 MUST 可操作并自动适应可用宽度；标题、关键状态选择、刷新与功能说明入口 MUST 在桌面首行共同呈现，窄屏 MUST 允许自然换行并保持操作可达。“功能说明” MUST 使用与实施清单一致的临时查看、关闭、键盘退出和空间充足时手动固定并排机制；任务内及“单独查看”均 MUST 默认收回且不固定，用户悬停或点击入口时 MUST 以浮窗（Popover）临时打开。系统 MUST 提供“单独查看”并在新的浏览器页签中展示同一任务限定的页面列表、原型画面和说明；MUST 不提供重复的扩大阅读和手动缩放控件。

#### Scenario: Task 存在多个原型页面
- **WHEN** 任务包含多个关键原型页面
- **THEN** 左侧菜单 MUST 直接允许选择，当前画面与说明 MUST 一致，来源及相对路径 MUST 可查看
- **AND** 页面切换 MUST 保留说明的固定选择，刷新后已选页面消失 MUST 给出提示并选择仍可用内容

#### Scenario: Task 没有可发现原型
- **WHEN** 任务关联变更及任务限定本机目录均没有带标记的可读 HTML，或部分内容不可读取
- **THEN** 系统 MUST 表达必要空态或局部诊断，MUST NOT 改变任务状态或隐藏其他任务材料

#### Scenario: 用新窗口打开当前原型页面
- **WHEN** 用户激活“单独查看”
- **THEN** 系统 MUST 打开受信任的独立阅读页，保留当前任务限定与有效页面及状态选择，MUST 展示页面列表、画面和说明并支持切换
- **AND** 功能说明 MUST 默认收回且不固定，保留按需浮窗（Popover）入口和空间充足时的手动固定能力
- **AND** 页面内模拟更改 MUST 不被当成跨页签共享事实

#### Scenario: 临时查看和固定说明
- **WHEN** 用户悬停或点击说明入口，或固定、关闭说明
- **THEN** 系统 MUST 沿用实施清单的阅读行为，固定说明 MUST 在页面切换时保持；窄空间 MUST 使用可关闭的浮层
- **AND** 同一阅读区域 MUST 不叠加实施清单与功能说明面板
- **AND** 说明开关、固定及高亮 MUST 不重置正在体验的原型内容

#### Scenario: 原型操作位于首行
- **WHEN** 用户在桌面打开带必要状态的任务内原型或单独查看页面
- **THEN** 标题、关键状态选择、刷新及功能说明入口 MUST 处于同一顶部操作行；任务内的单独查看入口 MUST 继续可达
- **AND** 窄屏 MUST 允许自然换行且没有页面级横向溢出

#### Scenario: 无变更任务查看本机原型
- **WHEN** 正式任务没有关联变更但主工作空间（Canonical Workspace）的任务限定目录有可读原型
- **THEN** 方案设计与单独查看 MUST 展示该原型，并将来源标识为任务原型，不伪造变更信息

### Requirement: UI Prototype API 必须保持 Task-scoped 只读边界
本机超文本传输协议（HTTP）入口 MUST 提供只读任务限定原型接口（Task-scoped UI Prototype API），先验证任务存在，再从任务记录（Task Record）的变更引用和受管工作树（Worktree）证据解析实际工作副本，并独立读取主工作空间（Canonical Workspace）的 `.buildr/local/task-prototypes/<task-id>/`。`/ui-prototypes` 列表响应 MUST 返回全部符合安全限制且带 `buildr:ui-prototype` 标记页面的不透明标识、标题、来源与相对路径；变更来源 MUST 保持原标识并提供项目、变更及生命周期（Lifecycle），任务本机来源 MUST 明确 `source: task` 且对应项目、变更及生命周期值为 `null`。具体 HTML MUST 只通过同一任务与已发现页面标识的专用响应读取。接口（API）MUST 忽略旧 `buildr:ui-preview` 标记、符号链接（Symbolic Link）、未标记或超出安全读取边界的文件，MUST NOT 接受文件系统路径、写入任务或变更，或提供任意文件 HTML 路由。一个来源不可读 MUST 仅形成局部诊断，保留其他安全来源。

#### Scenario: 读取候选工作副本的多个页面
- **WHEN** 任务的受管工作树（Worktree）证据指向含多个原型页面的可用候选变更
- **THEN** 接口（API）MUST 优先返回候选工作副本中的全部符合安全限制且带新标记页面
- **AND** MUST NOT 用保留副本覆盖候选内容

#### Scenario: Change 含有旧标记或其他 HTML
- **WHEN** 任务关联变更同时含有旧标记、未标记 HTML、符号链接（Symbolic Link）或超限文件
- **THEN** 接口（API）MUST 不返回这些文件内容
- **AND** 适用的跳过原因 MUST 以不泄露绝对路径的诊断表达

#### Scenario: 调用旧 Preview API
- **WHEN** 客户端请求旧 `/ui-previews` 列表或内容路由
- **THEN** 本机超文本传输协议（HTTP）入口 MUST NOT 将其作为原型接口（UI Prototype API）处理
- **AND** MUST NOT 提供兼容重定向或别名

#### Scenario: 本机原型与失效变更并存
- **WHEN** 当前任务的本机原型可读，但某条关联变更的项目已失效或来源不可读
- **THEN** 列表与单页接口（API）MUST 仍能读取本机原型，并返回该变更的局部诊断

#### Scenario: 请求其他任务或伪造页面标识
- **WHEN** 任务不存在，或页面标识不在该任务当前可发现范围内
- **THEN** 接口（API）MUST 拒绝读取，不因其他任务拥有相同文件名而放行

### Requirement: Buildr Web 必须隔离 UI Prototype 可执行内容
Buildr Web MUST 在不含 `allow-same-origin` 的 sandbox iframe 中运行每个 UI Prototype，仅允许页面自身 JavaScript 交互。页面内容响应 MUST 以 HTTP CSP 同时施加 `sandbox allow-scripts` 与离线资源策略，禁止网络连接、外部脚本/样式/字体、父页面访问与 Buildr session/API 权限；直接打开内容响应时 MUST 继续处于 opaque origin。客户端 MUST NOT 使用 `dangerouslySetInnerHTML` 或继承主页面脚本限制的 `srcdoc` 把原型内容注入 Buildr Web DOM。

#### Scenario: 原型包含交互脚本
- **WHEN** 任一 UI Prototype HTML 使用内联 JavaScript 切换关键状态
- **THEN** iframe MUST 允许该页面内部交互正常运行
- **AND** 脚本 MUST 处于 opaque origin，不能读取父页面 DOM 或 Buildr session

#### Scenario: 原型引用远程资源
- **WHEN** HTML 尝试加载远程脚本、样式、字体、图像或发起网络请求
- **THEN** prototype document CSP MUST 阻止该请求
- **AND** Buildr Web 主页面与其他原型页面 MUST 保持可用

#### Scenario: 新窗口直接打开当前原型页面
- **WHEN** 用户从原型舞台打开独立阅读页或直接访问裸内容 URL
- **THEN** 独立阅读页 MUST 在隔离框架中加载同一 Task-scoped 内容响应；直接访问裸内容 MUST 继续施加内容响应隔离
- **AND** 原型内容文档 MUST 继续处于 opaque origin，不能读取 Buildr session 或父页面 DOM

### Requirement: Buildr Web 必须统一具名 Workspace 相对 Markdown 引用
Task、Project与Service页面 MUST使用共享解析规则处理带用户可读名称的Workspace相对`.md`引用，根据已登记Project `source.path`与页面scope解析到具名项目；Task使用任务范围文档接口，Project和Service使用各自文档接口，并分别表达“引用可解析”与“正文当前可读取”。页面 MUST NOT按目录约定猜测Project、读取绝对路径、扫描Workspace或因正文当前不可读而改写引用。

#### Scenario: 在Task中打开具名文档引用
- **WHEN** Task Intent包含位于Task scope已登记Project内的具名Workspace相对Markdown链接
- **THEN** 页面 MUST显示链接名称并在解析成功后标记引用scope
- **AND** 只有对应文档接口成功返回后才 MUST显示正文当前可读取

#### Scenario: Project或Service文档继续相对导航
- **WHEN** 用户在Project或Service文档正文中点击同一Project内的相对Markdown链接
- **THEN** 共享解析规则 MUST解析为规范化Workspace引用并继续通过同一Project Document API打开
- **AND** 越界、非Markdown或其他Project引用 MUST被拒绝

#### Scenario: 引用可解析但正文不可读取
- **WHEN** 引用语法与scope合法但文档缺失、不可读或API返回失败
- **THEN** 页面 MUST保留“引用已解析”事实并显示“正文当前不可读取”的局部提示
- **AND** MUST NOT将其升级为Task lifecycle失败、自动修复或任意文件读取

### Requirement: Buildr Web 前端源资产必须使用统一公开术语
当前 Buildr Web 前端的页面标题、测试标题、组件说明和服务引用 MUST 使用 Buildr Web 及其分层术语；兼容协议标识 MUST 仅作为内部 identity 出现。

#### Scenario: 前端源资产扫描
- **WHEN** 维护者扫描当前 `buildr-web` 源码、测试和构建配置
- **THEN** 用户可见旧称 MUST 不再作为 canonical 命名出现
- **AND** `local-app-*` 仅能出现在明确标注的兼容 identity 或测试 fixture 中

### Requirement: Buildr Web必须在概览按需查看本机复盘文档
Buildr Web MUST在Task概览显示复盘文档固定本机路径与`无复盘文档|等待你的决定|已经决定`状态。只有Task Record已经登记文档时才提供查看入口；打开正文 MUST调用Task Record只读接口并 MUST不产生写入。

#### Scenario: 只读查看当前复盘
- **WHEN** 用户打开已登记复盘文档
- **THEN** 页面 MUST展示Markdown、实际摘要状态和局部漂移提示
- **AND** Task Record digest MUST保持不变

#### Scenario: 用户明确完成决定
- **WHEN** 用户查看匹配当前登记摘要的文档并点击“我已完成决定”
- **THEN** 页面 MUST通过Task Record update提交当前record digest、文档摘要和`decided`
- **AND** MUST不创建后续Task或处置说明

### Requirement: Task详情必须直接展示Task Record与独立专业事实
Buildr Web MUST 在任务详情直接展示任务记录（Task Record）的短目标、状态及独立任务说明（Task Brief）正文；正文 MUST 来自 Task Record.brief，MUST NOT 由 intent、聊天或关联变更说明替代。结果在收尾节点展示，Change、父子关系和复盘在对应阅读入口展示。审查（Review）与验证（Verification）MUST 独立读取并在所选节点直接呈现完整结果，父任务协调只在适用 Task 显示。页面 MUST 不请求 Task Overview、组合统一推进状态或根据材料及专业结果推断 Task 能否完成。

#### Scenario: 普通Task没有专业结果
- **WHEN** Task 只有 Task Record 和具有真实 brief 正文，而没有 Review 或 Verification
- **THEN** 任务详情 MUST 正常显示短目标与任务说明正文，已有结果仍可在收尾节点读取
- **AND** 专业结果缺失 MUST 不形成 Task 错误或全局阻塞，也不得被解释为通过或不适用

#### Scenario: 专业读取失败
- **WHEN** Review、Verification或父任务协调中的一个读取失败
- **THEN** 页面 MUST只在对应区域显示局部错误
- **AND** Task Record及其他已读取事实 MUST继续可见

#### Scenario: 有短目标但没有正式说明引用
- **WHEN** Task 具有 intent，但brief 为空或记录详情读取失败
- **THEN** 页面 MUST 保留短目标并如实显示说明缺失或局部诊断
- **AND** MUST NOT 把顶部普通链接可打开、intent 或变更说明当作独立说明已齐备

### Requirement: Buildr Web必须直接消费Parent Coordination v4
Buildr Web MUST通过生成DTO消费Parent Coordination v4，只展示所属父任务、直接Children、各自状态与结果、旧计划历史、完成观察和已保存授权依据。页面 MUST不重建Contribution、Handoff、依赖、完成比例或推荐下一步。

#### Scenario: Parent详情加载
- **WHEN** endpoint返回`mode: parent`
- **THEN** 页面 MUST展示整体目标、直接Children及父任务完成授权边界
- **AND** MUST不传播或修改任一Child状态

#### Scenario: Child或普通Task详情加载
- **WHEN** endpoint返回`child|ordinary`
- **THEN** 页面 MUST只展示适用的Parent链接或不显示父任务区域
- **AND** MUST不创建父计划空态或进度聚合

### Requirement: Buildr Web Task Record 必须以内聚 feature 组织
Buildr Web MUST将Task功能组织为`src/features/task/{pages,hooks,components,api}`四个平级目录。`pages` MUST只读取路由、调用Hook并组装组件；`hooks` MUST管理服务器数据、mutation、请求取消、竞态与局部失败；`components` MUST只通过props或页面内专用Hook消费业务数据和回调且不得直接调用后端Client；`api` MUST只封装Task endpoint和generated Task Record DTO且不得依赖React。通用fetch/session/Workspace scope transport MUST保留在`src/api`且不得反向依赖Task feature；Review、Verification、Parent Coordination、Change、UI Prototype与Project Document MUST继续使用各自Client和独立事实边界。

#### Scenario: 构建 Task Record 页面
- **WHEN** `TasksPage`、`TaskDetailPage`或`TasksSection`加载Task功能
- **THEN** 页面 MUST通过`useTaskList`、`useTaskDetail`、`useTaskActions`、`useTaskArtifacts`、`useTaskEvidence`或`useTaskRequestLifecycle`消费状态与动作
- **AND** 页面 MUST不直接调用`api`、`taskApi`或其他后端Client
- **AND** MUST保持稳定DOM selector、现有路由与用户交互

#### Scenario: 组件展示和提交用户输入
- **WHEN** Task filter、table、overview、relations、modal、retrospective、document preview、prototype或evidence组件工作
- **THEN** 组件 MUST只消费props和回调，或调用只服务该组件的页面内Hook，并可以维护纯界面局部状态
- **AND** 组件 MUST不直接调用任何后端Client或取得服务器数据authority

#### Scenario: 专业结果读取失败
- **WHEN** Review、Verification、Parent Coordination、Change 或 UI Prototype 的读取失败
- **THEN** Task Record 与其他已成功读取的事实 MUST继续可见
- **AND** 失败 MUST由Hook保持在所属页面区域，不得升级为整个Task页面不可用

#### Scenario: 共享 HTTP transport
- **WHEN** Task Hook发起list、detail、update、complete、abandon或retrospectiveDocument请求
- **THEN** feature内`task-api.ts` MUST复用`src/api`提供的session、Workspace scope与底层HTTP transport
- **AND** `src/api/index.ts` MUST不导入Task feature
- **AND** `api`目录 MUST不依赖React、Hook、Page或Component
- **AND** generated DTO MUST保留公开Task Record协议身份并生成到`features/task/api/generated/`

#### Scenario: Feature 目录保持最小层级
- **WHEN** 维护者检查Task前端目录
- **THEN** `logic`、`list`、`detail`、`actions`、`model`与通用`utils`子目录 MUST不存在
- **AND** 纯函数 MUST先位于真实使用的Hook或组件，只有出现多处实际复用后才建立具名文件

### Requirement: 技能入口只读展示已登记技能
Buildr Web MUST 在工作空间左侧提供“技能”入口，只读取现有工作资产清单中的技能集合，展示名称和用途，保留读取失败与空集合状态；MUST NOT 将其他资产类型混入技能列表，也 MUST NOT 执行安装、卸载或运行时同步。

#### Scenario: 浏览技能
- **WHEN** 用户打开 `/workspaces/:workspaceId/skills`
- **THEN** MUST 只读呈现当前 Workspace 技能；空集合和读取失败 MUST 明确表达
- **AND** MUST 不影响任务、项目或服务页面导航

### Requirement: 任务详情必须按工作路径直接组织已有内容
默认页面 MUST 在列表旁的现有副屏紧凑展示标题、编码、短目标和状态，再以紧凑标签连接任务说明、方案设计、开发实现和任务收尾；方案审查 MUST 在方案设计内，实现审查和开发验证 MUST 在开发实现内；任务收尾不再提供常驻的「用户确认」目录项，验收设计另行决定。任务说明节点 MUST 直接展示Task Record.brief 的真实正文；方案、实施和交付 MUST 按实际关联材料组织，OpenSpec artifacts 只是来源之一。无说明材料时 MUST 如实表达缺失，不把 intent 当作说明正文；页面读取 MUST 不生成材料或报告。

#### Scenario: 读取完整任务
- **WHEN** Task 拥有真实 brief 正文、方案、实施和交付材料及专业结果，并可选关联 OpenSpec artifacts
- **THEN** 说明节点 MUST 默认直接展示 Task Brief 正文；设计节点 MUST 展示实际方案并可切换相关设计与规范，实施清单 MUST 在非模态浮窗中按需显示，实施节点 MUST 显示实现审查与开发验证摘要，设计与实现内部的审查 MUST 默认显示最新保存结论并可切换历次记录，开发实现内的验证 MUST 直接展示当前报告及检查依据，收尾 MUST 集中展示交付记录与适用的协同、复盘内容
- **AND** 多个关联变更及共享材料 MUST 标识来源，原始正文保持自身权威，不合并或选择主 Change

#### Scenario: 简单任务与空内容
- **WHEN** 简单 Task 没有方案材料或部分节点没有记录
- **THEN** 页面 MUST 保持四个主节点并如实显示空内容，MUST NOT 强制创建长文档、报告、子任务或错误状态；每个正式新任务的真实短 Task Brief 仍 MUST 由任务流程形成并保存到记录 brief
- **AND** brief 为空时说明节点 MUST 如实表达缺失，不把 intent 或旧正文冒充独立说明；历史空材料可继续只读查看，不自动补造

#### Scenario: 收尾不出现常驻用户确认
- **WHEN** 任务没有验收事项或答复记录
- **THEN** 收尾目录 MUST NOT提供「用户确认」目录项
- **AND** 页面其余目录与内容展示保持不变

#### Scenario: 当前工作与阅读选择不同
- **WHEN** 智能体记录 implementation 表示验证失败后的修复，而用户在方案设计内选择方案审查
- **THEN** 页面 MUST同时保留实现处的当前标记与方案设计及其内部方案审查的阅读选中态，显示保存的失败结果与当前实现标记
- **AND** 没有明确 stage 时 MUST不标记当前节点；MUST NOT从文件存在、清单数量或 active 状态推断当前节点、自动执行或通过

#### Scenario: 无 OpenSpec 的任务材料
- **WHEN** Task 的 `changes` 为空，但具有合法任务本机或项目来源材料
- **THEN** 任务说明节点 MUST 直接读取记录 brief；其他节点 MUST 按角色读取相应材料正文
- **AND** MUST NOT 为展示伪造 Change identity 或要求先采用 OpenSpec

#### Scenario: 历史变更说明兼容阅读
- **WHEN** 旧任务的记录 brief 为空，但关联 Change 提供旧说明
- **THEN** 页面 MUST 在方案辅助来源保留变更说明只读入口并分别标识来源，任务说明 MUST 明确显示尚未填写
- **AND** 记录 brief 填写后 MUST 直接读取该字段；读取失败或空值 MUST 不通过旧文件或变更说明回退掩盖

### Requirement: 任务详情阅读与数据维护必须遵循统一交互
任务列表点击任务 MUST通过现有系统分屏在副屏展示任务详情，主屏列表、筛选与滚动 MUST保持。节点文档、用户答复与收尾 MUST在该详情内直接显示；引用文档 MUST复用现有抽屉阅读；审查与验证 MUST在节点目录右侧阅读，实施清单 MUST在非模态浮窗中按需显示，不创建第三分屏或嵌套分屏。维护任务、进展和答复 MUST使用统一抽屉。关闭任务副屏 MUST恢复原列表，深链 MUST仍可定位该任务；页面 MUST复用现有主题、控件与窄屏阅读规则。

#### Scenario: 阅读过程中维护
- **WHEN** 用户在任务副屏直接阅读方案后，在抽屉修改任务或记录答复并保存或取消
- **THEN** 抽屉 MUST关闭并保留阅读上下文，保存后刷新相关事实；取消不得改变原内容

#### Scenario: 并发冲突
- **WHEN** 用户基于旧摘要或事项身份保存
- **THEN** 抽屉 MUST保留输入并提供重读与核对；MUST NOT静默覆盖、关闭或自动重放

#### Scenario: 深入专业结论
- **WHEN** 用户在设计/实现内选择审查或在开发实现内选择验证
- **THEN** 节点目录右侧 MUST直接展示时间、结论、问题及未覆盖范围，并保持各自专业来源
- **AND** MUST NOT把历史通过、缺少记录或用户答复解释为当前验收、通用授权或任务完成

### Requirement: 任务材料必须读取任务的实际文件现场
任务详情 MUST 按独立材料引用、任务关联、项目范围与受管工作树（Worktree）证据选择实际文件根；存在可用工作树时项目材料 MUST 读取其中未提交的方案、规范、清单、原型及任务引用的项目文档；其他任务本机材料正文 MUST 从主工作空间（Canonical Workspace）的固定任务材料目录读取。副屏 MUST 标识来源，不能混用保留副本正文。服务目标本身是任务的 linked worktree 时，材料解析 MUST 仍按同一证据身份选择文件根，不得因目标形式退回保留目录或报工作树不可读取。普通材料读取 MUST 不依赖 OpenSpec 查询可用性。

#### Scenario: 工作树与主目录不同
- **WHEN** 同一相对文档在工作树中已修改而主目录仍是旧内容
- **THEN** 页面 MUST展示工作树正文；后续相对文档链接 MUST保持该任务现场

#### Scenario: 服务目标为任务工作树
- **WHEN** 预览或快照以服务目标直接指向任务的 linked worktree，且任务库副本提供任务记录
- **THEN** 任务材料解析 MUST 使用该 worktree 的证据身份读取候选工作副本
- **AND** MUST NOT 以 canonical 目录同名文件冒充当前内容，也不得报工作树不可读取

#### Scenario: 工作树缺失或身份漂移
- **WHEN** 已关联的工作树无法证明身份，或选定工作树中的文件缺失
- **THEN** 对应入口 MUST显示明确诊断或缺失，MUST NOT静默使用主目录同名文件冒充当前内容
- **AND** 已安全清理工作树、当前无工作树关联时 MUST可读取保留目录或归档内容并标明来源

#### Scenario: 限定文档范围
- **WHEN** 请求项目文档不属于任务项目范围、任务本机文档不属于该任务固定目录，或路径越界、为符号链接或非 Markdown
- **THEN** 任务文档入口 MUST 拒绝读取，不能成为任意文件读取接口

#### Scenario: 从列表查看并切换任务
- **WHEN** 用户在筛选后的任务列表点击任务，再切换另一个任务
- **THEN** 系统 MUST复用已有副屏，主屏列表保持可操作且不重置筛选、已加载批次或滚动；MUST NOT创建嵌套分屏
- **AND** 每个新打开的任务 MUST 默认显示正式 Task Brief 正文或真实缺失状态，后台当前节点变化不得强制改变阅读选择

#### Scenario: 归档后点击稳定说明引用
- **WHEN** 用户从 active 或 archived Change Brief 点击 `@task/<task-id>` 逻辑任务引用
- **THEN** 页面 MUST 在同一工作空间打开同一任务记录中的说明，不受归档目录深度变化影响
- **AND** 普通相对引用 MUST 保持既有语义，MUST NOT 因逻辑前缀扩大文件读取范围

#### Scenario: 失效 Change 不阻断普通正文
- **WHEN** Task 的 Change 引用不可解析，但独立任务本机或项目材料合法可读
- **THEN** 页面 MUST 继续显示安全可读材料，只在 Change 来源显示对应局部诊断
- **AND** MUST NOT 因 OpenSpec 不可用而跳过 记录 brief 或其他普通材料

### Requirement: 节点阅读必须连续且内容按判断需要取舍
页面 MUST 记住每个节点选中的文档、审查记录与阅读位置，关联阅读返回 MUST 恢复原上下文；打开新任务 MUST 默认显示独立任务说明（Task Brief）正文或其真实缺失状态。页面 MUST 优先呈现实际阶段、结论、问题及未覆盖范围，MUST NOT 堆叠重复标题、无内容栏目或内部结果摘要值。历史通过 MUST 明确表达为最近保存的结论，不能推导当前版本通过。任务唯一说明与零到多个 Change 的兼容说明 MUST 区分来源，不互相覆盖。

#### Scenario: 对照方案与实现
- **WHEN** 用户选择设计文档，切到开发实现，再返回方案设计
- **THEN** 页面 MUST保持所选设计文档和阅读位置，不退回默认提案

#### Scenario: 多份需求名称相同
- **WHEN** 旧任务关联多个变更且均有 brief，而记录 brief 为空
- **THEN** 兼容内容选项 MUST 用关联变更名称及来源区分，并标明它们不是已建立的独立任务说明；单文件 MUST 从辅助入口读取其历史正文
- **AND** 记录 brief 有正文时 MUST 默认直接读取该正文，MUST NOT 合并旧 brief 或推断主 Change

#### Scenario: 收尾中确认成果
- **WHEN** 任务具有验收事项或答复记录
- **THEN** 历史答复数据仍可由记录面读取；任务收尾目录 MUST NOT提供常驻「用户确认」阅读项
- **AND** 保存意见与任务完成动作的既有约束不因本项调整而改变

### Requirement: 任务总览与列表必须优先呈现判断所需事实
任务详情 MUST直接显示任务目标、状态、当前节点标记和待人处理事项，范围与实际更新时点 MUST可直接获知，不通过通用任务信息目录中转。任务列表 MUST有表头并采用紧凑分列，标题与目标摘要最多占两行，项目、状态、更新时点按空间显示；编号 MUST不占额外列表行。

#### Scenario: 从紧凑列表进入任务
- **WHEN** 用户在列表打开任务副屏
- **THEN** 列表 MUST保持筛选与位置，详情总览 MUST可直接解释当前工作；窄布局 MUST保持任务和状态可读且不产生页面横向溢出

#### Scenario: 必要操作与原文引用
- **WHEN** 用户阅读任务与已有材料
- **THEN** 界面 MUST保留原文中的有效文档引用，MUST NOT为同一材料重复显示技术目录入口；接续指令 MUST明确是生成指令，完成登记 MUST在任务级更多菜单，普通阅读 MUST不要求人工更新进展

#### Scenario: 避免多层导航和结论重复
- **WHEN** 用户查看方案设计或开发实现
- **THEN** 页面 MUST用单一节点导航与节点左侧内容目录组织正文，审查和验证在所属节点目录列出并可直接读取报告
- **AND** 页面 MUST NOT在总览、节点选项和报告中重复堆叠同一检查状态；宽副屏总览可在正文侧边展示，窄副屏 MUST回流且不挤压正文

#### Scenario: 恢复窗口焦点
- **WHEN** 用户切离浏览器后再次返回
- **THEN** 任务详情 MUST NOT因窗口 focus 或 visibilitychange 自动重新读取
- **AND** 用户明确刷新和维护后的必要更新 MUST继续有效

#### Scenario: 全局清单与来源
- **WHEN** 任务材料可读取
- **THEN** 简介下方属性行 MUST呈现可辨识的项目链接、紧随项目的服务链接与最后更新时间，实施清单 MUST默认隐藏，并由详情标签行右侧入口打开锚定详情内容区右边界的非模态浮窗，顶部 MUST NOT展示归档来源杂项，实际材料来源 MUST在文档阅读器中可查，节点正文 MUST NOT重复来源脚注
- **AND** 阅读抽屉关闭后 MUST保留节点文档及阅读位置

#### Scenario: 统一文件与记录阅读
- **WHEN** 用户选择节点文档、历次审查或验证记录
- **THEN** 页面 MUST在节点左侧目录标记当前选择，并在右侧展示内容；多次审查 MUST直接列出次数、日期和结论而非藏于菜单
- **AND** Markdown 文档 MUST复用共享阅读组件，可在渲染正文与实际原文之间切换

#### Scenario: 随时登记完成
- **WHEN** 任务处于可维护状态且用户打开任务级操作菜单
- **THEN** 页面 MUST提供登记完成，与编辑和放弃处于同级，且 MUST保留原有并发与适用授权校验

#### Scenario: 精简重复信息与目录层级
- **WHEN** 用户读取任务详情
- **THEN** 编码 MUST位于标题下方；顶部 MUST NOT重复展示常规阶段进展和下一步，必要待人处理事项 MUST保持可见
- **AND** 规范项 MUST以规范分组与文件子项展示，审查记录 MUST作为具名审查分组的子项展示；报告 MUST NOT追加单独审查对象或内部版本区块，原专业事实 MUST保持不变

#### Scenario: 统一目录与专业结果呈现
- **WHEN** 用户浏览规范、审查记录或验证结果
- **THEN** 规范与审查 MUST采用同级分组和统一子项缩进，审查正文 MUST标明所选次数
- **AND** 验证单项状态仅在与总结果一致且只有一项时可不重复展示，其他情况 MUST逐项就近展示；所有检查摘要、未覆盖项和适用性 MUST保留

#### Scenario: 完整目标与摘要语义
- **WHEN** 用户阅读任务列表与详情
- **THEN** 详情目标 MUST完整自适应显示，不限制高度或要求展开；列表表头 MUST为“任务”，列表 MUST仅展示任务标题与必要状态，不展示目标摘要或目标悬停浮窗，打开详情 MUST可阅读完整目标；承担单一项目的任务 MUST可从项目列进入该项目页，跨项目或工作空间范围 MUST不提供单一项目入口；面向用户的任务字段、搜索提示和创建引导 MUST统一使用“目标”，兼容字段 `intent` 保持不变

#### Scenario: 清单浮窗与正文独立滚动
- **WHEN** 用户打开实施清单或阅读较长节点正文
- **THEN** 清单浮窗 MUST从详情内容区右侧向左展开，MUST NOT使用浏览器右边界或模态遮罩、焦点陷阱；MUST支持标签行右侧入口开关、关闭按钮和 Esc，标题保持可见、清单正文独立滚动
- **AND** 核心正文与节点目录 MUST在各自区域内滚动，顶部目标与节点导航 MUST保持可见；节点切换与浮窗开关 MUST保留相应阅读位置；普通分屏、展开阅读与窄屏 MUST避免越界

#### Scenario: 用户确认时间位置
- **WHEN** 用户打开任务收尾中的用户确认
- **THEN** 已答复时间 MUST显示在标题下、事项和答复正文前；尚未答复时 MUST显示事项创建时间且不伪造答复时间

### Requirement: 实施清单支持悬浮及固定阅读
实施清单 MUST在标签行右侧提供入口，显示区域 MUST限定在标签下方；悬浮宽度约520px且不得越界。鼠标悬停 MUST打开，离开入口与清单共同区域350ms后 MUST隐藏，移回 MUST取消隐藏。键盘及触屏 MUST可用。固定后 MUST按内容区约35%占位并以竖线分隔，目录、正文与清单 MUST独立滚动；取消固定 MUST保持展开直到离开后延迟隐藏。模式切换 MUST保留阅读位置；窄布局 MUST保持悬浮。

#### Scenario: 临时查看及持续对照
- **WHEN** 用户悬停入口、移入清单并选择固定
- **THEN** 清单 MUST在标签下方显示，移动过程不消失；固定后离开 MUST保持显示并挤占正文区域
- **AND** 取消固定后 MUST恢复覆盖展示，离开后延迟隐藏，清单位置 MUST保持

### Requirement: 组合任务使用精简阅读页面
Buildr Web MUST将组合详情分为概览、子任务、验收和提交记录。标题后只标记组合任务；列表只展示标题、状态与至多一行任务目标及悬停全文预览，不重复目标和归属。概览 MUST先展示可点击的子任务状态数量，下方直接读取一份已有方案文档，无方案时如实提示。提交记录 MUST 汇总自身和直接子任务提交并标明来源，复用普通任务的完整提交说明、提交文件及差异阅读方式。

#### Scenario: 统计过滤
- **WHEN** 用户点击某状态数量
- **THEN** 页面 MUST进入子任务并按该状态过滤

#### Scenario: 阅读子任务提交
- **WHEN** 用户在组合任务选择一条子任务提交并展开文件
- **THEN** 页面 MUST 显示完整提交说明及可复制的完整哈希值（Hash），并在同一阅读区显示所选文件差异

### Requirement: 任务副屏分别复用组合与普通标签
主屏 MUST保留任务列表，副屏 MUST分别复用组合任务、普通任务与引用文档阅读标签。普通任务之间切换 MUST不替换组合标签。

#### Scenario: 从组合进入多个子任务
- **WHEN** 用户依次打开两个普通子任务
- **THEN** 副屏 MUST只复用普通任务标签并保留组合标签及原筛选

### Requirement: 子任务关联复用选择交互且不提供新增
关联选择器 MUST支持不传新增行为时完全隐藏新增入口。组合任务 MUST仅提供搜索、关联已有任务与解除关联；普通任务仍可调整所属组合。

#### Scenario: 关联已有任务
- **WHEN** 用户从选择器选中合法普通任务
- **THEN** 系统 MUST按当前版本保存所属关系并刷新关联列表，不修改任务状态

### Requirement: 组合结束使用单页确认
页面 MUST列出未结束子任务，默认独立推进，可选择放弃或已完成。组合结果 MUST允许已完成或放弃，整体备注选填且无逐任务备注。一次明确提交调用原子结束动作。陈旧观察冲突 MUST保留输入并要求重新核对。

#### Scenario: 无备注直接提交
- **WHEN** 用户选择结果并提交而未填写备注
- **THEN** 页面 MUST允许提交，不要求第二次勾选确认

### Requirement: 任务内容时间统一前置
普通与组合任务的报告、用户确认、结果等内容 MUST将对应记录时间放在标题下、正文前，不在正文后重复展示相同时间。

#### Scenario: 阅读组合验收结果
- **WHEN** 用户打开已完成组合的验收页面
- **THEN** 页面 MUST依次显示标题、记录时间和验收内容

### Requirement: 当前任务定位与长目标可读性
任务列表 MUST按副屏当前任务高亮对应条目，并在已加载且符合筛选的列表内滚动定位；不得为定位静默改变筛选条件。任务详情 MUST允许完整目标超过可视高度时滚动整个详情，保留下方节点与内容的可访问性。

#### Scenario: 切换副屏任务
- **WHEN** 用户切换普通任务与组合任务标签
- **THEN** 列表 MUST同步高亮对应的已加载任务

#### Scenario: 目标包含历史方案
- **WHEN** 目标正文超过详情可视高度
- **THEN** 用户 MUST能够滚动到下方概览、子任务和验收并阅读其内容

### Requirement: 任务阅读优先加载所需内容
任务详情 MUST 优先呈现任务主体和当前阅读节点；独立任务材料 MUST 按需加载，未打开节点的审查、验证、协调、Change 读取及改动与提交扫描 MUST NOT 成为当前正文显示的前置条件。按需读取 MUST 保持读取中、缺失、错误和重试可见，快速切换任务 MUST NOT 显示上一任务的响应。相同任务和材料引用的重复详情读取 MUST 复用已加载材料；返回已读任务 MUST 可立即复用同一工作空间中本次会话的材料并重新核对。主动刷新 MUST 等待取得已打开内容的当前事实，包括材料关联、实际正文及已加载专业结果，MUST NOT 因缓存或只刷新 Task Record 保留旧材料。

#### Scenario: 返回已读说明并主动刷新
- **WHEN** 用户返回已读任务，随后点击刷新任务
- **THEN** 页面 MUST可立即展示该任务的已读说明并重核，刷新完成时 MUST呈现最新正文
- **AND** 切换、取消和失败 MUST不将其他任务或失败响应缓存为成功正文

#### Scenario: 打开普通任务需求
- **WHEN** 用户打开普通任务并查看任务需求
- **THEN** 页面 MUST 读取独立 Task Brief 引用及正文，MUST NOT 主动请求尚未查看的审查、验证、组合协调信息或改动与提交扫描
- **AND** 材料尚未返回时 MUST 明确显示加载而非提前显示缺失；MUST NOT 因没有 Change 而跳过任务材料读取

#### Scenario: 阅读报告并快速切换任务
- **WHEN** 用户打开开发实现后切换另一任务
- **THEN** 所需报告 MUST按需读取，旧任务响应 MUST NOT覆盖新任务；已读节点返回时 MUST复用当前任务内容

#### Scenario: 主动刷新材料与结果
- **WHEN** 正文、关联或已加载专业结果由其他入口更新后，用户明确刷新
- **THEN** 页面 MUST 重读相关当前事实并显示对应来源及版本，不把旧缓存当作当前正文
- **AND** 刷新 MUST 不写文件、不变更 Task 状态、不生成专业结果

### Requirement: 任务列表刷新由明确操作触发
任务列表及共用个人偏好 MUST NOT仅因窗口获得焦点或页面重新可见而自动刷新。首次进入、筛选改变、主动刷新及成功修改后的必要更新 MUST继续有效。

#### Scenario: 切离浏览器后返回
- **WHEN** 用户离开并返回任务列表
- **THEN** 列表与个人偏好 MUST不产生由 focus 或 visibilitychange 触发的读取，已加载内容、筛选与滚动 MUST保持

### Requirement: 任务筛选可以从页面直接重置
任务列表 MUST在已应用筛选或搜索偏离默认时，在漏斗旁提供直接生效的“重置筛选”。动作 MUST清空搜索、项目、服务、任务类型、复盘筛选并恢复未结束状态，关闭筛选弹层且保留分组方式。默认条件下 MUST隐藏入口；弹层中的重置 MUST继续仅修改草稿直到确认。

#### Scenario: 外部清除组合筛选
- **WHEN** 用户组合搜索、服务和复盘条件后点击外部重置
- **THEN** 页面 MUST立即按默认未结束条件读取第一批，输入与地址条件 MUST一致，分组 MUST保持，无需二次确认

### Requirement: 原型页面说明使用有界的兼容内容协议
系统 MUST 从已发现 HTML 内的可选版本化非执行数据读取关键页面、状态和纯文本说明，不新增任务记录字段、独立登记库或任意路径读取。系统 MUST 限制数据大小及结构并安全渲染；旧文件缺少元信息时 MUST 仍以标题作为单页阅读，格式错误 MUST 只产生局部诊断，不执行元信息或将 HTML 注入宿主。

#### Scenario: 旧成果兼容
- **WHEN** 已发现 HTML 只有现有标记与标题
- **THEN** 系统 MUST 继续提供隔离展示和独立阅读，说明缺失 MUST 不阻断其他页面

#### Scenario: 不可信说明和旧页面消息
- **WHEN** 元信息包含非法标识、执行内容或超限结构，或非当前框架、旧加载代次发送状态消息
- **THEN** 系统 MUST 拒绝无效内容或消息，并保持有效页面可用，MUST NOT 执行真实写入或扩大读取范围

### Requirement: 原型交互消息只控制当前阅读
原型与宿主之间的消息 MUST 只支持当前已发现页面、状态和位置提示，MUST 校验当前框架来源、加载代次及允许标识集合，MUST NOT 将不透明来源的 `null` 当作唯一信任凭据。消息 MUST NOT 发起真实接口（API）调用、任意导航或文件读取。

#### Scenario: 合法状态切换
- **WHEN** 当前隔离页面发出已声明的有效状态变化
- **THEN** 宿主 MUST 更新对应阅读说明并保持原有任务限定，不改变正式业务状态

### Requirement: 功能说明表达当前任务在原型中的预期结果
功能说明 MUST 综合提案与设计，只解释当前原型中与本次任务有关的功能、交互及结果，MUST NOT 要求所有提案需求或实现设计对应原型，也 MUST NOT 将原型制作过程作为功能说明。

#### Scenario: 阅读功能并定位对应区域
- **WHEN** 用户悬停或键盘聚焦带有位置的功能卡片
- **THEN** 系统 MUST 高亮当前画面的对应区域，移开或失焦后清除；点击可定位到该区域
- **AND** 高亮 MUST 不改变页面、状态或正在体验的模拟数据，不绘制说明连线
- **AND** 没有位置的旧说明 MUST 仍可阅读

#### Scenario: 原型内部改变当前画面
- **WHEN** 原型内的操作切换画面或关闭最后一个对象详情
- **THEN** 页面目录和功能说明 MUST 对齐实际呈现的画面，并清除上一画面的高亮

#### Scenario: 后续原型复用功能说明能力
- **WHEN** 智能体使用已获授权的原型技能生成后续原型
- **THEN** 技能 MUST 提供可复用的功能卡片、配套样式和区域联动组件及接入示例
- **AND** 本次阅读器与原型 MUST 使用同一组件来源，生成产物时内联资源，不依赖远程服务

### Requirement: intent 的产品定位是短目标而非完整需求
Buildr 面向用户的目标字段（`intent`）MUST 表达一句话级别的任务目标与入口定位；问题、背景、必要范围与非目标、完成依据等完整任务说明 MUST 由独立任务说明（Task Brief）正文承载，与 Task 的零到多个 OpenSpec Change 无关。任务记录（Task Record）、列表与详情展示 MUST 基于该定位呈现，不通过拉长 intent 或仅依赖关联 Change `brief.md` 充当任务正文。原有 intent 中的普通具名文档链接 MUST 保留其只读导航用途，不自动成为正式材料关联。

#### Scenario: intent 保持短目标定位
- **WHEN** Agent 为用户任务编写 intent，且任务需求包含多个目标、复杂边界或验收条件
- **THEN** intent MUST 保持一句话级概括并把完整任务需求交给唯一 Task Brief
- **AND** Agent MUST NOT 把实现步骤、逐条验收或长篇正文写入 intent 替代任务说明

#### Scenario: 简单任务也有真实正文
- **WHEN** 新正式任务没有关联 Change 且目标简单
- **THEN** 页面 MUST 能通过Task Record.brief 直接显示真实短说明，不要求长模板或 Change
- **AND** 只有 intent 时 MUST 如实显示独立说明缺失，而非称其不适用

### Requirement: 工作台分屏与提交阅读保持统一
Buildr Web MUST 将菜单头部和页面标签栏置于同一顶部层，下方内容分屏使用一致细竖线、短抓手和可拖动操作区；固定清单 MUST 只呈现一个分隔。文件与提交目录 MUST 有明确标题和紧凑对齐的仓库、分支、数量摘要，只展开非空内容，不逐仓库重复展示零数量空分组。用户 MUST 能在正文阅读、选择并复制完整提交说明与完整哈希；同一路径在工作区及各个提交中的差异 MUST 按所选来源分别呈现。

#### Scenario: 折叠菜单并固定清单
- **WHEN** 用户折叠菜单、查看改动与提交并固定实施清单
- **THEN** 顶部栏 MUST 同层对齐，下方分隔样式一致且清单边界没有重复竖线

#### Scenario: 阅读完整提交和同路径差异
- **WHEN** 用户选择提交及其中一个在其他来源同名的文件
- **THEN** 正文 MUST 完整显示可选可复制的提交内容，并读取所选提交内该文件的差异

#### Scenario: 已完成任务与失效选择
- **WHEN** 已结束任务没有未提交改动，或刷新确认原所选改动已经消失
- **THEN** 页面 MUST 优先提供当前关联提交并清理确定失效的选择，不永久停留在旧差异错误
- **AND** 来源不明或读取失败时 MUST 保留明确诊断，不自动读取另一工作树（Worktree）的同名文件

### Requirement: 左右与上下差异对比准确呈现
差异阅读 MUST 提供左右对比和上下对比，两种模式均保留删除、新增及上下文，并 MUST 在选中文件时按真实来源读取包含文件首尾未修改行的完整差异。完整内容 MUST 按所选文件请求，MUST NOT 在目录扫描时一次读取所有文件全文；读取失败和超过边界时 MUST 明确提示，不冒充完整内容。上下对比 MUST 按顺序显示删除和新增行及对应行号，不替换为新版本正文。左右对比的旧代码、中间行号、新代码 MUST 在补丁头、空白占位和滚动后逐行对齐。窄屏无法容纳左右对比时 MUST 显示并选中上下对比。顶部屏界短竖线 MUST 与下方分屏线对齐。

#### Scenario: 切换左右与上下对比
- **WHEN** 用户读取修改文件并切换左右和上下对比
- **THEN** 两种模式 MUST 保留增删差异，选中状态 MUST 对应实际呈现模式

#### Scenario: 阅读文件前后上下文
- **WHEN** 用户选择工作区或当前任务提交中的文本文件
- **THEN** 两种对比 MUST 包含该来源的首尾未修改内容，并保留完整增删语义
- **AND** 主动刷新 MUST 等待所选完整差异的当前读取，快速切换 MUST NOT 被旧响应覆盖

#### Scenario: 左右对比包含空白行并滚动
- **WHEN** 用户阅读带补丁头、不等长增删和空白占位的左右对比并滚动
- **THEN** 两边代码与中间行号 MUST 保持相同行高和纵向位置

#### Scenario: 调整全局分屏宽度
- **WHEN** 用户拖动菜单或列表详情的分屏边界
- **THEN** 顶部短线 MUST 与下方同一边界对齐

### Requirement: 刷新与禁用状态稳定
任务列表等待刷新结果时 MUST 保留当前已读数量和列表，刷新按钮 MUST 保持尺寸及位置；成功后 MUST 按新响应更新列表和统计；首次读取仍 MUST 明确显示加载状态。宽度不足的左右对比 MUST 固定显示为禁用灰色，悬停 MUST 仅展示原因，MUST NOT 再改变文字和背景颜色。

#### Scenario: 主动刷新列表与悬停禁用项
- **WHEN** 用户刷新已有任务列表或悬停宽度不足的左右对比
- **THEN** 等待结果时已有数量、列表和按钮位置 MUST 保持稳定，禁用项外观 MUST 不变化且显示原因

#### Scenario: 相同条件刷新得到更多任务
- **WHEN** 同样查询条件的刷新响应包含新增匹配任务
- **THEN** 列表和统计 MUST 更新为新结果，MUST NOT 为保持视觉稳定冻结统计

#### Scenario: 完整差异正常显示
- **WHEN** 所选文件完整差异已读取且无错误或截断
- **THEN** 正文上方 MUST NOT 额外显示“完整文件差异”说明行

### Requirement: 任务专业结果必须保持缺失与适用性语义
任务页面 MUST 分别展示方案审查（Planning Review）、实现审查（Implementation Review，兼容接口类型 `completion`）和任务验证（Task Verification）的真实保存结果与未覆盖范围。没有报告 MUST 只表示未记录，不能推断通过、失败或不适用；检查需要及不适用理由 MUST 来自实际方案或工作摘要，MUST NOT 由页面依据 `changes` 或节点存在自动决定。必要但未完成 MUST 不被表述为不适用；页面 MUST 不新增专业状态或统一推进许可。

#### Scenario: 必要检查尚未记录
- **WHEN** 既有方案或工作摘要说明某项检查需要，但对应结果不存在
- **THEN** 页面 MUST 显示未记录及可读的真实缺口理由，MUST NOT 标记为已通过或不适用
- **AND** Task 主体及其他材料 MUST 继续可读，不生成占位报告

#### Scenario: 未执行与失败分别表达
- **WHEN** 验证报告含已执行失败的 checks，或 gaps 说明未执行、环境不可用或缺少测试
- **THEN** 页面 MUST 保留现有 checks、gaps 和结论的各自语义，并逐项展示真实原因
- **AND** MUST NOT 把未执行、不可用、缺少测试和执行失败统一渲染为“未通过”，也不得新增检查枚举或把缺口变成不适用

#### Scenario: 旧结论与当前对象不同
- **WHEN** 已保存审查或验证结果与当前阅读的材料对象不同
- **THEN** 页面 MUST 保留原结论及来源，不以旧通过推断当前对象通过
- **AND** 当前适用性与后续动作 MUST 由智能体（Agent）核对真实目标、方案和风险，不生成统一 stale 状态

### Requirement: 任务说明必须可通过记录编辑和稳定链接接续
任务编辑入口 MUST 区分一句话目标 intent 与 Markdown 正文 brief，使用既有任务版本保护和冲突处理；任务说明阅读 MUST 直接展示排版正文并复用响应布局，不显示原文切换、重复文件名或材料来源框。Markdown 源文本 MUST 可在已有任务编辑入口查看和修改；其他文件材料 MUST 保留各自的原文切换。@task/<task-id> MUST 只解析合法任务身份并进入当前工作空间的对应任务，不接受任意主机、文件路径或越界身份。明确项目文档与同任务材料链接 MUST 保持受限读取。

#### Scenario: 任务说明直接阅读而文件材料保留原文
- **WHEN** 用户打开普通或组合任务的说明
- **THEN** 页面 MUST 直接展示记录正文且没有查看原文按钮，编辑入口 MUST 保留 Markdown 源文本
- **AND** 方案、实施、交付文件和 OpenSpec 材料的原文切换 MUST 继续正常工作

#### Scenario: 保存说明并刷新
- **WHEN** 用户修改 brief 并按当前版本保存
- **THEN** 页面 MUST 显示数据库中的新正文，刷新后仍读取同一内容
- **AND** 若发生冲突，页面 MUST 保留未保存输入并要求重新观察，不静默覆盖

#### Scenario: 从变更说明进入任务
- **WHEN** 用户点击 active 或 archived 变更中的 @task/<task-id> 链接
- **THEN** 页面 MUST 打开对应任务的记录正文或真实缺失状态，MUST 不按文件路径发现说明

#### Scenario: 同任务链接与返回
- **WHEN** 当前任务正在阅读方案中的变更说明，用户点击指向该任务自身的 @task/<task-id>
- **THEN** 页面 MUST 明确切换到记录正文，并保存独立的导航历史
- **AND** 返回 MUST 恢复原方案材料及阅读位置，不因同一任务身份丢失前后阅读状态

#### Scenario: 非法任务链接
- **WHEN** 链接包含非法身份、路径穿越或主机信息
- **THEN** 阅读器 MUST 拒绝该逻辑任务引用，不扩大到外部发送或文件读取

### Requirement: 工作空间切换菜单保持名称对齐

工作空间（Workspace）切换菜单 MUST 让全部名称使用一致的左侧边界和行内布局，当前选中标记 MUST 位于名称右侧，MUST NOT 因有无标记改变名称起点。当前工作空间（Workspace） MUST 有可辨认的选中状态，长名称 MUST 可按需获知完整内容；现有切换、工作空间（Workspace）设置和全部工作空间（Workspace）入口 MUST 保持可用。

#### Scenario: 当前项与其他项同时出现
- **WHEN** 用户打开含当前项与其他可用项的工作空间（Workspace）切换菜单
- **THEN** 所有名称 MUST 左对齐，当前项右侧 MUST 显示选中标记，其他项 MUST 保留一致的名称布局

#### Scenario: 长名称和菜单操作
- **WHEN** 菜单包含长工作空间（Workspace）名称，用户切换条目或使用设置与全部工作空间（Workspace）入口
- **THEN** 完整名称 MUST 可按需获知，所有原操作 MUST 继续指向其明确工作空间（Workspace）范围

### Requirement: 收尾和验收必须集中展示交付资料

普通任务的任务收尾和组合任务的验收 MUST 提供关联变更（Change）的额外交付资料入口，保留实际目录结构，按需阅读支持的文档、文本和图片。既有交付结果 MUST 继续表达实际完成情况与待处理事项，文件存在 MUST NOT 被表述为脚本已执行、配置已生效或部署完成。标准方案文件保持现有入口，不新增顶层文件管理页或强制分类。

#### Scenario: 已完成任务仍有外部待处理事项
- **WHEN** 交付结果说明代码已交付，而数据库脚本、配置或部署尚待处理
- **THEN** 用户 MUST 能在收尾或验收查看原结果和相关资料，不改变原完成结论或待处理表述

#### Scenario: 没有额外资料
- **WHEN** 任务没有关联变更或不存在额外文件
- **THEN** 页面 MUST 保持原交付结果可读，不要求生成文件或登记占位资料

### Requirement: 共享内容区支持一致的收起、暂看与展开

采用双栏内容区的工作空间资源页及任务页面 MUST 使用同一中间页面与右侧资料的区域收起交互。两栏 MUST 就地提供带可访问名称的收起控件；收起任一区域后 MUST 在该区域原来的边缘位置保留已打开内容的竖向标签，另一栏使用释放出的宽度。区域收起 MUST NOT 被解释为关闭标签或结束编辑，左侧菜单状态 MUST 保持独立，MUST NOT 引入全局三选一模式控件。

竖向标签 MUST 显示实际名称和当前选择，必要的未保存提示 MUST 继续可见；标签较多时 MUST 可以独立滚动。悬停或点击标签 MUST 在区域邻近位置打开有限宽度、可操作的浮窗（Popover），覆盖当前内容而不重新分配主阅读宽度。悬停暂看 MUST NOT 自动提交正式页面或资料选择；点击标签 MUST 可以保持打开。移入浮窗操作、输入聚焦或键盘停留时 MUST 保持可用，离开共同区域可延迟收回；按 Esc 或点击外部 MUST 可以收回并合理恢复焦点。浮窗 MUST NOT 重复提供恢复并排或关闭图标。

每个竖向标签旁 MUST 有明确的局部展开图标，点击 MUST 将该标签对应的内容展开到分屏并成为当前选择；竖条顶部 MUST 提供整个区域的恢复图标。恢复并排 MUST 使用仍有效的原比例和内容现场。两栏 MUST NOT 同时收起；没有右侧资料或全部右侧标签关闭时，MUST 恢复中间页面完整显示。

同一工作空间（Workspace）中已打开的右侧资料 MUST 在共享内容区保持可达，菜单切换或中间页面切换 MUST NOT 仅因资料所属页面暂时隐藏而释放它。菜单导航 MUST 直接打开或呈现对应中间页面并保留已打开的右侧资料；同一路径再次点击菜单仍 MUST 能恢复收起的中间页面。不同页面来源中的同名标签或不同真实资料 MUST 保持各自身份与现场。

页面及对象内容 MUST 在并排、收起和浮窗（Popover）之间保留有效滚动、筛选、未保存输入、编辑模式及撤销（Undo）与重做（Redo）历史；浮窗内打开另一资料属于明确操作，MUST 正常选择并展示该资料，而不强制展开中间页面。布局变化 MUST 沿用原文件保存、冲突和只读边界，不承诺刷新后的未保存草稿恢复。窄空间 MUST 保持覆盖阅读和操作可达，浮窗与控件 MUST NOT 产生页面级横向溢出。

#### Scenario: 收起中间页面并暂看
- **WHEN** 用户打开右侧资料后收起中间页面，再悬停中间页面的竖向标签
- **THEN** 竖向标签 MUST 留在菜单与右资料之间，浮窗（Popover）MUST 展示对应的真实页面实例，右侧资料的主阅读宽度 MUST 保持
- **AND** 用户从浮窗打开另一资料 MUST 能更新右侧选择，中间页面 MUST 继续保持收起

#### Scenario: 收起右侧资料并暂看另一标签
- **WHEN** 用户收起右侧资料，在竖向标签中暂看另一份资料后离开
- **THEN** 浮窗（Popover）MUST 可阅读和操作暂看资料，收回后 MUST 保留原正式选择及所有仍打开的标签
- **AND** 暂看 MUST NOT 把相同名称或复用标签键的另一真实资料当作原对象，滚动和编辑输入 MUST 分别保留

#### Scenario: 局部展开与区域恢复
- **WHEN** 用户点击某标签旁的展开图标，或点击竖条顶部恢复图标
- **THEN** 局部展开 MUST 选择指定内容并恢复分屏，区域恢复 MUST 展开该区域的有效当前内容；两种动作 MUST 恢复仍有效的原比例与对应现场
- **AND** 浮窗（Popover）顶部 MUST 不增加恢复并排或关闭图标，两侧 MUST 始终至少保留一个展开的主内容区域

#### Scenario: 菜单独立打开页面
- **WHEN** 中间页面收起时，用户从左侧菜单打开另一领域，或再次点击当前菜单
- **THEN** 中间页面 MUST 直接呈现菜单目的页面，菜单自身折叠状态 MUST 保持，已打开右侧资料 MUST 继续可达
- **AND** 从已访问页面返回 MUST 恢复原筛选、滚动和输入，不重复创建页面实例

#### Scenario: 跨页面保留同名资料
- **WHEN** 用户从不同页面打开名称或局部标识相同的资料，再切换中间页面或右侧资料
- **THEN** 共享内容区 MUST 能准确激活和关闭指定来源的资料，各自内容及滚动 MUST 独立，MUST NOT 以标题或同名文件合并
- **AND** 显式关闭页面或资料 MUST 继续遵守其原有保存与离开保护，不以区域收起绕过该边界

#### Scenario: 收起及恢复正在编辑的资料
- **WHEN** 用户在当前资料输入后收起右栏、通过浮窗（Popover）继续操作，再恢复分屏
- **THEN** 当前输入、编辑模式、有效光标位置及撤销（Undo）和重做（Redo）历史 MUST 保持，原自动保存（Auto-save）与冲突处理 MUST 继续有效
- **AND** 恢复聚焦 MUST 不覆盖该对象的有效阅读位置，其他资料的输入与位置 MUST 不被替换

#### Scenario: 键盘、触屏和窄布局
- **WHEN** 用户用键盘或触屏操作竖向标签，或在窄窗口打开和收回浮窗（Popover）
- **THEN** 标签、局部展开及区域恢复 MUST 可操作且具备可访问名称，焦点进入浮窗后内容 MUST 不意外消失，按 Esc MUST 可返回相应入口
- **AND** 浮窗 MUST 落在可用内容范围内并能独立滚动，页面 MUST 无非预期横向溢出

#### Scenario: 关闭最后一个右侧标签
- **WHEN** 用户明确关闭全部右侧资料标签
- **THEN** 右侧区域及其无效竖向标签 MUST 退场，中间页面 MUST 恢复完整显示，原菜单状态和页面现场 MUST 保留

### Requirement: Buildr Web 顶栏必须提供重启入口并保持退出可达
Buildr Web 客户端 MUST 在支持网页维护的工作台顶栏集中提供检查更新、网页服务与执行服务重启。开发版 MUST 将三个服务控制标为「重启 Web 服务…」「重启 Harness 执行服务…」「停止 Web 服务…」，确认和反馈区分实际操作对象；开发版停止 Web 沿用网页退出路径，不改变桌面 ⌘Q 只退出外壳的语义或正式版退出与恢复。智能体模式 MUST NOT 展示三点菜单，组合应用 MUST 在设置的「关于 Buildr」提供安装信息。独立桌面版检查更新 MUST 使用原生应用菜单，返回 DSH MUST 仅供对应嵌入宿主使用。支持网页退出时，退出经下拉菜单触发并保留既有危险确认、失败重试与稳定交互标识 `id=quit-buildr`；重启操作 MUST 提供稳定交互标识 `id=restart-buildr`。确认重启前 MUST 明示网页连接会短暂断开，独立智能体执行后台不会被强制停止；其他操作的结果仍须重新核对。请求被接受后页面 MUST 呈现明确的「正在重启」状态，轮询确认新实例注入的会话令牌（session token）变化后执行整页刷新，使原地址继续可用；在约定时间内无法确认新实例时 MUST 呈现可重试与手动重新打开的指引，不冒称服务仍在运行。Preview 身份的页面 MUST NOT 允许重启。

#### Scenario: 用户从顶栏发起重启
- **WHEN** 用户在非 Preview 页面点击 `id=restart-buildr` 并在确认框确认
- **THEN** 客户端 MUST 调用 `/api/v1/app/restart` 并进入可见的重启进行态
- **AND** MUST NOT 不经确认直接发起 restart 请求

#### Scenario: 重启后页面自动恢复
- **WHEN** restart 请求被接受后新实例就绪
- **THEN** 客户端 MUST 在检测到注入会话令牌变化后执行整页刷新
- **AND** 原地址 MUST 继续可用，已打开的其他标签刷新后 MUST 可继续操作

#### Scenario: 重启请求失败
- **WHEN** `/api/v1/app/restart` 返回稳定错误或拒绝
- **THEN** 客户端 MUST 呈现可辨认的失败信息与重试入口
- **AND** 退出菜单项 MUST 保持可用，页面不得进入假重启状态

#### Scenario: 重启等待超时
- **WHEN** 约定时间内未能确认新实例的会话令牌变化
- **THEN** 客户端 MUST 停止轮询并呈现重试与手动重新打开指引
- **AND** MUST NOT 断言服务仍在运行或已经退出

#### Scenario: 退出入口保留在下拉
- **WHEN** 用户在支持网页退出时展开下拉菜单并选择网页退出操作（开发版为「停止 Web 服务…」）
- **THEN** 客户端 MUST 走既有退出确认与 `id=quit-buildr` 交互路径
- **AND** 退出失败重试 Alert MUST 保持既有行为

#### Scenario: Preview 页面不呈现重启入口
- **WHEN** 页面携带 Preview 身份
- **THEN** 客户端 MUST 禁用 `id=restart-buildr` 入口
- **AND** 退出入口 MUST 保持可用

#### Scenario: 开发版维护操作的边界
- **WHEN** 用户选择开发版维护菜单中的任一服务控制
- **THEN** Web 停止确认 MUST 明示工作台及助手调度停止、部分操作可能中断，不主动停止已由 Harness 接管的执行任务；Web 重启 MUST 明示临时断连与可能中断的影响
- **AND** Harness 重启 MUST 说明仅作用于执行服务、忙碌或切换时会拒绝，成功后刷新；取消任一确认 MUST NOT 发出对应变更请求

### Requirement: 代码页页内标识与展开阅读
代码区域的资源管理器与源代码管理 MUST 保留现有“列表 + 阅读区”两栏，MUST NOT 在页内重复渲染与中屏页面页签相同的页面级页签、标题或 `tabpanel` 包装。源代码管理左栏 MUST 以“代码库”表达代码库与工作树目录，资源管理器左栏 MUST 以“目录”表达文件树导航；两者 MUST NOT 再次以所在页面名称命名局部区域，资源管理器 MUST NOT 重复栏内“文件”分组标题。源代码管理阅读区顶部的“未提交变更 / 提交历史”MUST 只作为阅读区视图页签切换阅读内容，MUST NOT 联动改变左栏列表模式，也 MUST NOT 冒充页面级导航或复述页面名称。

代码页的“展开阅读 / 恢复分屏”控件 MUST 只显示图标，MUST 提供悬停提示、可访问名称和键盘操作；没有可阅读对象且未展开时 MUST NOT 显示该控件；资源管理器在窄屏文件树隐藏时 MAY 保留恢复目录入口，源代码管理已展开但当前对象为空时 MUST 保留“恢复分屏”入口。源代码管理的展开按钮 MUST 位于阅读区视图页签行右端，不得遮挡视图页签或其他来源操作。展开后列表收起、阅读区占满可用宽度，恢复后回到原分栏宽度与阅读对象。

#### Scenario: 页内不重复页面标识
- **WHEN** 用户打开源代码管理或资源管理器
- **THEN** 页面 MUST 只保留中屏页面页签中的“源代码管理”或“资源管理器”标识，MUST NOT 在内容区渲染第二条同名页签条或同名局部标题
- **AND** 源代码管理左栏 MUST 显示“代码库”并保留目录折叠与操作，资源管理器左栏 MUST 显示“目录”
- **AND** 源代码管理阅读区顶部的“未提交变更 / 提交历史”MUST 只切换视图，MUST NOT 与中屏页面页签混用同一导航层级
- **AND** 内容区 MUST 保留列表与阅读区两栏，不新增第三栏或共享右屏宿主

#### Scenario: 图标化展开阅读
- **WHEN** 用户查看源代码管理或资源管理器的阅读区
- **THEN** 展开控件 MUST 只显示全屏图标并保留“展开阅读 / 恢复分屏”的提示与可访问名称
- **AND** 源代码管理的展开按钮 MUST 位于阅读区视图页签行右端，资源管理器的展开按钮 MUST 位于文件页签行
- **AND** 没有可阅读对象且未展开时 MUST NOT 显示展开控件；资源管理器在窄屏文件树隐藏时 MAY 保留恢复目录入口，源代码管理已展开但当前对象为空时 MUST 保留恢复分屏入口
- **AND** 展开与恢复 MUST 保留当前视图页签、读取内容、滚动位置和已调分栏宽度

### Requirement: Buildr Web 必须提供页面内分阶段更新交互

Buildr Web MUST 在全局更新详情中提供页面内分阶段更新：用户确认更新后请求 update prepare 并展示准备中状态；任务转为 `ready` 后 MUST 提示用户二次确认；用户确认后请求 update apply 并展示安装与重启进行状态，随后按既有重启观察机制等待新实例接管并恢复页面。任务 `failed` 时 MUST 展示真实原因并允许重新准备。development checkout 来源 MUST 以明确的开发模拟形式提供同一交互：不展示真实轨道版本或复制命令，标记模拟语义，apply 完成（`completed`）后 MUST 经既有重启接口真实重启当前开发实例。Preview 实例 MUST 不提供该交互入口。

#### Scenario: 用户确认进入后台准备

- **WHEN** 用户在详情中选择更新
- **THEN** 客户端 MUST以所选轨道与详情版本发起 prepare 并展示准备中状态
- **AND** 准备期间 MUST不阻断页面其他操作

#### Scenario: 就绪后二次确认安装

- **WHEN** 任务状态为 `ready`
- **THEN** 详情 MUST提示已就绪并要求用户确认安装与重启
- **AND** 用户确认 MUST以钉住版本发起 apply

#### Scenario: 安装后恢复页面

- **WHEN** apply 已受理
- **THEN** 客户端 MUST展示安装与重启进行状态，并按既有重启观察机制等待新实例后恢复页面
- **AND** 实例不可达期间 MUST保持等待提示而非误报成功

#### Scenario: 任务失败可重试

- **WHEN** 任务状态为 `failed`
- **THEN** 详情 MUST展示失败原因
- **AND** MUST允许用户重新发起准备

#### Scenario: 开发版展示模拟更新入口

- **WHEN** 当前实例为 development checkout 来源
- **THEN** 全局更新入口 MUST可用并标记开发模拟语义，展示当前版本与本地推算的模拟目标版本
- **AND** MUST NOT展示真实轨道版本、复制命令或交给 Agent 动作

#### Scenario: 开发版模拟完成后真实重启

- **WHEN** development checkout 来源的更新任务转为 `completed`
- **THEN** 客户端 MUST经既有 `app/restart` 接口重启当前实例并按重启观察机制恢复页面
- **AND** MUST NOT把模拟流程误报为真实 npm 更新

### Requirement: 全局对话必须独立于业务页面打开
Buildr Web MUST 在全局目录及任意工作空间（Workspace）页面提供同一全局对话入口；打开、关闭、浏览历史或恢复对话 MUST 不要求进入任务（Task），也 MUST NOT 自动发送指令。新对话首次执行前 MUST 确定可用的工作空间（Workspace）及准确起始目录（CWD）；未确定时 MUST 引导用户选择并禁止发送。浏览页面或切换工作空间（Workspace）MUST NOT 静默改变已有对话的归属、起始目录（CWD）或当前执行。

主对话按钮与面板边界 MUST 共用显隐状态并恢复原对话及历史视图；另一段对话新增待回应 MUST NOT 劫持普通展开。待回应提示 MUST 有独立明确的操作入口，只有点击该提示才定位相应目标。边界控件替换为收起／展开形态时 MUST 保留可操作的键盘焦点，手机没有可见侧轨时 MUST 回到全局入口。

#### Scenario: 在全局目录打开对话
- **WHEN** 用户尚未进入工作空间（Workspace）而打开全局对话入口
- **THEN** 界面 MUST 能查看历史或准备新对话；已有对话 MUST 使用其保存的工作空间（Workspace）及目录
- **AND** 未确定执行范围的新对话 MUST 在发送前要求选择可用工作空间（Workspace），不能借用未确认的最近页面范围

#### Scenario: 浏览其他页面继续当前对话
- **WHEN** 用户打开对话后切换业务页面或工作空间（Workspace）
- **THEN** 当前对话身份、保存的归属、目录、历史和草稿 MUST 保持，界面 MUST 明确显示该对话自己的执行位置
- **AND** 新页面内容 MUST NOT 自动作为指令发送，也 MUST NOT 自动替换当前对话

### Requirement: 对话面板必须与原工作双屏独立共存
对话 MUST 默认位于原工作区最右侧，并支持收起、调整宽度、单独展开及移到左侧。移到左侧 MUST 将整个对话面板放在一级图标列之前；分屏模式下对话历史 MUST 在同一面板内替换显示并随面板移动，不新增并排历史栏。专注模式下在满足并排宽度的桌面视口中，对话历史 MUST 以对话左侧的可调整宽度分屏栏打开，与右侧当前对话并排展示且不遮挡对话内容；左侧列表宽度 MUST 限制在合理上下界内并优先保证右侧对话保有完整最大阅读宽度不被压缩；在专注分屏中选择对话、新建对话、在新对话中切换所属工作空间或首次发送创建对话 MUST 保持左侧列表展开并切换右侧对话详情，智能体模式下在对话列表可见时再次点击导轨列表入口 MUST 仅收起左侧列表或切回对话视图而不收起整个面板，退出专注模式 MUST 回到当前对话的分屏视图；窄窗口不足以并排展示时 MUST 在请求列表时局部浮出列表且不产生横向溢出。专注分屏右栏的工程任务关联底栏 MUST 继续保留并与右侧内容列对齐。打开、关闭、调整或移动对话 MUST 保留原导航、中屏、右屏的页面、对象、折叠状态、滚动、未保存输入与手动宽度偏好。窄窗口 MUST 保持主要操作可达，无页面级横向溢出；关闭临时阅读或展开状态 MUST 恢复原工作现场。

悬停二级导航 MUST 保持工作区完整上下高度并使用紧凑内部间距；固定导航与对话 MUST 复用原有拖动组件及标题栏分隔标记。固定展开与专注模式下对话顶部 MUST 只常驻短标题与更多等高频入口；已创建对话的短标题点击 MUST 打开重命名，MUST NOT 弹出工作空间选择，未创建的新对话标题 MUST 为不可点击占位；对话信息与工作空间 MUST 改由底部所属工作空间名称触发查看。非智能体模式的对话列表、返回对话与新建对话 MUST 由停靠导轨（窄屏为全局顶栏）的独立入口承担，MUST NOT 在对话或列表标题栏重复；导轨新建入口 MUST 在当前可见状态（固定或暂看）下保持原显隐，不强制固定或收起。暂看（peek）状态标题栏 MUST 保留列表、返回与新建入口，且使用它们 MUST NOT 固定布局。低频位置、账号、专注、停靠及标题操作 MUST 归入对应浮层或更多菜单；底部模型与思考深度（Reasoning Effort）MUST 按真实能力紧凑呈现，不以空白宽度填满输入栏。

#### Scenario: 日常两屏与展开四屏
- **WHEN** 二级导航和对话都收起，且原工作中屏与右屏均打开
- **THEN** 原工作内容 MUST 保持两屏；固定展开二级导航时 MUST 成为三屏，再打开对话时 MUST 成为四屏
- **AND** 用户收起原中屏或原右屏 MUST 仍能保留一块主工作屏，不要求关闭或重建当前对话

#### Scenario: 将对话移到一级目录之前
- **WHEN** 用户选择将对话移到左侧，再移回右侧
- **THEN** 左移时整个对话面板 MUST 位于一级图标列左边，右移时 MUST 位于原工作区右边
- **AND** 对话身份、历史、草稿与原工作屏状态 MUST 保持，移动 MUST NOT 触发执行

#### Scenario: 收起或单独展开对话
- **WHEN** 用户收起对话，或暂时单独展开后返回
- **THEN** 当前执行 MUST 不因界面显隐而停止，原工作页面与编辑现场 MUST 保持
- **AND** 窄窗口中对话输入、停止及关闭入口 MUST 可达，MUST NOT 以强行压缩所有屏幕造成页面横向溢出

#### Scenario: 专注模式浏览对话列表
- **WHEN** 用户在满足并排宽度的桌面视口下进入专注模式并点击对话列表入口
- **THEN** 界面 MUST 在对话左侧以并排分屏打开可拖拽调宽的对话列表，与右侧对话详情互不遮挡，且右侧对话内容阅读宽度 MUST 不因列表展开或拖拽而压缩
- **AND** 左侧列表宽度 MUST 限制在受控范围内，支持拖拽、键盘微调与双击恢复默认宽度，并持久化宽度偏好
- **AND** 在专注分屏中选择一段对话、点击导轨新建对话、在新对话中切换工作空间或首条发送创建对话 MUST 保持左侧列表展开并更新右侧内容，原执行与草稿 MUST 不受影响
- **AND** 再次点击列表入口 MUST 收起左侧列表并留在专注模式，不得误收起整个对话面板；退出专注模式 MUST 回到当前对话视图
- **AND** 窗口窄到不足以并排展示时 MUST 自动在请求列表时局部浮出列表，保持列表和对话内容均无横向溢出

#### Scenario: 入口收敛不重复
- **WHEN** 用户在固定展开或专注模式查看对话或对话列表
- **THEN** 标题栏 MUST NOT 显示与导轨重复的列表或返回入口，导轨入口 MUST 能完成视图切换与收起专注列表栏
- **AND** 暂看状态标题栏 MUST 保留列表、返回与新建入口，使用它们 MUST NOT 固定布局

#### Scenario: 标题即重命名与全局新建
- **WHEN** 用户点击已创建对话的短标题，或在任意视图需要新建对话
- **THEN** 短标题点击 MUST 打开重命名而非工作空间弹层，工作空间与对话信息 MUST 改由底部所属工作空间名称查看
- **AND** 新建对话 MUST 由导轨（窄屏为全局顶栏）独立入口在对话、列表与专注视图均可用；固定与专注下列表与对话标题栏 MUST NOT 再提供新建按钮，暂看标题栏新建 MUST 保持不固定布局

### Requirement: 对话历史必须按统一对话组织

历史 MUST 以稳定的 Buildr 对话（Conversation）身份展示主题、时间、必要状态及可选任务（Task）信息，并支持打开、新建、搜索标题、用户消息与助手可见消息、重命名及从最近记录隐藏和恢复。搜索命中消息时 MUST 在条目中展示来自该消息的有界命中片段；工具日志、通知、交接和思考内容 MUST NOT 作为搜索命中依据。Codex、DSH、Qoder MUST 作为实际参与来源展示，MUST NOT 以厂家拆分同一对话或设置按厂家分类的主历史。隐藏 MUST 不删除历史或停止执行，仍有待回应或未知执行的对话 MUST 保持可发现。

#### Scenario: 多位参与者仍是一条历史

- **WHEN** 同一对话先后由 Codex、DSH 和 Qoder 参与
- **THEN** 历史 MUST 仍以同一标题和身份展示一个条目，参与来源可以辅助说明
- **AND** 打开、重命名或隐藏 MUST 不替换各家的原生会话（Session）绑定

#### Scenario: 隐藏记录中的待回应

- **WHEN** 已从最近记录隐藏的对话出现待回答、待授权或执行状态未知
- **THEN** 用户 MUST 仍能从全局待回应提示或统一历史准确找到它
- **AND** 恢复显示 MUST 保留原记录与任务（Task）关系，不创建替代对话

#### Scenario: 搜索命中消息并解释结果

- **WHEN** 用户在历史中搜索一个只出现在用户或助手消息中的关键词
- **THEN** 历史 MUST 返回对应对话，并在条目中显示该消息的有界片段
- **AND** 仅工具日志、通知、交接或思考内容包含关键词的对话 MUST NOT 出现在结果中

### Requirement: 任务必须准确创建或打开内部对话

内部对话入口 MUST 在加载、创建和加载动画退出后保持稳定可访问名称，加载状态 MUST 单独表达，MUST NOT 因装饰图标残留而丢失动作身份。

任务（Task）详情 MUST 单独展示内部对话数量和打开入口；没有内部对话时 MUST 创建关联该准确任务（Task）的对话，一个时 MUST 直接打开，多个时 MUST 先让用户选择。一个任务（Task）可以有多个内部对话；第一版一个内部对话 MUST 最多关联创建时选择的一个可选任务（Task）。旧外部原生会话（Session）关系、数量、接口和打开行为 MUST 保持独立；普通对话、新建内部对话及打开动作 MUST NOT 自动创建、激活或推进任务（Task）。

#### Scenario: 加载结束但装饰动画仍未退出
- **WHEN** 任务内部对话读取已完成且按钮可用，但加载图标的退出动画尚未移除
- **THEN** 按钮 MUST 仍以“打开对话”的稳定名称可发现和操作
- **AND** 当前真实加载状态 MUST 与装饰图标生命周期分离，不要求截图、固定等待或手动刷新才能恢复
#### Scenario: 任务尚无内部对话
- **WHEN** 用户点击没有内部对话的任务（Task）的打开对话入口
- **THEN** 系统 MUST 创建并打开关联准确工作空间（Workspace）与任务（Task）的内部对话
- **AND** 输入框 MUST 保持未发送状态，任务（Task）状态 MUST 不变

#### Scenario: 任务只有一段内部对话
- **WHEN** 用户打开具有一段内部对话的任务（Task）
- **THEN** 入口 MUST 直接打开该准确对话，不借用桌面焦点或其他任务（Task）的最近记录

#### Scenario: 任务存在多段内部对话
- **WHEN** 用户点击具有多段内部对话的任务（Task）的打开入口
- **THEN** 系统 MUST 展示可辨认的准确对话列表并按用户选择打开，MUST NOT 默认猜测最近一段
- **AND** 用户 MUST 可以明确另建任务（Task）对话，内部对话引用 MUST 不因新增参与者而重复

#### Scenario: 旧工作动作继续原职责
- **WHEN** 用户使用「交给 Agent」中的「用 Agent 开始」、继续工作或生成提交说明
- **THEN** 系统 MUST 保持目标交接与单次生成各自职责，提交说明 MUST 使用统一模型能力，MUST NOT 创建普通内部新对话

### Requirement: 账号界面必须表达独立配置与真实状态
账号界面 MUST 为 Codex、DSH、Qoder 各展示一套独立配置的接入状态，使用各家官方登录，并区分程序不可用、尚未登录、等待官方完成、检查中、可使用、登录过期和失败。界面 MUST 以实际检查结果更新，不以目录、凭据存在或登录页面已打开推断成功。第一版 MUST 不提供共享桌面配置切换、多账号池或通用自带密钥（BYOK）配置中心；断开 MUST 明确保留登录、配置及历史，不冒充退出账号或已停止执行。

#### Scenario: 完成登录后检查
- **WHEN** 用户发起官方登录并返回声明已完成
- **THEN** 界面 MUST 继续显示准确登录尝试及账号检查状态，收到真实检查结果后才显示可使用
- **AND** 取消、超时或失败 MUST 保留既有对话和配置，错误只影响相关接入

#### Scenario: 过期后恢复
- **WHEN** 某家账号过期且用户重新登录
- **THEN** 界面 MUST 保留原历史和绑定，检查通过后才允许继续该接入
- **AND** MUST NOT 自动创建替代会话（Session）或重发未知结果的指令

#### Scenario: 断开存在活动执行的接入
- **WHEN** 用户断开仍有未确认活动执行的接入
- **THEN** 对应对话 MUST 呈现执行状态待确认并保留历史与草稿，不能直接显示已停止
- **AND** 其他接入的对话及工作页面 MUST 保持可用

### Requirement: 输入与反馈必须按真实能力呈现并保留草稿
对话 MUST 支持文本、流式回复、基本工具进度、文件改动反馈和错误展示；必要图片输入及模型（Model）选项 MUST 按当前接入版本、账号和模型（Model）的真实能力显示，不支持时 MUST 在发送前明确说明。输入区 MUST 提供当前对话的默认权限与受支持的完全访问选择，说明其仅用于下一轮原生执行；选择本身 MUST NOT 发送、改变活动执行或自动回答业务问题。对话输入框发送 MUST 始终使用新轮发送入口，而不是根据running状态自动追加原轮。问题卡片提交 MUST 只回答准确原请求并继续原轮。独立新轮原生确认受理后 MUST 结束旧问题等待但不代表用户已回答或批准。未发送草稿、附件、权限与选择 MUST 按原有身份保留，响应未知 MUST 核对同一请求而不是重发。；只编辑的输入仍为草稿，不显示成已送达；同一浏览器标签页刷新时，在本机存储可用的情况下 MUST 按对话身份恢复文本草稿，不承诺跨标签页、跨浏览器或多人同步。存储不可用 MUST 明确说明恢复限制，不阻止当前输入。

#### Scenario: 权限选择不跨对话继承
- **WHEN** 用户在当前对话选择完全访问后切换执行方、刷新或新建另一段对话
- **THEN** 当前对话 MUST 保留明确选择或读回实际本轮模式，未创建的草稿选择 MUST 仅转移到其准确新建对话
- **AND** 另一段新对话 MUST 使用默认权限，MUST NOT 从共享的新建偏好继承完全访问
- **AND** 选择模式不受支持时 MUST 保留用户意图并明确阻止发送，不静默降级

#### Scenario: 执行中继续输入
- **WHEN** 对话正在执行或等待回答、授权，而用户主动发送图文
- **THEN** 系统 MUST 开启新轮并按真实接收结果展示；旧问题等待结束但未回答事实保留
- **AND** 普通补充 MUST 不隐含回答或批准，停止与当前请求回答仍可独立操作

#### Scenario: 刷新同一标签页
- **WHEN** 用户保留未发送文本后刷新同一浏览器标签页，且本机存储可用
- **THEN** 相同对话 MUST 恢复其文本草稿，MUST NOT 自动发送
- **AND** 其他对话草稿 MUST 不串入当前对话；已发送记录 MUST 从应用事实恢复，不能由草稿推定

#### Scenario: 不支持的图片或模型
- **WHEN** 用户选择图片或模型（Model），而当前接入不能使用它
- **THEN** 页面 MUST 在执行前明确不可用原因并保留其他输入，MUST NOT 悄悄丢弃图片或改用另一家执行

#### Scenario: DSH 模型选择范围
- **WHEN** 用户空闲时修改 DSH 模型（Model）
- **THEN** 界面 MUST 说明该选择还会更新此独立配置后续默认模型（Model），并显示真实生效结果
- **AND** 活动执行期间 MUST 不将下拉选择变化冒充本轮已切换

#### Scenario: 基本输入与反馈可操作
- **WHEN** 用户使用输入法、Enter、Shift+Enter 或键盘遍历对话控件
- **THEN** 输入法组合过程 MUST 不误发送，Enter 和换行行为 MUST 有明确说明，主要控件 MUST 有可访问名称及可见焦点
- **AND** 流式输出及展开工具反馈 MUST 保留用户当前阅读位置，不阻止停止或回应请求

#### Scenario: 发送入口始终一致
- **WHEN** 对话空闲或正在执行，用户编辑文字或添加图片
- **THEN** 输入框 MUST 始终提供发送按钮，有可发送文字或图片时可发，空内容时不可发，提交中的重复发送 MUST 被防止
- **AND** 停止 MUST 在固定的对话顶部独立提供，不替换或挤占发送按钮

### Requirement: 执行控制必须区分停止与未知状态
对话 MUST 明确显示执行中、等待补充信息、等待授权、正在停止、已确认停止、模型已中断但命令仍运行、执行状态待确认以及失败。停止、授权回复和问题回答 MUST 能在发送请求未结束时独立响应，并绑定产生请求的准确对话、执行和参与者。界面 MUST 根据真实反馈更新；时间经过、断开连接或前端关闭 MUST NOT 作为停止证明。原执行未结束或未知时 MUST 保留准确原控制，新指令 MUST 在同一可见对话开启新轮；只有原上下文安全结束才可以复用，否则使用隔离上下文，其他对话 MUST 不因此被阻断。

#### Scenario: 正常停止自动确认
- **WHEN** 用户停止本轮且系统收到模型与相关命令已结束的确认
- **THEN** 界面 MUST 自动显示已停止并恢复发送入口，保留历史、成果和草稿
- **AND** 用户 MUST 不被要求每次停止后再人工确认一次

#### Scenario: 模型中断但命令仍运行
- **WHEN** 模型已经中断但相关命令尚未退出
- **THEN** 界面 MUST 说明仍有命令运行并提供针对本轮剩余命令的停止操作
- **AND** 确认结束前 MUST 不显示已停止；新要求 MUST 与旧命令控制隔离，不重放未知操作

#### Scenario: 回应原生问题和授权
- **WHEN** 原生执行请求回答问题或允许具体动作
- **THEN** 页面 MUST 展示实际来源、所需信息或动作范围，提交回答或允许、拒绝到准确原请求
- **AND** 过期请求 MUST 明确显示并刷新，MUST NOT 将回应转给输入框选中的另一位执行者

### Requirement: 收起对话后必须能准确发现待回应
全局对话入口 MUST 显示当前应用配置域内待回答、待授权和必要执行未知状态的轻量提示；一段待回应时 MUST 直接定位准确对话，多段时 MUST 在统一历史中呈现可选择条目。提示 MUST 不自动打开面板、切换业务页面或创建通知中心；已隐藏记录中的必要事项 MUST 保持可发现。

#### Scenario: 单条待回应
- **WHEN** 对话面板收起后某段对话等待授权或回答，用户点击全局提示
- **THEN** 面板 MUST 打开该准确对话及待回应请求，保留原草稿与工作页面

#### Scenario: 多条待回应
- **WHEN** 多段对话需要用户回应或核对执行状态
- **THEN** 全局入口 MUST 显示必要数量，打开后 MUST 在统一历史优先呈现这些准确对话供选择
- **AND** 已处理事项 MUST 按真实状态消退，不以当前任务（Task）状态推测待回应

### Requirement: 对话必须显示保存的执行位置
对话 MUST 分别呈现保存的工作空间（Workspace）、准确起始目录（CWD）及可选任务（Task）；新对话 MUST 允许在首次发送前确认执行位置。工作空间（Workspace）归属 MUST 不被显示为文件权限边界；跨目录工作 MUST 沿用原生实际权限和相关目录规则，不因当前浏览页变化而静默改变执行位置。

#### Scenario: 起始目录位于另一个工作空间
- **WHEN** 对话归属 Buildr 工作空间（Workspace）但明确选择另一目录执行
- **THEN** 界面 MUST 分别显示归属和实际保存目录，不始终以 Buildr 名称代替路径或根据路径猜归属
- **AND** 原生实际权限或目录不可用时 MUST 明确反馈，MUST NOT 自动换到当前页面目录

#### Scenario: 查看业务页面不注入上下文
- **WHEN** 用户在对话旁打开任务（Task）、代码或文档
- **THEN** 页面浏览 MUST 不改变对话保存的目录，也不自动发送其内容
- **AND** 本版 MUST 只接收用户显式提供的文本、受支持图片和准确任务（Task）引用，不扩展为自动界面上下文或成果导航

### Requirement: 手动切换与恢复必须显示真实接续范围
同一对话 MUST 允许空闲时手动选择下一位智能体（Agent），选择本身 MUST 不发起执行；标题、身份、草稿、可选任务（Task）及已有消息来源 MUST 保持。发送前 MUST 可查看将交付的实际记录、来源及范围；换回已有参与者 MUST 恢复其准确原生会话（Session）并只补缺失的可见内容。容量不足 MUST 保留原历史和草稿，并允许继续原参与者或由用户明确提供可查看的精简接续说明，MUST NOT 静默截断或自动摘要。刷新或重连 MUST 先恢复已保存记录并观察原执行，MUST NOT 将恢复按钮当成重发未知指令。

#### Scenario: 选择下一位但尚未发送
- **WHEN** 用户将执行者从 Codex 改为 DSH
- **THEN** 界面 MUST 保持同一对话并展示准确接续预览，MUST NOT 立即发送或把仅选中的 DSH 记为实际参与者

#### Scenario: 换回原参与者
- **WHEN** DSH、Qoder 已参与后用户换回 Codex 并准备发送
- **THEN** 预览 MUST 标明恢复 Codex 原生上下文并只展示它尚未收到的可见记录，不能将整段历史重复交付伪装成恢复
- **AND** 每条已有消息 MUST 保留实际来源，不能随当前选择重标

#### Scenario: 接续内容超过容量
- **WHEN** 实际待交付内容超过目标执行方容量
- **THEN** 界面 MUST 阻止本次发送并保留历史、草稿，明确提供继续原参与者或编写精简接续说明的选择
- **AND** 用户确认的说明 MUST 可查看并保留准确来源，后续参与者接续时仍可获取，MUST NOT 修改或删除原历史

#### Scenario: 刷新和失联后恢复
- **WHEN** 页面刷新、重连或后端重启后无法确认原执行结果
- **THEN** 界面 MUST 保留已恢复的历史、草稿与准确参与身份，显示待确认并允许重新观察原执行
- **AND** 观察到命令仍活动时 MUST 继续呈现活动状态，不能自动重发、换家或报告已停止

#### Scenario: 对话入口收拢且待回应可达
- **WHEN** 用户在桌面收起、暂看或固定展开对话
- **THEN** 顶部 MUST NOT 重复显示对话按钮；侧边图标或面板控制 MUST 保持当前对话开合
- **AND** 待回应提示 MUST 随侧边或标题栏保留，点击才显式定位待回应对话，普通开合 MUST NOT 自动换到其他对话
- **AND** 窄屏侧边隐藏时 MUST 保留顶部入口及待回应提示，移动后的显式待回应入口 MUST 保持键盘焦点可达

### Requirement: 顶部页面固定与个人顺序
Buildr Web MUST 允许用户在顶部页面页签左侧固定或取消固定功能。未固定时操作 MUST 在鼠标悬停或键盘聚焦时可发现；固定后 MUST 保留轻量可辨认标识，并继续显示页面名称和关闭入口。键盘及触屏 MUST 能执行相同操作，固定状态与操作目的 MUST 有可访问名称。固定与取消固定 MUST NOT 自动激活或关闭页面。 有尚未得到服务确认的固定页签修改时，界面 MUST 持续提示正在保存。

所有打开的固定页面 MUST 位于普通页面之前，新固定项 MUST 追加到固定区末尾，取消固定 MUST 将该项放到普通区首位。用户 MUST 能通过拖动和既有键盘排序方式调整各区内部顺序；跨区拖动或排序 MUST NOT 隐式改变固定状态。

固定身份、顺序及固定页的恢复状态 MUST 按 Buildr 本机实例、现有用户身份边界和工作空间保存。临时打开的页面、任意 URL 和工作台临时筛选 MUST NOT 写入该偏好。关闭固定页面 MUST 保留其固定偏好，手动重新打开时 MUST 按保存顺序回到固定区；刷新后 MUST 继续支持现有临时页恢复。偏好 MUST 独立于端口、网页来源、Cindy 安装票据和 guest 生命周期。

#### Scenario: 固定与取消固定
- **WHEN** 用户悬停或聚焦普通页面左侧并执行固定
- **THEN** 该项 MUST 移到固定区末尾且标识可见，其他固定项和普通项的相对顺序 MUST 保留，当前激活页面 MUST 不变
- **AND** 用户取消固定后该项 MUST 进入普通区首位，页面仍保持打开，激活页面 MUST 不变

#### Scenario: 固定区内排序与边界
- **WHEN** 用户拖动固定项或使用键盘调整其顺序
- **THEN** 系统 MUST 保存固定区内的新顺序，普通区相对顺序 MUST 不变
- **AND** 固定项越过普通区边界 MUST 停留在固定区末端，普通项越过固定区边界 MUST 停留在普通区首端，MUST NOT 隐式固定或取消固定

#### Scenario: 关闭重开与刷新恢复
- **WHEN** 用户关闭一个固定页面、继续浏览，随后从原入口重新打开该页面
- **THEN** 该页面 MUST 恢复固定状态及其相对其他固定项的保存位置
- **AND** 用户刷新、重开 Cindy 插件或重启 Buildr 或 Cindy 后，再次进入同一本机实例、身份和工作空间时 MUST 恢复已打开的固定页及保存顺序，明确关闭的固定页 MUST 保持关闭

#### Scenario: 偏好隔离与损坏恢复
- **WHEN** 用户切换工作空间（Workspace）或本机偏好内容损坏、包含重复或无效页面、存储不可用
- **THEN** 不同工作空间（Workspace）MUST 保持各自偏好，只有当前范围内仍可解析的页面身份参与恢复
- **AND** 异常内容 MUST NOT 阻止正常打开、关闭或浏览页面；旧的未含固定信息的打开列表 MUST 能继续恢复

#### Scenario: 页面与对象能力边界
- **WHEN** 用户固定顶部页面并切换右屏对象
- **THEN** 固定能力 MUST 仅影响顶部页面，右屏对象 MUST 继续遵循自身激活置首规则，页面固定顺序及打开状态 MUST 不变

#### Scenario: 迁移旧浏览器固定项
- **WHEN** Buildr 读取到当前范围内已有的旧浏览器固定页及顺序
- **THEN** 可验证的固定项 MUST 安全迁入本机偏好；较旧的其他窗口快照 MUST NOT 覆盖已保存偏好，或恢复已持久取消的固定项

### Requirement: 对话必须固定当前输入与准确执行名称

只有当前执行状态为 `running` 且属于该次执行最后一段的用户输入及助手名称行 MUST 在阅读其后内容时固定于滚动区域顶部，不覆盖其他历史或造成整页跳动。执行结束、停止、失败、待回应、状态未知或阅读其他历史段时 MUST 恢复自然滚动排版，不保留悬浮边框、阴影或空白占位。名称 MUST 来自该段实际智能体（Agent）与模型（Model），不能被草稿选择或后续执行重标。长用户输入 MUST 默认收起，点击展开后在固定的有界高度内滚动阅读，并可再次收起；图片与完整原文 MUST 保留。正常执行 MUST 只在准确名称后显示呼吸灯与基于真实开始时间的持续时长，刷新不重新起算；失败、待回应、停止中、活动工具及未知状态 MUST 继续明确表达，不能被普通动画冒充。

#### Scenario: 滚动长执行历史
- **WHEN** 用户滚动阅读当前实际运行段之后的长过程
- **THEN** 对应用户输入和准确名称行 MUST 保持在内容顶部，其他历史段 MUST 自然滚动且不固定
- **AND** 加载更早记录及实时追加 MUST 保持原阅读位置

#### Scenario: 长输入展开和收起
- **WHEN** 用户输入超过默认显示高度并点击展开
- **THEN** 完整内容 MUST 可在固定高度内滚动，名称行与对话正文 MUST 仍可见，点击收起 MUST 恢复紧凑显示

#### Scenario: 名称与持续时间
- **WHEN** 同一对话出现不同模型的历史回复，当前执行仍在运行
- **THEN** 各名称行 MUST 保留实际模型，呼吸灯与时间 MUST 紧随准确的当前执行名称，不在输入框上方重复显示运行状态

#### Scenario: 固定区域的可见边界
- **WHEN** 用户阅读滚动到当前实际运行段的固定上下文下方
- **THEN** 固定区域 MUST 具有实体背景与清晰的底边界及轻阴影，正文不得透出；不得用整块外框嵌套用户气泡，名称不得采用默认链接下划线

#### Scenario: 定位当前输入与助手内容
- **WHEN** 用户点击定位用户输入或助手内容的入口
- **THEN** 系统 MUST 定位对应段落，仅移动当前对话的内部滚动区，不切换对话、触发发送或移动外部页面
- **AND** 入口 MUST 提供明确的可访问名称与键盘操作，助手最终答复存在时 MUST 优先定位该答复，只有固定区域实际存在时才预留其高度

#### Scenario: 长处理过程就近收起
- **WHEN** 用户展开已完成的长处理过程并滚动阅读
- **THEN** 该段名称行及展开过程底部 MUST 均提供直接收起入口，收起后 MUST 保留当前段落的可理解阅读位置；已完成段的名称行不得因展开而恢复悬浮

#### Scenario: 运行转为终态
- **WHEN** 当前执行完成、失败或停止
- **THEN** 固定区域 MUST 立即恢复普通聊天排版，用户图文、准确名称、答复及过程摘要 MUST 保留，不留下卡片或固定占位

### Requirement: Buildr Web 复制操作必须使用统一图标切换反馈

Buildr Web 中提供复制动作的入口 MUST 使用同一复制按钮。复制成功后图标 MUST 立即变为已复制标识并不可再次点击，3 秒后 MUST 恢复为复制图标并可再次点击；复制失败 MUST 保留复制图标并说明需要手动复制，MUST NOT 显示为已复制。带文字的复制入口 MUST 保留原有文字，由图标独立表达复制状态；MUST NOT 以重复的成功提示替代图标状态。

#### Scenario: 连续点击复制
- **WHEN** 用户点击复制并成功，随后在 3 秒内再次尝试点击
- **THEN** 第二次点击 MUST NOT 再次写入剪贴板，图标 MUST 保持已复制状态
- **AND** 3 秒后图标 MUST 恢复为复制图标并重新可点击

#### Scenario: 复制失败
- **WHEN** 浏览器拒绝写入剪贴板或复制命令失败
- **THEN** 界面 MUST 显示复制失败与手动复制的说明，图标 MUST 保持为可点击的复制图标

### Requirement: 重启观察与恢复必须反映已知事实

页面重启 MUST 对请求、响应正文及整体观察设置真实有界等待，并能取消已离开的观察。观察超时只表示原地址恢复尚未确认，MUST NOT 断言服务仍在重启或已经停止。已确认失败时 MUST 展示真实原因并提供实际重新发起动作；继续等待 MUST 只重新观察且明确其作用。提示 MUST 说明网页重启不会强制停止独立智能体执行后台，不得笼统声称其执行全部取消。

#### Scenario: 原实例报告失败
- **WHEN** 页面读取到本次重启已确认失败且原服务仍可访问
- **THEN** 页面 MUST 显示原因并允许真正再次请求重启

#### Scenario: 原地址不可达或请求挂起
- **WHEN** 原地址不可达、首页请求或响应正文挂起，或者总预算到期
- **THEN** 页面 MUST 有界退出等待，明确尚未确认恢复，并提供继续连接与重新打开应用的可执行恢复指引

#### Scenario: 页面恢复完成
- **WHEN** 原地址返回新页面会话身份
- **THEN** 页面 MUST 刷新使用新页面，并保持软件更新流程已有完成依据

### Requirement: 共享阅读器保留常见文档语法结构与安全边界

共享阅读器 MUST 支持常见 Markdown 标题、段落、引用、嵌套有序与无序列表、强调、行内代码、参考式链接、反引号及波浪线围栏、缩进代码，以及 GFM 表格、任务列表、删除线和无属性 `<br>` 换行标签（`<br>`、`<br/>`、`<br />` 及其大小写或合法空白变体）。代码内容 MUST 保留换行与相对缩进。相对文件、任务和图片访问 MUST 沿用原来源与授权约束；除无属性 `<br>` 换行标签渲染为真实 `<br>` 元素外，其余原始 HTML（含带属性 `<br>`、闭合标签 `</br>` 及其他标签）MUST 作为文字显示，危险链接 MUST NOT 成为可执行目的地。本能力不承诺任意扩展语法或原始 HTML 执行。

#### Scenario: 文档混合常见表达
- **WHEN** 作者使用引用内列表、嵌套强调、参考式链接、删除线、对齐表格或缩进代码
- **THEN** 阅读器 MUST 展示对应结构，不把代码合并为段落，不让转义的表格分隔符产生额外列

#### Scenario: 表格与正文使用无属性 br 换行
- **WHEN** 作者在表格单元格、段落、列表、引用、标题、强调文本或独立成行位置使用无属性 `<br>` 换行标签（如 `<br>`、`<br/>`、`<br />`、`<BR>`）
- **THEN** 阅读器 MUST 将每个无属性 `<br>` 渲染为真实换行元素，不在页面显示 `<br` 字面量，并保持同标题锚点计数与图片替代文本一致

#### Scenario: 文档包含架构文本
- **WHEN** 架构文本位于任一种合法围栏中
- **THEN** 阅读器 MUST 保留换行、空行、树状连线和相对缩进，并允许复制代码内容

#### Scenario: 保持宿主链接与锚点行为
- **WHEN** 读取含参考式相对链接、带空格目的地、重复标题与代码内部伪标题的文档
- **THEN** 阅读器 MUST 将安全相对目的地交给原宿主处理，并按真实显示标题保持稳定锚点与重复序号

#### Scenario: 作者内容不扩大执行权限
- **WHEN** 文档包含带属性 `<br>`、闭合标签 `</br>`、其余原始 HTML、编码或普通危险链接、未经允许的图片、未闭合 Mermaid，或位于代码块、行内代码、反斜杠转义与 HTML 实体中的 `<br>`
- **THEN** 阅读器 MUST 保持安全文本或既有失败提示，不把安全边界外的 `<br>` 渲染为换行元素、不执行 HTML、不启用危险链接、不绕过图片来源检查、不绘制未闭合图示

### Requirement: 任务列表采用标题优先的简洁展示

任务列表 MUST 保留任务标题与必要状态，MUST NOT 展示目标摘要或目标悬停浮窗；任务详情 MUST 仍可查看完整目标。

#### Scenario: 浏览与打开任务
- **WHEN** 用户浏览列表、悬停任务标题并打开详情
- **THEN** 列表 MUST 不弹出目标浮窗或展示目标摘要，详情 MUST 保留完整目标

### Requirement: 新轮接续必须保留原执行工作并固定归属
Agent Service MUST 统一轮次与问题接续语义，Adapter MUST 只映射其原生能力。Adapter支持纯问题等待释放时 MAY 在同一原生会话接续；否则Service MUST 在独立上下文调度新轮。新指令 MUST NOT 终止旧轮活动工具或后台任务，MUST NOT 在执行途中改写run或条目的参与者归属。独立新轮未原生受理时 MUST 保留旧卡片和执行。同会话已释放等待而新轮启动失败时 MUST 如实保留不可回滚事实与新指令，不补造回答或重放旧操作。

#### Scenario: 独立新轮启动失败
- **WHEN** 新轮因模型、网络或配额失败而未原生受理
- **THEN** 原问题及执行 MUST 保持，不因本地submit成功而关闭

#### Scenario: 工具执行期间提出新要求
- **WHEN** 旧轮有活动工具或后台任务，用户发送新要求
- **THEN** 新轮 MUST 独立接续，旧工具继续保留准确控制和结果；MUST NOT 调用整轮停止以清理问题

#### Scenario: 适配器不支持纯问题释放
- **WHEN** 原生没有可用的纯问题释放能力
- **THEN** Service MUST 在独立新轮受理后核对旧轮真实等待与活动工具，再安全释放等待或保留原控制，MUST NOT 改写新轮归属或重复停止

### Requirement: 独立执行服务可以显式安全重启
Buildr Web MUST 提供独立的Agent执行服务重启入口，说明与Web重启的范围差异。请求 MUST 绑定已观察generation，按准确配置核对全部活跃后台；存在正在执行的工作或待处理事项 MUST 拒绝重启并显示具体提示。空闲时 MUST 请求正常退出并核对准确确认后启动及连接新后台，只有新代次就绪才报告完成。对话、账号及未知操作结果 MUST 保留，MUST NOT 重放历史指令或工具。过期身份、连接超时与部分退出 MUST 如实报告，不冒称成功。

#### Scenario: 空闲后台重启
- **WHEN** 用户确认重启已观察的空闲执行服务
- **THEN** 系统确认旧后台退出并连接新代次，保留对话与账号

#### Scenario: 执行期间拒绝重启
- **WHEN** 任一活跃后台仍有工作或待处理事项
- **THEN** 系统拒绝重启并保留当前执行，提示处理后重试

#### Scenario: 过期观察或退出失败
- **WHEN** 已观察代次改变或准确退出尚未确认
- **THEN** 系统报告具体失败并保留记录，不重放未知操作

### Requirement: Web重启必须排空持续连接后完成交接
Web重启 MUST 停止接收新请求并有界排空已有HTTP连接，持续事件流和长轮询 MUST NOT 永久阻止旧实例退出。已调度写入 MUST 继续完成并保留真实结果，MUST NOT 因客户端断开重放。新实例 MUST 在旧实例准确释放后接管同一地址。

#### Scenario: 存在持续连接
- **WHEN** 用户重启Web且仍存在事件流或未结束的HTTP连接
- **THEN** 系统在有界排空后断开残余连接、完成资源退出并让后继接管地址

### Requirement: 按活动与可见性调整后台观察

Web SHALL 在确认无执行、待回应与未知执行时将活动摘要间隔调整为三十秒，有活动、首次未知或读取失败时五秒。服务状态稳定时 SHALL 三十秒，启动中或读取失败时五秒。隐藏页面 SHALL 暂停普通轮询，恢复可见 SHALL 及时核对；本机动作和手动刷新 SHALL 保持及时读取。自动刷新 SHALL 合并在途请求及短期焦点，MUST NOT 停止执行、清除未知或重放输入。

#### Scenario: 活动切换

- **WHEN** 可见页面本机开始执行或启动服务
- **THEN** SHALL 及时核对，观察到活动后快刷新，结束后降频

#### Scenario: 隐藏恢复

- **WHEN** 页面隐藏后恢复可见
- **THEN** SHALL 隐藏期间暂停普通轮询，恢复核对且不堆积请求

#### Scenario: 待查看正文确认后同步列表与统计

- **WHEN** 用户实际看到待查看正文，服务端确认查看成功
- **THEN** 页面 SHALL 立即核对列表状态、排序和聚合统计，不等待普通轮询；确认前在途读取 SHALL NOT 覆盖新状态
- **AND** 执行中的普通流式版本查看确认 SHALL NOT 逐片段触发全局摘要

#### Scenario: 本地只读观察不等待无关宿主回调注册

- **WHEN** 执行后台已连接，页面读取列表或待回应摘要而宿主回调注册暂时变慢
- **THEN** 本地只读观察 SHALL 直接读取当前执行记录，不因无关注册的三秒超时返回内部错误
- **AND** 需要宿主能力的操作 SHALL 保留注册前置核对，失败时明确未发送且 MUST NOT 重放业务操作

### Requirement: 低频版本感知保留更新作业观察

Web SHALL 将普通版本感知和更新状态补偿调整为十分钟，隐藏暂停，过期恢复及时补读，手动检查立即读取。准备与应用中的更新作业 SHALL 保留原有一至两秒观察及重启恢复，MUST NOT 等待普通补偿周期。

#### Scenario: 稳定版本

- **WHEN** 最近十分钟已有版本感知且无更新作业
- **THEN** SHALL 不因短期聚焦重复检查，手动检查仍立即生效

#### Scenario: 更新进行中

- **WHEN** 更新作业准备或应用中
- **THEN** SHALL 继续快速观察作业及接管

### Requirement: 全局入口名称反映页面职责
独立 Buildr MUST 用「智能体」、「工作台」与「工作空间」分别表示对话模式、任务总览和工程资源。Cindy 嵌入 MUST 只提供「工作台」入口和工作空间导航。任务总览的用户可见入口与标题 MUST 使用「工作台」，并继续支持 `/development-workbench`、稳定任务链接及既有插件深链接。智能体模式刷新 MUST 恢复对话列表的展开或隐藏状态，「对话」标题 MUST 比「隐藏与归档」操作更醒目。

#### Scenario: 在独立与嵌入入口导航
- **WHEN** 用户打开独立 Buildr 或 Cindy 中的 Buildr 插件
- **THEN** 独立页面 MUST 以清晰可访问的名称提供三个入口；嵌入页面 MUST 以「工作台」标识任务总览，并提供工作空间导航

#### Scenario: 刷新智能体页面
- **WHEN** 用户展开或隐藏对话列表后刷新同一页面
- **THEN** 展开的列表仍展开，隐藏的列表仍隐藏，窄屏沿用单栏显示

### Requirement: 临时断连恢复
两个网页 SHALL 对临时断连的安全读取退避恢复，取消和主动退出终止观察，业务拒绝立即反馈，诊断不得记录请求内容或令牌。

#### Scenario: 短暂服务切换
- **WHEN** 读取收到退出响应、空网关错误或连接中断
- **THEN** 保留原内容，持续 30 秒后才提示重连，恢复后更新数据并清除提示

#### Scenario: 提交结果不明
- **WHEN** 普通消息或附件提交丢失回执
- **THEN** 按原身份核对，未确认时保留输入，不以断连为由重放写操作或控制指令

### Requirement: 同页刷新恢复当前视图
Buildr Web MUST 区分当前页面恢复与主动导航。刷新当前页面 MUST 保留用户选中的模式、对话列表开合、工具区布局、目录筛选和任务阅读节点。后台页面 MUST NOT 通过自动跳转覆盖当前视图。

#### Scenario: 目录进入智能体后重新载入
- **WHEN** 用户在全部工作空间切换到智能体并调整列表，然后刷新或在原标签重新载入当前地址
- **THEN** 智能体和列表开合保持原样，主动打开无智能体标记的目录仍显示工作空间

#### Scenario: 刷新当前任务
- **WHEN** 用户切换任务阅读节点后刷新
- **THEN** 恢复相同工作空间、任务和页面的阅读选择，不应用到其他任务或新打开的任务说明

### Requirement: 桌面单层导航与智能体常驻对话
独立 Buildr MUST 在 macOS 窗口控制按钮右侧提供侧栏开合按钮，保留窗口拖动空白和非拖动操作区。智能体模式在同一顶部高度组织左侧导航、中间对话标题及按需出现的右侧工作标签，不重复产品模式栏。展开的左侧 MUST 按模式、新聊天、工作空间、助手和对话组织入口，底部额度在左、设置在右。折叠 MUST 采用约 52px 固定竖栏，上部新聊天、中部助手、底部额度和设置，MUST NOT 横排在窗口顶部；新聊天在两种状态使用同一约 18px 的方框铅笔及至少 36px 的点击区，展开显示文字。单个助手也保留，使用前两个字（不足时按原名）、全名提示、选中态和独立消息提醒。助手多时仅助手区滚动，不得影响标题位置。

#### Scenario: 列表开合不改变当前线程
- **WHEN** 用户在普通对话、助手主聊或深度讨论中开合列表
- **THEN** 主区 MUST 始终存在，保持原对话、草稿和执行；不足以并排时列表只局部覆盖主区

#### Scenario: 快捷导航
- **WHEN** 用户从折叠侧栏选择助手或新聊天
- **THEN** 助手入口 MUST 可辨识全名并进入对应助手；新聊天 MUST 进入普通对话草稿，不自动发送

#### Scenario: 折叠时暂看和点击展开
- **WHEN** 用户悬停侧栏开关或快捷入口
- **THEN** MUST 只提供轻量提示，不展开导航、不移动对话标题或隐藏快捷入口
- **AND** 点击开关 MUST 能并排展开或收起，折叠顶部与对话同底色，保留开关的非拖动区域
- **AND** 可用宽度不足时 MUST 仅在主动点击后覆盖展开，选择后收回并保持原宽屏偏好

#### Scenario: 对话列表悬停和滚动
- **WHEN** 用户在展开的左栏悬停对话横栏并滚动长对话列表
- **THEN** 「对话」文字 MUST 与横栏背景一致，横栏开合、搜索与归档 MUST 仍可分别操作；普通对话列表 MUST 隐藏滚动条并保持可滚动、可加载更多

#### Scenario: 切换模式不混用搜索
- **WHEN** 用户保留工作页签切入智能体再返回工作台
- **THEN** 工程搜索及快捷键 MUST 仅随工作台恢复，普通对话和助手任务搜索 MUST 仍由各自入口独立操作

#### Scenario: 导航与工作区连续伸缩
- **WHEN** 用户在宽屏下点击侧栏开关或中途反向操作
- **THEN** 主对话与可见工作区 MUST 随左栏连续分配可用宽度，不得先跳至目标再修正；减弱动态效果时直接切换，拖动实时生效
- **AND** 展开时左栏分隔手柄 MUST 贯穿智能体左栏，主聊标题下不另画横线，折叠竖栏与左上角同底色
- **AND** 对话横栏 MUST 提供整行点击反馈和开合提示，助手与对话箭头比例与模式入口协调；隐藏与归档图标 MUST 可辨识且可返回最近，行内操作不触发额外开合

#### Scenario: 设置和额度直切
- **WHEN** 用户从产品侧栏进入设置或额度后返回
- **THEN** 桌面设置分类栏 MUST 采用外部展开时的有效宽度，包括从折叠状态进入和手动调宽后进入；窄屏允许改用紧凑布局
- **AND** 右侧 MUST 直接整页替换，返回时直接恢复原导航状态、当前对话、草稿、工作标签和分栏比例，不经过中间布局

### Requirement: 智能体对话右栏管理工作标签
Buildr Web 的智能体共享右栏 MUST 在对话操作末尾提供开合入口，区分当前标签、新建和收起面板，不再提供放大还原，保留对话及分栏比例，不改变独立工作台。

#### Scenario: 管理标签与面板
- **WHEN** 用户新建标签、打开已有模块、关闭当前模块或收起面板
- **THEN** 新标签有独立选中态，已有模块复用，关闭当前模块优先选择相邻可用模块，面板收起不清空模块

#### Scenario: 从新标签打开工作内容
- **WHEN** 用户选择快捷卡片、搜索工作空间文件或输入完整 HTTP(S) 地址
- **THEN** 复用开发、文件和源代码管理入口，只检索匹配的工作空间，在资源管理器打开文件，外部地址经用户操作打开

#### Scenario: 常驻标签与恢复
- **WHEN** 助手目标与任务可用时打开智能体右栏
- **THEN** 左侧目标和任务不可关闭，保留任务提醒；常驻与工作标签各用紧凑固定宽度，共用浅色栏和白色圆角主题字选中态，加号紧随标签，面板操作靠右
- **AND** 优先恢复有效工作现场，无现场和工作标签时展示目标；关闭最后一个当前工作标签回到目标，关闭后台标签不打断任务，仅主动新建才进入新标签页

#### Scenario: 助手入口与模型摘要
- **WHEN** 用户查看助手深度讨论入口及主聊、讨论或任务输入框
- **THEN** 讨论图形区别于引用，折叠摘要 MUST 显示已选模型名和当前可用的推理强度，加速档在名称左侧显示闪电，展开仍可选择来源及可用推理强度
- **AND** 空框按场景展示简短、浅于输入正文的可读提示，等待授权与执行追加保留操作说明

### Requirement: 统一对话输入区
普通对话和助手任务 SHALL 共用底部缓存命中率与上下文用量入口，分别以数据库图标、进度环及文字百分比展示，点击查看详情；缺报不当作零，仅窗口接近满载才警示。普通对话 SHALL 与助手主聊共用默认提示和浅色样式，保留特殊状态提示。

#### Scenario: 核对实际 Harness
- **WHEN** 用户在任一对话输入框选择模型或切换 Harness
- **THEN** 输入框的折叠摘要 MUST 省略来源与 Harness 名称，选择器内当前摘要和选中模型行同时显示实际选中的 Harness，其他行不冒充选中

#### Scenario: 收起时核对推理强度
- **WHEN** 用户在普通对话、子对话、助手主聊、深度讨论或任务输入框中恢复选择、切换模型或调整推理强度
- **THEN** 无需展开或悬停，模型名右侧 MUST 显示与选择器当前档位一致的强度名称，包括继承的有效默认值
- **AND** 模型未提供可调强度时 MUST NOT 显示强度标签；显示摘要不改变配置或执行选择

#### Scenario: 对话输入框的加速档位
- **WHEN** 普通对话、助手任务、主聊或深度讨论使用支持切换档位的模型，用户选择或恢复加速档（包括默认快速档）
- **THEN** 输入框 MUST 在模型名左侧显示闪电，面板闪电按钮为选中状态，发送使用对应档位
- **AND** 切回标准档时标记消失，按钮取消选中，发送使用标准档；无可切换档位时不显示加速标记

#### Scenario: 共享单行底栏
- **WHEN** 用户在助手主聊、任务或普通对话中输入
- **THEN** 助手主聊缓存命中率靠左、中间留空，其他对话统计相对输入框居中并保留工作空间和关联入口；右侧显示「Enter 发送 · Shift+Enter 换行」，空间不足时优先隐藏快捷键并保持单行

### Requirement: 工作空间助手默认推进目标
工作空间设置 MUST 提供助手页，展示内置基础要求与待交付边界，只允许编辑一个工作空间补充要求。按已登记空间身份与观察版本独立保存，留空或未配置只继承基础要求，不覆盖工程元数据。

#### Scenario: 保存和清空
- **WHEN** 用户保存补充要求、重开该空间设置或清空后保存
- **THEN** 同空间助手使用保存的补充和基础要求，清空后仍显示并采用基础要求，其他空间不变

#### Scenario: 设置发生并发变更
- **WHEN** 使用旧版本保存或切换到另一工作空间后旧请求才返回
- **THEN** 不静默覆盖更新或混用不同空间的草稿和结果；冲突时可核对最新内容

#### Scenario: 查看默认推进终点并编辑补充
- **WHEN** 打开工作空间设置的助手页
- **THEN** 页面 MUST 说明在授权内完成并核实本轮要求后停止自主推进，进入待交付，不代表验收，默认不部署、发布或上线
- **AND** 补充要求 MUST 提供可阅读多行内容的编辑区，短窗口仍能滚动编辑、取消和保存；展示变化不改变实际推进规则

### Requirement: 主聊任务问题与决策留存
主聊 MUST 在输入框上方停靠展示执行任务问题的轻量卡片，替代该场景的右侧全高抽屉，不抢焦点、不打断历史阅读或普通消息输入。任务入口与主聊标题栏 MUST 展示待回答数量并可展开定位对应问题。

#### Scenario: 用户主动答复
- **WHEN** 一个执行任务发起待回答问题且用户查看主聊停靠区
- **THEN** 背景说明默认折叠且按问题记忆展开状态；卡片支持收起为单行提示条并保留待回答数量与已暂存答题进度；多道问题支持上一题、下一题与按题号直跳，点击选项不自动跳题，全部答完后才启用统一「确认提交」

#### Scenario: 多任务单卡切换与草稿保留
- **WHEN** 多个任务同时存在待回答问题
- **THEN** 停靠区只展开一张卡片，顶部标签显示待回答数量与各任务答题进度；切换任务时分别保留已选草稿、自定义输入、背景折叠态与当前题号

#### Scenario: 回执与撤回
- **WHEN** 用户点击确认提交或任一入口收到已接受的回答回执，或请求结束
- **THEN** 等待回执期间禁用提交并提示等待回执，防止重复提交；确认回执到达后移除停靠卡片并在主聊最末尾追加一条简短的合并问答气泡，刷新可见且不产生未读提醒，不宣称任务完成；失效单独标识，明确失败保留草稿允许重试，未知待确认不重发
