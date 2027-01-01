# 双产品代码地图

范围：Harness 执行与目录级工作环境，Development 工程应用及网页组合。产品解释见[边界说明](../docs/architecture/harness-products.md)。本地图按源码职责定位，不替代运行或发行验收。

| 代码位置 | 所属产品与责任 |
| --- | --- |
| `services/buildr-harness/src/application/` | Harness 对话和执行用例；不拥有工程任务状态 |
| `services/buildr-harness/src/executors/` | 原生执行适配与程序管理 |
| `services/buildr-harness/src/model-access/` | 模型来源及独立账号接入 |
| `services/buildr-harness/src/process/` | 后台连接、准确执行归属、代次、独立网页及认证 |
| `services/buildr-harness/src/process/directory-picker.ts` | 服务所在电脑的图形目录选择，固定系统参数、有限超时；选择或取消本身不登记目录 |
| `services/buildr-harness/src/interfaces/http/` | 唯一通用 HTTP/OpenAPI 实现 |
| `services/buildr-harness/src/cli.ts`、`src/*launcher*.ts` | 独立 CLI 和本机启动器 |
| `services/buildr-harness/src/web-resource.ts` | 安装后完整网页资源的公共定位，不启动后台 |
| `services/buildr-harness/tools/` | 核心构建、运行包物化、本机制包及准确发行证据 |
| `services/buildr-harness-web/src/HarnessApp.tsx` | 独立完整网页装配、目录起点及兼容窗口协议 |
| `services/buildr-harness-web/src/features/agent-conversations/` | 唯一对话页面、设置、输入附件、状态及控制 |
| `services/buildr-harness-web/src/conversation.ts`、`integration/` | 完整对话公开入口、原 Provider 装配及有限宿主接口；可选工作上下文、对象打开与布局请求，不管理任务业务 |
| `services/buildr-harness-web/src/directory-files.tsx`、`engineering-files.ts` | 显式文件能力接口及兼容窗口适配；独立网页提供读取预览，Development 装配接现有工程文件操作 |
| `services/buildr-web/src/features/harness-ui/` | Development 的工程范围、同页完整对话装配、任务关联、工程参与与文件/对象打开适配 |
| `services/buildr/src/modules/agent-service/module.ts` | Development 工程范围权威和公共核心连接装配 |
| `services/buildr/src/web/http/router.ts` | Development 认证、工程路由及 `/harness/` 网页托管 |

## 助手与目标工作台

[助手的协作方式](../docs/flows/development-bot-handoff.md)由网页宿主组合，不属于独立 Harness 的工程任务管理。以下路径相对产品根。

- **组合入口**
  - [工作模式和工作区](../../services/buildr-web/src/app/DevelopmentHarnessShell.tsx)在顶栏下排列同一对话和工程页。[模块定位](../../services/buildr-web/src/app/work-area.ts)按实际空间和路由恢复页面；[助手接入](../../services/buildr-web/src/app/AssistantWorkArea.ts)只提供显示位置和切换动作，不拥有任务或执行权限。
  - [实例切换](../../services/buildr-web/src/features/workbench/assistant/BotPicker.tsx)将客户端和存储键绑定到当前实例。V2 的[独立请求入口](../../services/buildr/src/modules/workbench/interfaces/bot-instances.ts)按[实例目录](../../services/buildr/src/modules/workbench/application/bot-instances.ts)解析工作台和助手，不读取原助手数据。[事件调度](../../services/buildr/src/modules/workbench/application/bot-v2.ts)按答复和决策分别消费，复用下述业务校验；[受限会话](../../services/buildr-harness/src/application/restricted-sessions.ts)按接入能力绑定无工具网关。
  - [助手页面](../../services/buildr-web/src/features/workbench/assistant/AssistantSurface.tsx)：主聊、截图、两项模型设置及原问题；[主聊卡片](../../services/buildr-web/src/features/workbench/assistant/assistant-view-state.ts)按执行身份去重，随原问题展示目标、分工及同轮公开决策说明，不另发长期通知；通过 [Harness 宿主接口](../../services/buildr-harness-web/src/integration/ConversationHost.tsx) 固定入口，从[会话组件公开入口](../../services/buildr-harness-web/src/conversation.ts)复用选模器。
  - [目标面板](../../services/buildr-web/src/features/workbench/assistant/GoalPanel.tsx)和[工程证据](../../services/buildr-web/src/features/workbench/assistant/EngineeringEvidence.tsx)：复用[原开发工作台](../../services/buildr-web/src/features/workbench/pages/DevelopmentWorkbenchPage.tsx)的筛选、编辑、决策和验收，在总览、任务、资料、进展中呈现真实记录。
  - [讨论入口](../../services/buildr-web/src/features/workbench/assistant/DiscussionDialog.tsx)：区分新建、继续、在主聊提问和交办。助手页面管理聚焦与返回，目标面板和任务列表按记录显示「深度讨论」。
- **工作台应用**
  - [工作台接口](../../services/buildr/src/modules/workbench/interfaces/development-workbench.ts)和[调度入口](../../services/buildr/src/modules/workbench/application/assistant.ts)：校验网页读写权限，收件并按原身份控制执行。[任务归属](../../services/buildr/src/modules/workbench/application/assistant-routing.ts)根据原任务、资料、要求和目标关联核对每项去向，不使用页面筛选。
  - [消息和执行记录](../../services/buildr/src/modules/workbench/persistence/assistant-store.ts)保存协调事实；[原工作台](../../services/buildr/src/modules/workbench/application/development-workbench.ts)保存唯一目标记录。
  - [深度讨论](../../services/buildr/src/modules/workbench/application/assistant-discussion.ts)的 `discuss` 关联目标，`readDiscussion` 核对讨论身份及版本。[工作快照](../../services/buildr/src/modules/workbench/application/assistant-context.ts)分开索引和本次节选。存储的 `managedJobs` 包括讨论，供观察和[封存](../../services/buildr/src/modules/workbench/application/assistant-archive.ts)；`jobs` 只提供执行分工，讨论不参加回执复核。
  - [答复分流](../../services/buildr/src/modules/workbench/application/assistant-reply.ts)保存答复及转述，V2 的[会话调度器](../../services/buildr/src/modules/workbench/application/bot-decision-loop.ts)分别安排答复、决策及复核轮次。[输入约束](../../services/buildr/src/modules/workbench/application/assistant-contract.ts)核对模型与资料条件；[分批决策](../../services/buildr/src/modules/workbench/application/assistant-planner.ts)核对分工、交办前的讨论版本和各项附件范围。
  - [交付依据](../../services/buildr/src/modules/workbench/application/goal-delivery.ts)按空间取正式任务提交和条件；[交付记录](../../services/buildr/src/modules/workbench/infrastructure/delivery-events.ts)读取空间发布回执和提交历史，主聊也可指定目标按空间技能核查。实例唤醒原整体复核，目标完成与会话封存分别核对。
  - [执行与回报](../../services/buildr/src/modules/workbench/application/assistant-execution.ts)通过公开操作派发、按原轮[收集回执](../../services/buildr/src/modules/workbench/application/assistant-receipts.ts)。[回报决策](../../services/buildr/src/modules/workbench/application/assistant-goal-loop.ts)区分单项跟进、依赖等待与目标综合复核；整体复核按随包收尾规则判断，在条件齐备且无停止例外时默认通过[目标生命周期能力](../../services/buildr/src/modules/workbench/application/assistant-lifecycle.ts)继续推进收尾或归档，命中只读保留、预览要求、风险或超范围取舍时登记待验收或等待决定，内置收尾规则由[规则加载器](../../services/buildr/src/modules/workbench/application/assistant-rules.ts)从随包资源 `resources/runtime/assistant/` 读取。[主聊增量答复](../../services/buildr/src/modules/workbench/application/assistant-report.ts)按同目标的已发消息与任务轮次区分新旧成果，检查增量答复是否逐项引用本次结果；静默更新与实际答复分开记录。
- **Harness**
  - [模型接入](../../services/buildr-harness/src/model-access/application.ts)在无工具生成时校验图片能力，将内联图片与文字一起交给模型网关。
  - [对话应用](../../services/buildr-harness/src/application/conversation-application.ts)拥有轮次、原生身份及原问题；[交接材料](../../services/buildr-harness/src/domain/handoff-material.ts)按容量保留最近交流与导航。

## 目录工作台

- **Harness 后端**（`services/buildr-harness/src/`）
  - [目录引用](../../services/buildr-harness/src/application/directory-host.ts)：选择来源、记录身份、重新核对准确目录；命中同数据域已登记工作空间时复用原身份。
  - [本机工作空间解析](../../services/buildr-harness/src/application/local-workspaces.ts)：零依赖读取同数据域 `workspace-registry.json`、工作空间元数据及 `@default` 并核验文件系统身份，支持 Development 离线时的工作空间与工作台独立解析。
  - [目录工作台](../../services/buildr-harness/src/application/directory-workbench.ts)与[仓库发现](../../services/buildr-harness/src/application/directory-checkouts.ts)：以明确目录为锚，有界发现本机仓库并按实际 Git 登记复核检出，不依赖对话或 Development 的工程登记。
  - [通用入口](../../services/buildr-harness/src/workbench.ts)：文件读取与编辑保护、打开文件夹、检出身份、分支切换、远程获取/同步/推送；供 Development 的工程应用复用，不启动执行后台。
  - [本地 Git 动作](../../services/buildr-harness/src/workbench/local-git.ts)：明确暂存、取消暂存和版本保护的本地提交，不隐式推送。
- **Harness 前端**（`services/buildr-harness-web/src/`）
  - [独立目录装配](../../services/buildr-harness-web/src/features/directory-workbench/HarnessDirectoryWorkbench.tsx)：提供共享 `FileEditingSessionStore`、全量工作树目录观察、标签持久化与跨工作树跳转；顶部工具栏不渲染多余工作树选择器。
  - [资源管理器](../../services/buildr-harness-web/src/explorer.ts)与[源代码管理](../../services/buildr-harness-web/src/source-control.ts)：包含右侧可停靠 `CodeTreePane`、`CodeExplorerNotices`、行内 `BranchManagementPopover`、`SourceControlWorktreeMenu`、`HistoryFilters`、`SourceControlCommitPanel`、`useSourceControlDiscard`、`SourceControlDiffEditor`、`SourceControlOperationNotices` 及共享编辑组件（[`workbench-editor.ts`](../../services/buildr-harness-web/src/workbench-editor.ts)）。
- **Development 复用**（`services/buildr*/src/`）
  - [工程代码应用](../../services/buildr/src/modules/code/application/code-application.ts)：根据登记与真实检出解析工程范围；文件只读校验证明、提交、说明生成、放弃更改及 Git 观察调用 Harness 通用实现（`@buildr-ai/buildr-harness/workbench`），并保留 `Buildr-Task:` 尾注校验与研发规则提示。
  - [工程资源管理器](../../services/buildr-web/src/features/code/pages/CodeExplorerPage.tsx)与[工程源代码管理](../../services/buildr-web/src/features/code/pages/CodeSourceControlPage.tsx)：通过 [`buildr-harness-web`](../../services/buildr-harness-web/src/source-control.ts) 入口直接复用共享视图、编辑器与源代码管理组件，仅扩展研发仓库排序、任务作用域深链与项目文档能力。

## 关键调用链

1. Development 的 harness-ui 准备准确工程范围，经公开 `HarnessConversationSurface` 装配原唯一对话 Provider 和完整对话页面。Harness Web 创建/打开对话并调用公共 HTTP，工程宿主解析准确执行目录和必要上下文。
2. Harness 将当前对话观察交给装配方；Development 通过可选上下文插槽呈现任务关联和工程参与，按已观察修订写入。不再使用对话 iframe、窗口消息或坐标覆盖；上下文故障与对话控制隔离。
3. 两种入口都由 Harness 处理模型选择、发送、审批、停止和恢复。Development 只交接明确工程操作，结果未知不重发。文件由 `HarnessDirectoryFiles` 接入，工程对象由宿主回调解释；当前分别接已有代码浏览器与任务导航，跳转前核验来源和对话选择代次。
4. 第一方前端构建从公开组件入口组合双方；Harness 核心仍将独立完整网页放入 `build/harness-web-dist/`，安装后独立及兼容入口使用所带产物，不依赖相邻源码。当前 Development 启动/路由保持不变，不代表已完成动态插件宿主。
5. 独立网页从范围发现取得内置或宿主提供的名称；目录工作空间显示保存的名称，未填写时默认目录名，同数据域已登记本地工作空间与 `@default` 在 Development 未运行时也由 Harness 内置解析并保持原范围身份。添加表单填写可选名称、通过受认证的本机选择接口取得目录，不提供手填路径，确认后登记（命中已有本地工作空间目录时复用原身份）并用于新对话，不初始化 Development 工程资产。Development 外壳独立保存对话展开与专注/分屏布局偏好并承接内嵌流程图顶层放大预览，不接管内层会话记忆。

## 验证入口

- Harness 核心：`services/buildr-harness/tools/testing/verification-checks.ts`。
- 独立入口与发行：`services/buildr-harness/tools/testing/entry-verification-checks.ts`。
- 完整网页：`services/buildr-harness-web/tools/testing/verification-checks.ts`，含迁移保留的完整对话逻辑测试与独立生产浏览器场景。
- Development 集成：`services/buildr/test/e2e/harness-frame.ts`，经隔离工作空间 runner 执行，核对认证、无对话 iframe、工程上下文、文件与任务打开、工作空间选择及草稿/阅读保留。
- 两包消费：`services/buildr/test/e2e/harness-products.ts`，仅消费明确的实际 tarball。

未改造的历史组件装配原型保存在 Harness 网页的 `prototypes/component-integration/`，不作为当前产品入口或当前架构证据。
