# 技术层、对象与代表方法

本地图用工作空间（Workspace）模块的一条业务路径解释分层，再定位跨模块装配、恢复与前端状态的关键边界。完整能力目录见[服务与工程地图](system-services-assets.md)；任务、知识、投射与验证的详细实现由各自专题地图维护。

下列后端路径相对 `projects/product/services/buildr/`；前端链接明确指向另一服务（Service）。目录只列理解职责所需的代表文件，不是源码镜像。

## 一例完整模块：工作空间与对象关系

关系写入从命令行（CLI）或网页进入同一应用；应用核对整组登记的已观察版本，领域模型判断对象及引用是否合法，数据访问保存清单。真实代码位置、Git 状态与登记是不同事实，保存登记不会自动准备代码。详细关系和前端操作见[对象关系地图](project-service-repositories.md)。

- **[`src/modules/workspace/`](../../services/buildr/src/modules/workspace/)**：身份、来源、登记与组成。
  - [`module.ts`](../../services/buildr/src/modules/workspace/module.ts)：私有装配和公开能力选择，不拥有用例。
  - **`interfaces/`**：解析输入并展示结果。
    - [`cli/asset-catalog.ts`](../../services/buildr/src/modules/workspace/interfaces/cli/asset-catalog.ts)：`assets` 输入、帮助与输出适配。
    - [`http/`](../../services/buildr/src/modules/workspace/interfaces/http/)：网页登记及详情的路由、协议与响应校验。
  - **`application/`**：组织业务判断、版本核对与读写。
    - [`asset-relationships-application.ts`](../../services/buildr/src/modules/workspace/application/asset-relationships-application.ts)：对象创建、引用关系与移除边界。
    - [`workspace-query-application.ts`](../../services/buildr/src/modules/workspace/application/workspace-query-application.ts)：`getWorkspace` 等只读展示结果。
    - [`workspace-command-application.ts`](../../services/buildr/src/modules/workspace/application/workspace-command-application.ts)：登记、更新、迁移与请求根解析。
    - [`workspace-operations.ts`](../../services/buildr/src/modules/workspace/application/workspace-operations.ts)：初始化与恢复编排。
    - [`registry-maintenance.ts`](../../services/buildr/src/modules/workspace/application/registry-maintenance.ts)：登记发现、旧服务迁移与修复。
  - **`domain/`**：不依赖输入输出的结构与约束。
    - [`asset-relationships.ts`](../../services/buildr/src/modules/workspace/domain/asset-relationships.ts)：项目（Project）、服务（Service）、代码库实例（Repository Instance）及引用校验。
    - [`source-root.ts`](../../services/buildr/src/modules/workspace/domain/source-root.ts)：来源与所有权规则。
  - **`persistence/`**：保存格式、读取与来源映射。
    - [`asset-catalog-repository.ts`](../../services/buildr/src/modules/workspace/persistence/asset-catalog-repository.ts)：读取当前或兼容登记，组成关系视图。
    - [`asset-composition-repository.ts`](../../services/buildr/src/modules/workspace/persistence/asset-composition-repository.ts)：总览只读投影与局部来源诊断。
    - [`workspace-manifest-repository.ts`](../../services/buildr/src/modules/workspace/persistence/workspace-manifest-repository.ts)：工作空间（Workspace）声明读写。
    - [`workspace-registry-repository.ts`](../../services/buildr/src/modules/workspace/persistence/workspace-registry-repository.ts)：本机已登记目录读写。
  - **`infrastructure/`**：本模块专用技术协作。
    - [`workspace-source-filesystem.ts`](../../services/buildr/src/modules/workspace/infrastructure/workspace-source-filesystem.ts)：来源暂存、复制和发布。
    - [`workspace-source-git.ts`](../../services/buildr/src/modules/workspace/infrastructure/workspace-source-git.ts)：明确来源的 Git 操作。
    - [`workspace-management-fence.ts`](../../services/buildr/src/modules/workspace/infrastructure/workspace-management-fence.ts)：管理身份、锁与冲突保护。

工作空间（Workspace）不反向绑定全部任务查询。资产模块只取得明确的 `WORKSPACE_ASSET_SUPPORT`，不取得全部业务和测试方法。

项目文档图片由[项目应用](../../services/buildr/src/modules/workspace/application/project-application.ts)复读登记与来源，任务图片由[材料应用](../../services/buildr/src/modules/task/materials/application/task-materials-application.ts)及[项目读取器](../../services/buildr/src/modules/task/materials/application/task-project-document-reader.ts)选择同一本机或候选根。共享[图片文件读取](../../services/buildr/src/infrastructure/filesystem/markdown-images.ts)只负责真实正文引用、有界普通文件、类型签名与前后观察，不拥有任务作用域或登记。前端[图片链接与失败状态](../../services/buildr-web/src/lib/markdownImages.ts)提前过滤明确非法路径，实际身份和权限仍由应用决定。

## 内部对话与原生执行

[智能体接入架构](../docs/architecture/agent-integration.md)解释用户可见行为；这里定位新内部对话的实际边界。单次生成也复用同一模型（Model）能力；旧生成后台和外部桌面关联已退役。

- **宿主（Host）适配**：[agent-service/module.ts](../../services/buildr/src/modules/agent-service/module.ts) 按公开包名调用 `connectHarnessProcess`（普通连接复用已有版本，明确候选使用 `requireRuntime`），提供版本化宿主能力（Host Capabilities），解析已登记工作空间（Workspace）和可选任务（Task）；开发与正式运行配置（Profile）都启用原目标恢复，由网页真实就绪入口调用 `start`，后台发现准确系统中断并在安全条件成立后自动核对续做；预览（Preview）宿主读取环境钉住的候选 digest，以 `requireRuntime` 连接并在候选不一致时拒绝接管；[HTTP 入口](../../services/buildr/src/modules/agent-service/interfaces/http/agent-service-http.ts)接入本机认证和独立控制请求，不维护对话副本。
- **目录与激活**：[目录宿主](../../services/buildr-harness/src/application/directory-host.ts)在共享后台内维护 `harness-local` 稳定目录引用，按真实目录、符号链接及观察版本拒绝身份替换，不登记 Development 工作空间或任务；[公共激活](../../services/buildr-harness/src/process/activate-runtime.ts)负责异步准备、准确版本采用及就绪核验，Development 的 `@default` 兼容探针留在自己的适配层。旧裸范围的缺省解码固定为 `buildr`，不随先启动的产品改变；当前 v1 仍限定同来源，不冒充已实现全来源页面权限。
- **独立服务（Service）**：[公开入口](../../services/buildr-harness/src/index.ts)提供公共客户端（Client）和独立进程入口，由后台创建账号应用、对话应用、事件与私有库；[contracts.ts](../../services/buildr-harness/src/contracts.ts)只公开宿主依赖、视图及执行器（Executor）协议，主包不导入私有源码。
- **正文归属**：[应用层解析器](../../services/buildr-harness/src/application/native-content-resolver.ts)通过各执行器声明的 `nativeContent` 定位已持久化原生字节，向[正文准备](../../services/buildr-harness/src/persistence/conversation-entry-store.ts)提供准确引用并向对话条目投射 `nativeDetail`；[原生内容边界](../../services/buildr-harness/src/storage/native-content.ts)统一校验会话根目录与路径越界，[后台维护](../../services/buildr-harness/src/application/native-content-maintenance.ts)补转尚未落盘的暂存正文。已注册 `nativeContent` 的执行器对新工具使用语义调用引用，实时详情只在有界传输缓存流转；[执行器详情分派](../../services/buildr-harness/src/executors/index.ts)委托各自注册的读取器，未注册执行器保留已保存摘要并返回不提供详情；[有界原生遍历](../../services/buildr-harness/src/executors/native-tool-source.ts)供 DSH 与 Qoder 详情读取复用。控制状态与正文物理表示独立，附件继承原生引用，持久层不解释厂商格式。
- **进程边界**：[三组契约](../../services/buildr-harness/src/execution-contracts.ts)、[公共操作与验证](../../services/buildr-harness/src/process/operations.ts)、[独立承载](../../services/buildr-harness/src/process/server.ts)、[保留运行单元](../../services/buildr-harness/src/process/runtime-unit.ts)、[异步准备](../../services/buildr-harness/src/process/runtime-preparation.ts)（工作线程完成相同字节校验与物化，避免阻塞宿主请求）及[短时版本交接](../../services/buildr-harness/src/process/handoff.ts)分别拥有接入、受理、单持有、忙闲及失败恢复；原拥有来源通过认证宿主（Host）接入更新恢复设置，避免沿用旧启动策略；普通网页退出只断连。[离线维护](../../services/buildr-harness/src/process/offline-data.ts)复用同一持有边界。
- **隔离工具的共享资源**：[tool-environment.ts](../../services/buildr-harness/src/executors/tool-environment.ts)保留宿主路径线索和显式产品目录、隔离凭据；[shared-resources.ts](../../services/buildr/src/infrastructure/product-resources/shared-resources.ts)按该线索解析共享根，读取声明、摘要与权限，不以派生采用回执阻断工作树的只读消费；目录缺少可读清单时按当前安装恢复，含无法识别内容时保留现场，目录切换对 Windows 瞬时占用做有界重试。
- **问题与新轮调度**：[conversation-application.ts](../../services/buildr-harness/src/application/conversation-application.ts)固定新轮归属并保存接续计划，在独立新轮原生受理后归档旧问题；[question-wait-release.ts](../../services/buildr-harness/src/application/question-wait-release.ts)优先调用适配器的纯问题释放能力，否则只在无活动工具和后台工作的真实等待上使用通用控制。原生映射留在执行器，服务不因新指令停止旧工具。
- **后台接续与释放**：[conversation-application.ts](../../services/buildr-harness/src/application/conversation-application.ts)优先选择最新可安全复用的会话，排除已释放历史未知的占用误判；旧控制仍持有或最新轮未知时独立接续新要求，保留原归属并持久保存 `nativeSession` 事件，不以旧控制释放阻塞输入。[Qoder 执行器](../../services/buildr-harness/src/executors/qoder/index.ts)的 `prepareRelease` 仅证明逻辑静止，关闭后仍由 `canRelease` 核验物理释放；[Qoder 工作进程](../../services/buildr-harness/src/executors/qoder/worker.ts)负责关闭会话及本进程 SDK 守护进程。前端[对话回执](../../services/buildr-harness-web/src/features/agent-conversations/conversation-notices.ts)展示身份、原因和准确受理结果。
- **原生派发与产物**：[AntigravityChildren.poll](../../services/buildr-harness/src/executors/antigravity/subagents.ts)按本轮派发与子记录核对回执；[CodexSubagents.childTurn](../../services/buildr-harness/src/executors/codex/subagents.ts)区分子线程结束与父轮已读，[codexItem](../../services/buildr-harness/src/executors/codex/items.ts)映射制图事件。Qoder CN 实时与冷读共用 [qoderCnSettledTask](../../services/buildr-harness/src/executors/qoder-cn/transcript.ts) 校验任务身份和终态。
- **模型流与停止**：[tool-stream-guard.ts](../../services/buildr-harness/src/model-access/tool-stream-guard.ts)在转换前按工具身份检查有界增量；[model-access/application.ts](../../services/buildr-harness/src/model-access/application.ts)取消准确轮次租约并拒绝迟到调用。[DSH 原生停止](../../services/buildr-harness/src/executors/dsh/stop-control.ts)通过私有桥暂停准确目标、取消子树和所属后台工作；[native-process.ts](../../services/buildr-harness/src/executors/native-process.ts)仅为身份匹配的独占宿主提供有界进程组终止，未知工具结果保留；同模块对密集原生消息分批让出调度并施加背压（Backpressure），保持线序和退出回复，避免阻塞控制入口。
- **工具路径**：[工具环境](../../services/buildr-harness/src/executors/tool-environment.ts)仅提供原用户路径线索和官方浏览器缓存，账号 HOME 仍独立；[接入环境说明](../../services/buildr/resources/runtime/skills/buildr/references/agent-operations.md#内部对话与持续执行)由智能体发现、复用或按官方方式安装工具，不新增工具管理平台。
  - [connection-application.ts](../../services/buildr-harness/src/application/connection-application.ts)：每家独立配置、官方登录、模型目录及真实程序绑定；运行中关闭、停止和授权可以独立响应。
  - [conversation-application.ts](../../services/buildr-harness/src/application/conversation-application.ts)：按对话版本和模型能力生成发送预览，保存实际模型、思考深度（Reasoning Effort）、权限模式（Permission Mode）及请求身份后启动原生执行；按参与者和原生条目身份归并历史，协调首条消息兜底标题、受理后并行一次的独立短标题及手动名保护，保留受理、待确认、仍有工具和已结束的区别。逐轮终态和失败诊断不被新一轮覆盖；超长交接直接使用按轮引用索引，不调用辅助摘要模型；`handoff-sources.ts`只保存来源修订与必要原生调用引用，绑定控制的`history`和`entry`提供按需读取，回执只保留元数据与正文摘要值。单工具停止失败不改写整轮停止事实。[execution-fault.ts](../../services/buildr-harness/src/domain/execution-fault.ts)归一化执行器故障事实，服务统一恢复准确系统中断与结构化执行故障；`recoverInterrupted`，先核对原执行及准确控制资源，接续前核对真实成果和未知副作用；以持久请求身份去重，并与暂时失败重试共用三次预算。原组合、授权、待用户决定和主动停止继续有效，同组合内部上下文（Context）重建不产生用户交接。
  - [handoff-material.ts](../../services/buildr-harness/src/domain/handoff-material.ts)：按本地运行身份分轮，组织用户输入、助手说明、动作结果、确认成果和终态；维护接收与精简提示词（Prompt）及保守接收预算，不执行工作或推断成果已完成。[handoff-sources.ts](../../services/buildr-harness/src/application/handoff-sources.ts)将完整原始记录投射为按内容复用的本地轮次文件和不可变索引，供新执行方按需读取。
  - [conversation-stops.ts](../../services/buildr-harness/src/application/conversation-stops.ts)：维护对话级停止的稳定请求身份和冻结目标集合，在原轮保存取消意图后按原后台代次分发精确控制；局部失败保留准确未知，不扩展到停止后的新要求。[pending-send-repository.ts](../../services/buildr-harness/src/persistence/pending-send-repository.ts)将排队取消与最终同步投递互斥，并保留取消输入；对话记录中的原请求取消标识防止崩溃窗口后重新发送。原生执行的实际终止与退出证明仍由各适配器负责。
  - [conversation-repository.ts](../../services/buildr-harness/src/persistence/conversation-repository.ts)：写入本机运行配置（Profile）的 `agent-service/conversations.sqlite`，与任务数据库分离；保存比较前一修订，不在模型执行期间持有数据库事务（Transaction）；保存系统中断来源和恢复尝试，以对话执行而非任务状态发现未完成工作。列表搜索匹配对话 ID、标题与用户/助手可见消息，按空白词项 AND，并为分页结果派生有界命中片段；工具、通知、handoff 与 thinking 不参与命中。非活动列表按最近用户输入与最新 `completed` 轮最终可见主助手消息时间中较晚者排序；活动、等待、未查看仍按用户输入，旧摘要按最近可见消息时间兼容回退。
  - [domain/model-policy.ts](../../services/buildr-harness/src/domain/model-policy.ts)：根据执行方 `modelPolicy` 与模型来源 `sharing` / `inference` 声明计算静态兼容（`sourceCompatibility`）、模型执行路径（网关、`gateway-lease`、`account-identity`）及账号视图兼容投射，公共层不写死品牌判断。
  - [executors/](../../services/buildr-harness/src/executors/)：各执行方自包含目录分别声明能力策略、程序策略、原生上下文、消息、工具详情、停止和存储资源，不将厂商协议或品牌分支放入公共应用或前端；[program-release.ts](../../services/buildr-harness/src/executors/program-release.ts)与[program-archive.ts](../../services/buildr-harness/src/executors/program-archive.ts)承接官方清单逐跳校验与归档安全安装。
  - [model-options.ts](../../services/buildr-harness/src/executors/model-options.ts)：保留原生逐模型默认值及合法思考档位，不建立品牌级虚构选项。[Codex 短标题](../../services/buildr-harness/src/executors/codex/title.ts)使用隔离的临时上下文，不复用工作线程或旧一次生成入口；Qoder 专用标题控制和 DSH 可信来源事件归各自适配器（Adapter）。
  - [Codex 权限参数](../../services/buildr-harness/src/executors/codex/permissions.ts)与[DSH 权限预设](../../services/buildr-harness/src/executors/dsh/permissions.ts)：将本轮默认／完全访问映射为原生策略，创建、恢复与发送时明确应用；Qoder 在[独立工作进程](../../services/buildr-harness/src/executors/qoder/worker.ts)逐次设置查询权限，[Antigravity 执行器](../../services/buildr-harness/src/executors/antigravity/index.ts)按对话进程隔离权限参数并经连接级协调者维护发送闸门与账号身份核对，业务提问与工具审批分开。
- **Harness 完整网页功能**：[AgentConversationsContext.tsx](../../services/buildr-harness-web/src/features/agent-conversations/AgentConversationsContext.tsx)持有当前对话、接入和事件读取；[ConversationPanel.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationPanel.tsx)呈现消息、执行及发送预览，同组合内部恢复不显示虚假交接，正文图片可点击放大到实际像素并复用同一认证来源，桌面专注模式下对话历史以左侧可拖拽限宽分屏（[conversation-state.ts](../../services/buildr-harness-web/src/features/agent-conversations/conversation-state.ts) 约束 300–420px 并优先保留右侧 800px 阅读宽度）与当前对话并排常驻、窄窗口退回面板内单栏切换，分屏模式在同一面板内替换显示；[ConversationRetainedWork.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationRetainedWork.tsx)只常驻仍有控制占用、未知工具或待决定的旧工作，历史继续保留；[ConversationRequest.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationRequest.tsx)响应准确本轮问题及授权；[ConversationHistory.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationHistory.tsx)按对话而非厂商组织历史，搜索输入防抖 250ms，命中消息显示片段，执行统计独立于关键词读取，完整列表的模型统计项可点击筛选；[shared-json-read.ts](../../services/buildr-web/src/api/shared-json-read.ts)在最后一个观察者离开后中止共享读取；[TaskConversationEntry.tsx](../../services/buildr-web/src/features/harness-ui/TaskConversationEntry.tsx)只关联内部对话身份，不重写任务目标、状态或成果。
  - [关系身份](../../services/buildr-harness/src/domain/conversation-task-links.ts)兼容完整跨空间引用及旧本空间字段；[ConversationAssociationPopover.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationAssociationPopover.tsx)复用两端数量浮层、导航和解除，[conversation-association-client.ts](../../services/buildr-web/src/features/harness-ui/conversation-association-client.ts)读取注册空间、关联对象与精确分页候选，[TaskConversationEntry.tsx](../../services/buildr-web/src/features/harness-ui/TaskConversationEntry.tsx)反查并维护对话侧的唯一关系。
- **产品动作提交**：[conversation-product-action.ts](../../services/buildr-harness-web/src/features/agent-conversations/conversation-product-action.ts)提供通用首条文本请求，沿用当前智能体（Agent）、模型（Model）与权限偏好；共享上下文（Context）的 `startTextConversation` 在提交前重读可用入口，与手工发送共用首条提交身份。已有待核对请求先按原身份查询，不依赖当前连接就绪，不因响应丢失或离线退回复制。对话模块不感知服务配置业务。
  - [ConversationHandoffDrawer.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationHandoffDrawer.tsx)：正式页面和确认原型共同使用的纯展示组件（Component），同侧显示轮次和准确发送原文；原文默认收起，界面解释在正文边界外，已保存快照与接收状态分开。
  - [ConversationExecutionSummary.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationExecutionSummary.tsx)：浮窗顶部紧凑展示完整范围的智能体与模型执行组合，不承担筛选或推断配对；完整列表继续使用既有执行统计组件。
  - [useConversationReminderPages.ts](../../services/buildr-harness-web/src/features/agent-conversations/useConversationReminderPages.ts)：浮窗打开时以既有 attention、running 筛选分别读取和分页，隔离两组游标与过期响应，保留读取失败前的可信结果。
  - [useEarlierConversationEntries.ts](../../services/buildr-harness-web/src/features/agent-conversations/useEarlierConversationEntries.ts)：打开时按实际可见高度有界补足首屏，保持最新位置与折叠；用户接管后按向上阅读渐进加载，统一管理活动请求、取消、准确游标和阅读锚点。
  - [ConversationDock.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationDock.tsx)：复用面板暂看（Pane Peek）与分隔器（SplitDivider），负责网页内图标悬停、固定展开、左右停靠、560–800px宽度偏好和焦点恢复；保留同一内容节点与滚动，不持有模型执行状态。[ConversationActivity.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationActivity.tsx)接入全空间活动摘要、执行统计与筛选；[ConversationActivityEntry.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationActivityEntry.tsx)复用分组活动浮窗与全部对话入口，入口单角标按完整范围 `waiting + unseen` 优先、否则 `running`，未知执行由条目“状态待确认”徽标与入口说明表达，不再显示分类统计栏或聚合提示条；[ConversationExecutionStats.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationExecutionStats.tsx)共享执行分布、选中及未知反馈，不从分页推算总览。[conversation-model-label.ts](../../services/buildr-harness-web/src/features/agent-conversations/conversation-model-label.ts)复用模型选择器的完整目录名称，内部编号保留为身份；顶部参与方按真实模型绑定显示，紧凑统计测量实际按钮行高，至少两排后滚动。[ConversationOptions.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationOptions.tsx)按实际模型能力呈现完整且可换行的选择器，不把显示默认项当成已生效参数。[conversation-preferences.ts](../../services/buildr-harness-web/src/features/agent-conversations/conversation-preferences.ts)维护跨工作空间的智能体、权限和模型选择记忆，只在新对话恢复，并与提交说明执行模型偏好隔离。

恢复先按原配置与程序恢复各参与者的原生上下文，再补它未收到的可见记录；超容量时尝试原模型（Model）的隔离精简，不可用时用本地完整索引和分轮资料继续；必要内容仍不能交付则保留草稿并说明限制。网络失败或宿主（Host）重启后，未知输入不自动重发，旧授权句柄不复用。对话的任务关联、目录和发送预览为图形界面（GUI）与对话界面（Talk UI）提供最小明确输入；当前不会自动采集页面现场或注册任意业务写入。未来对象操作仍须交给原能力按对象身份和观察版本校验。

Development 通过 [ConversationWorkspace.tsx](../../services/buildr-web/src/features/harness-ui/ConversationWorkspace.tsx) 嵌入受认证的完整网页并准备工作空间选项、工程任务关联与文件导航，不直接导入上述 Harness React 组件。独立网页与嵌入页面保留同一套对话状态；布局和未提交输入归各自页面。

## 外部系统接入

[外部系统连接](../docs/architecture/external-connections.md)解释声明、实例、账号和专业职责。本节定位这些职责的当前实现；约束见[通用运行规范](../../openspec/specs/connection-skill-runtime/spec.md)、[实例规范](../../openspec/specs/connection-instance-files/spec.md)及[独立查询规范](../../openspec/specs/mysql-query/spec.md)。

### 内置专业技能与独立查询

- **[MySQL 连接程序与独立查询（mysql-query）](../../services/buildr/src/modules/mysql-query/)** — 连接程序执行测试、发现、结构摘要与受控变更；独立查询保留单条只读执行约束。两者都消费明确绑定的实例，不拥有团队连接配置。
  - [访问与结果约束（domain/mysql.ts）](../../services/buildr/src/modules/mysql-query/domain/mysql.ts) — MySQL 访问配置、认证、结果类型和输入校验。
  - [执行内核（infrastructure/mysql-client.ts）](../../services/buildr/src/modules/mysql-query/infrastructure/mysql-client.ts) — `createMySqlClient` 提供测试、结构读取、查询与受控变更；`prepareReadOnlySql` 与 `prepareChangeStatement` 分别保留只读与变更边界。
  - [查询应用（mysql-query-application.ts）](../../services/buildr/src/modules/mysql-query/application/mysql-query-application.ts) — 核对准确内置来源、完整认证及当前版本，提供结构读取和查询。
  - [本机偏好（query-preferences.ts）](../../services/buildr/src/modules/mysql-query/persistence/query-preferences.ts) — 独立 SQLite 表及偏好版本，不保存查询结果。
  - [专业接入程序（mysql-connection-program.ts）](../../services/buildr/src/modules/mysql-query/interfaces/program/mysql-connection-program.ts) — `buildr-mysql` 的私有上下文（Context）、测试、数据库发现、结构摘要与受控变更；执行生产环境拒绝、破坏性语句开关和写前上下文复核，主包携带运行依赖。
  - [开发辅助命令（tools/development/programs/）](../../services/buildr/tools/development/programs/) — 源码桥接与 macOS 开发启动器（Development Launcher）的进程私有入口，使用已选 Node.js 调用同一程序，保留默认 npm `buildr` 的独立身份。
  - [命令入口（mysql-query-cli.ts）](../../services/buildr/src/modules/mysql-query/interfaces/cli/mysql-query-cli.ts)及[网页入口（mysql-query-http.ts）](../../services/buildr/src/modules/mysql-query/interfaces/http/mysql-query-http.ts) — 同一查询应用的输入输出适配。
- **[独立查询前端（mysql-query）](../../services/buildr-web/src/features/mysql-query/)** — 连接目录使用的查询组件（Component）、库表浏览、客户端（Client）、编辑器、结果与本机布局；库表浏览与当前数据库选择解耦，客户端固定本次实例及观察版本。
- [MySQL 接入方法](../../services/buildr/resources/workspace/skills/connections/mysql-connection/SKILL.md)、[Kibana 日志方法](../../services/buildr/resources/workspace/skills/connections/kibana-connection/SKILL.md)及[XXL-JOB 调度方法](../../services/buildr/resources/workspace/skills/connections/xxl-job-connection/SKILL.md) — 三份完整内置技能源分别维护专业对象定位、操作、结果和局限。

查询代表链路为连接页 → 独立查询客户端（Client）→ `MySqlQueryApplication` → `ConnectionSkillsApplication.useSelected` → MySQL 专用客户端（Client）。通用内部端口只向装配的查询能力交接已核验认证，不建立可公开读取密码的接口（API）。

### 通用接入与执行

连接页面的后台目录请求由 [在途共享读取（directory-reads.ts）](../../services/buildr/src/modules/connection-skills/application/directory-reads.ts) 合并到已有有界读取池；[后台入口（read-worker.ts）](../../services/buildr/src/web/http/read-worker.ts) 只加载目录源读取，其他完整应用在 [按需应用入口（read-worker-applications.ts）](../../services/buildr/src/web/http/read-worker-applications.ts) 中加载。实例与认证的当前投影继续由连接应用负责。

接入方法使用普通技能（Skill）源。`agent-assets` 的公开端口 `AGENT_ASSETS_SOURCE_READ` 提供清单及有界、安全的文件读取；连接目录（Connection Catalog）读取当前声明，不启动程序、不探测版本、不复制技能正文。`connectionDefinitions` 透传已有登记、资源交付及投射链，来源方法与程序安装分别观察。实例以技能源身份、定义编号、来源及配置版本绑定，类别（Category）不推导业务动作。共享文件和本机认证的边界以当前实例规范为准。

连接技能源统一登记 `path: connections/<skill-id>`，完整目录为 `skills/connections/<skill-id>/`。新增本地源与受管资源使用同一规范；非标准位置登记给出明确诊断。它是已有技能（Skill）树的专用分组，不增加加载器。

- **[技能声明接入（connection-skills）](../../services/buildr/src/modules/connection-skills/)** — 逐实例文件、个人组、声明管理及通用执行；不拥有专业业务命令。
  - [模块装配（module.ts）](../../services/buildr/src/modules/connection-skills/module.ts) — 使用工作空间（Workspace）和资产公开端口装配命令、网页与应用。
  - **`domain/`** — 声明、实例及输入约束。
    - [声明与字段校验（definition.ts）](../../services/buildr/src/modules/connection-skills/domain/definition.ts) — 受限字段、程序和只读槽位，`authentication.allowedSources` 限定认证来源，`authorization` 声明独立个人授权；`presentation` 编排字段及连接环境展示，`hooks.inputs` 定义发现输入。
    - [实例身份与观察（instance.ts）](../../services/buildr/src/modules/connection-skills/domain/instance.ts) — 绑定输入、观察冲突和安全诊断。
    - [选择名称（field-labels.ts）](../../services/buildr/src/modules/connection-skills/domain/field-labels.ts) — 有界展示记录的严格保存、容错读取、编号匹配及公开秘密遮蔽，不参与远端身份。
  - **`application/`** — 当前来源及用例。
    - [重建目录与精确选择（catalog.ts）](../../services/buildr/src/modules/connection-skills/application/catalog.ts) — `list/resolve` 核对技能入口、声明、来源、停用和兼容版本；入口与有效声明分阶段批读，局部失败不改绑。
    - [连接管理与运行（connection-skills-application.ts）](../../services/buildr/src/modules/connection-skills/application/connection-skills-application.ts) — 共同目录、来源约束、独立保存与观察核对；`authorize` 按当前观察接收新个人组，`migrateAuth/relocateAuth` 显式保全迁移，普通读取不返回秘密。密码方法可显式单字段查看，授权方法不公开内部字段。
  - [团队文件与本机认证（persistence/files.ts）](../../services/buildr/src/modules/connection-skills/persistence/files.ts) — 普通文件边界、原子替换、逐实例锁；个人密文在规范工作空间私有忽略目录，密钥留本机应用目录，旧路径只读兼容及显式迁移；实例配置不进入本机 SQLite。
  - [专业程序启动（infrastructure/program.ts）](../../services/buildr/src/modules/connection-skills/infrastructure/program.ts) — 随附及独立程序定位、显式版本检查、私有进程间通信（IPC）、业务标准输入（Standard Input）、超时和有界秘密输出。
  - [个人授权程序（infrastructure/authorization-program.ts）](../../services/buildr/src/modules/connection-skills/infrastructure/authorization-program.ts) — 独立授权上下文不交接旧认证，私有结果唯一且正常退出才交给应用；抑制普通输出，处理取消、超时及进程清理。
  - [所选来源解析（infrastructure/workspace.ts）](../../services/buildr/src/modules/connection-skills/infrastructure/workspace.ts) — 唯一登记目录维护配置入口，以 Git 公共目录证明关联代码工作树（Git Worktree）；独立克隆（Clone）及多个来源显式冲突。
  - [命令入口（interfaces/cli/connection-skills-cli.ts）](../../services/buildr/src/modules/connection-skills/interfaces/cli/connection-skills-cli.ts) 与 [网页入口（interfaces/http/connection-skills-http.ts）](../../services/buildr/src/modules/connection-skills/interfaces/http/connection-skills-http.ts) — 同一应用的输入输出适配。
- [资产公开源读取（connection-skill-source.ts）](../../services/buildr/src/modules/agent-assets/application/connection-skill-source.ts) — 验证已登记源目录、入口名称、相对文件及实际路径，提供逐项和有界批量读取，不从陈旧投射猜执行程序。
- [严格文件读取（verified-readonly-file.ts）](../../services/buildr/src/infrastructure/filesystem/verified-readonly-file.ts) — 持有根目录和叶文件句柄，批量证明读前、读后内核位置及逐项文件身份，保留单文件兼容和局部失败边界。
- [Nacos 完整技能源（nacos-connection）](../../services/buildr/resources/workspace/skills/connections/nacos-connection/) — 独立说明、接入声明、程序和详细方法；资源映射安装到 `skills/connections/nacos-connection/`。
- [接入制作指引（connection-authoring）](../../services/buildr/resources/workspace/skills/buildr/connection-authoring/) — 指导制作标准目录、声明、程序及验证，不承载真实实例配置。
- [资产影响只读端口（connection-impact.ts）](../../services/buildr/src/modules/agent-assets/application/connection-impact.ts) — 一次装配连接引用回调，取消登记及内置卸载披露编号、名称与文件；读取故障作为诊断，不阻源操作或删除实例、认证。
- **[连接页面（connection-skills）](../../services/buildr-web/src/features/connection-skills/)** — 先选择系统，再按声明填写地址、允许来源的账号与业务范围；仅个人模式直接使用本机账号，双来源模式保留独立个人区。
  - [页面（ConnectionSkillsPage.tsx）](../../services/buildr-web/src/features/connection-skills/pages/ConnectionSkillsPage.tsx) — 实例列表、新增入口与局部诊断；首次或明确刷新仅请求共同目录，保存和删除局部更新，隔离迟到读取。
  - [列表摘要（connection-skill-summary.ts）](../../services/buildr-web/src/features/connection-skills/connection-skill-summary.ts) — 优先使用匹配的选择名称，地址及其余范围压为两逻辑行，不调用外部发现。
  - [编辑抽屉（ConnectionSkillEditDrawer.tsx）](../../services/buildr-web/src/features/connection-skills/components/ConnectionSkillEditDrawer.tsx) — 装配系统选择、声明允许的认证入口、环境展示、显式迁移与底部操作，主测试选择准确候选来源。
  - [编辑状态（useConnectionSkillEditor.ts）](../../services/buildr-web/src/features/connection-skills/useConnectionSkillEditor.ts) — 维护两组草稿及独立观察版本、保存、测试、迟到响应与冲突。
  - [系统选择（ConnectionSystemPicker.tsx）](../../services/buildr-web/src/features/connection-skills/components/ConnectionSystemPicker.tsx) — 类别分组与系统选项，同系统多个方法时才选择接入方式。
  - [连接表单（ConnectionTeamForm.tsx）](../../services/buildr-web/src/features/connection-skills/components/ConnectionTeamForm.tsx) — 按声明编排配置与当前主来源的完整认证、发现业务范围，未列字段通用回落。
  - [个人账号（ConnectionPersonalAuthentication.tsx）](../../services/buildr-web/src/features/connection-skills/components/ConnectionPersonalAuthentication.tsx) — 默认折叠、明确覆盖状态、独立测试和保存。
  - [已保存个人秘密（ConnectionSavedPersonalSecrets.tsx）](../../services/buildr-web/src/features/connection-skills/components/ConnectionSavedPersonalSecrets.tsx) — 显式单字段查看、默认隐藏、按当前对象及观察清空，隔离迟到响应且不回填认证草稿。
  - [浏览器授权（ConnectionBrowserAuthorization.tsx）](../../services/buildr-web/src/features/connection-skills/components/ConnectionBrowserAuthorization.tsx)及[授权状态（useConnectionAuthorization.ts）](../../services/buildr-web/src/features/connection-skills/useConnectionAuthorization.ts) — 首次授权、重新授权及取消；新增先保存无认证配置壳，内部认证字段不进入表单，关闭或目标变化时丢弃迟到结果。

实际操作为“智能体（Agent）发现绑定 → 读取专业技能（Skill）及程序帮助 → 通用入口启动程序 → 所选程序访问真实系统”。程序写前请求本机上下文再次校验，通用宿主不审批业务；Nacos 随附程序另维护远端版本、授权及结果。MySQL 另由独立查询应用消费同一明确实例；变更拒绝生产环境并受破坏性策略约束，独立查询入口始终只读。

## 服务本地运行

一个服务（Service）保存一份已验证运行定义，所有检出目录共用它；每次启动是独立实例。规范见[本地运行要求](../../openspec/specs/service-runtime-operations/spec.md)，本轮任务组合、真实连接与 QA 退场依据[重构设计](../../openspec/changes/archive/2026-10-22-refactor-service-local-runtime/design.md)。本模块组织本机运行事实，代码观察仍由 `code` 提供，真实业务验证由智能体（Agent）执行并按任务验证记录。

- **[`src/modules/service-runtime/`](../../services/buildr/src/modules/service-runtime/)** — 服务本地运行的确定性能力。
  - [模块装配（module.ts）](../../services/buildr/src/modules/service-runtime/module.ts) — 组合工作空间（Workspace）资产、代码检出观察与任务范围；目录由服务端解析，不接收任意路径，不依赖部署连接应用。
  - **`domain/`** — [运行定义（runtime-definition.ts）](../../services/buildr/src/modules/service-runtime/domain/runtime-definition.ts)校验版本 1/2 启动方式、`local.backends` 的直接地址与发现条目，以及自身 `local.routing`；旧 `backend` 单声明与 `environments` 兼容读取；[运行记录（runs.ts）](../../services/buildr/src/modules/service-runtime/domain/runs.ts)保存状态、代码及归属快照、实际端口与逐后端连接，归一读取旧单连接记录，未知旧字段不推断为干净或人工启动；[工作树身份（worktrees.ts）](../../services/buildr/src/modules/service-runtime/domain/worktrees.ts)描述真实检出与任务归属。
  - **`application/`** — [单项运行（service-runtime-application.ts）](../../services/buildr/src/modules/service-runtime/application/service-runtime-application.ts)负责目录与来源核对、单实例启动、等待就绪、停止、逐后端连接目标解析（显式实例、同范围唯一、远程回落）、先校验再停启及日志读取；单服务普通启动按所选远程环境运行，不因来源目录关联任务而生成任务路由上下文；启动快照保留真实来源与环境。任务中的发现调用仅采用同任务同本机的泳道（Lane）与明确运行编号，未选本地时回落 QA，已选失效不能自动接替；就绪后端筛选复用于启动与候选展示。[任务运行（service-task-runtime-application.ts）](../../services/buildr/src/modules/service-runtime/application/service-task-runtime-application.ts)按真实任务范围选择单个或多个服务，为发现参与者预分配运行编号，只有直接地址前置边等待后端就绪，发现关系允许成环；明确返回部分成功或复用，不隐式启动未选服务；[读取视图（service-runtime-view.ts）](../../services/buildr/src/modules/service-runtime/application/service-runtime-view.ts)合成服务目录概览、详情及按声明后端分组的本地目标候选，定义损坏只降级该服务。
  - **`persistence/`** — 定义来自工作空间（Workspace）的 `services/<service-code>/runtime.yml`；[运行存储（runs-repository.ts）](../../services/buildr/src/modules/service-runtime/persistence/runs-repository.ts)维护 `.buildr/local/service-runtime/` 本机快照与日志位置；发现连接保留选择原因，旧单连接兼容投射仅使用直接地址。旧用户配置及部署历史保留，不作为当前部署能力。
  - **`infrastructure/`** — [本机路由上下文（local-routing-context.ts）](../../services/buildr/src/modules/service-runtime/infrastructure/local-routing-context.ts)从声明和受管记录派生私有文件及摘要，只通过声明变量注入路径；按声明路径只读观察当前运行并核对身份与摘要，专业发现客户端由业务组件实现。[托管进程（managed-process.ts）](../../services/buildr/src/modules/service-runtime/infrastructure/managed-process.ts)负责独立进程、可验证身份、输出、存活、停止子进程及端口/HTTP 就绪检查；[共享运行锁（runtime-lock.ts）](../../services/buildr/src/modules/service-runtime/infrastructure/runtime-lock.ts)协调实例状态与端口，迟到检查不能恢复已停止或失败实例；[任务目录关联（task-worktree-association.ts）](../../services/buildr/src/modules/service-runtime/infrastructure/task-worktree-association.ts)将当前任务提供者证据与真实 Git 检出身份核对，无法读取的无关仓库不阻止有效任务服务启动。
  - [命令入口（service-runtime-cli.ts）](../../services/buildr/src/modules/service-runtime/interfaces/cli/service-runtime-cli.ts)与[网页入口（service-runtime-http.ts）](../../services/buildr/src/modules/service-runtime/interfaces/http/service-runtime-http.ts) — 适配同一应用。命令启动等待就绪，网页启动返回当前状态后继续读取；任务使用 `task-show`、`task-start`，切换使用 `restart`，停止与重启均使用准确运行编号。

前端 **[`features/service-runtime/`](../../services/buildr-web/src/features/service-runtime/)** 在现有服务目录、详情双栏和任务工作路径中共用实例事实，工作台只读汇总继续跳转。页面展示代码来源、分支（Branch）、提交（Commit）、改动、入口、时间、端口、逐后端连接、泳道身份、QA 原因及专业观察与日志；服务编辑与创建抽屉登记服务 `type`（仅 `frontend`/`backend`，界面显示「前端」「后端」），「打开」只对 frontend 类型显示。服务列表普通启动优先主工作库，前后端统一选择代码目录、分支（Branch）和远程环境，不展示逐下游选择。分支（Branch）无对应工作树（Worktree）时自动创建独立目录，已有位置则复用；[代码来源选择（ServiceSourcePicker.tsx）](../../services/buildr-web/src/features/service-runtime/components/ServiceSourcePicker.tsx)负责读取引用与展示选择，创建由代码模块的[独立检出（code-service-worktree.ts）](../../services/buildr/src/modules/code/infrastructure/code-service-worktree.ts)执行，保护原目录及改动。开发任务一键启动所选前后端，自动连接本任务实例，其余请求保持远程。已有任务路由实例重启保留原任务连接；发现候选只含同任务本机，切换携带上下文摘要，自动选择提交观察到的运行编号或明确缺失。任务组合增加发现调用的同任务优先选项。打开真实地址使用新浏览器页签（Tab）。已就绪和连接快照都不等于业务验证完成。请求及数据操作由[客户端](../../services/buildr-web/src/features/service-runtime/api/service-runtime-api.ts)和[读取钩子](../../services/buildr-web/src/features/service-runtime/hooks/useServiceRuntime.ts)隔离，页面可见时轮询发现外部运行变化。

来源界面的分支（Branch）操作复用源代码管理的[分支操作（SourceControlBranchControl.tsx）](../../services/buildr-web/src/features/code/components/SourceControlBranchControl.tsx)和[分支面板（BranchManagementPopover.tsx）](../../services/buildr-web/src/features/code/components/BranchManagementPopover.tsx)，在所选工作树（Worktree）所属代码库（Repository）执行安全检出切换，或选择在独立目录中使用；启动采用已确认实际目录的当前分支（Branch）。列表、详情和弹窗的短时观察由[读取上下文（WorkspaceReadCache.tsx）](../../services/buildr-web/src/components/WorkspaceReadCache.tsx)和[有界读取缓存（workspace-read-cache.ts）](../../services/buildr-web/src/lib/workspace-read-cache.ts)合并，上下文随应用壳生命周期清理，后台刷新保留已有内容，写入仍验证当前来源。普通远程读取跳过任务下游候选，任务仍读取准确本地目标。[服务目录（ServicesPage.tsx）](../../services/buildr-web/src/features/service/pages/ServicesPage.tsx)复用个人 `saved-resource` 的 `service:<id>` 身份实现常用服务排序与筛选，不改变共享服务登记。

运行配置由[统一配置动作（configurationAction.ts）](../../services/buildr-web/src/features/service-runtime/configurationAction.ts)和[配置钩子（useRuntimeConfiguration.ts）](../../services/buildr-web/src/features/service-runtime/hooks/useRuntimeConfiguration.ts)接入服务目录、详情与任务入口：入口先打开[交接抽屉（RuntimeConfigurationDrawer.tsx）](../../services/buildr-web/src/features/service-runtime/components/RuntimeConfigurationDrawer.tsx)，由[交接正文（AgentDiscoveryContent.tsx）](../../services/buildr-web/src/features/service-runtime/components/AgentDiscoveryContent.tsx)说明尚未执行、目标、步骤、影响与完成标准，用户确认“运行配置”后才提交到现有内部对话。未接入或提交前读取失败时在同一抽屉保留复制；完整指令默认收起。[简短请求（configurationPrompt.ts）](../../services/buildr-web/src/features/service-runtime/configurationPrompt.ts)只携带目标、身份、技能入口和本次授权。提交成功后按工作空间写入[交接记录（runtimeConfigurationHandoff.ts）](../../services/buildr-web/src/features/service-runtime/runtimeConfigurationHandoff.ts)，服务行显示“配置中”或“检查中”，刷新或经任一入口返回后仍恢复该状态并把入口切换为“查看对话”，同一服务不会再次打开可提交的抽屉；该记录只是界面索引，不表示配置完成。[完成判定（configurationOutcome.ts）](../../services/buildr-web/src/features/service-runtime/configurationOutcome.ts)只在本次对话执行正常结束且运行定义可读时提示完成，由应用壳层挂载一次的[结果反馈（RuntimeConfigurationOutcome.tsx）](../../services/buildr-web/src/features/service-runtime/components/RuntimeConfigurationOutcome.tsx)通知并清除记录，不依赖发起页面是否打开；完成或检查完成且运行定义可读时，通知直接提供“启动本地”，切到本地运行并打开启动抽屉，进程仍由用户确认，一次性请求只消费一次；执行结束但定义不可读时提示未完成。请求受理或对话结束不单独代表配置成功，完成也不代表服务已启动或业务验证通过；页面仍通过原有轮询、聚焦和写后刷新读取真实运行定义，不新增服务与对话持久关联或配置执行状态。

智能体（Agent）从[产品技能入口](../../services/buildr/resources/runtime/skills/buildr/SKILL.md)发现能力，具体方法在[服务本地运行](../../services/buildr/resources/runtime/skills/buildr/references/local-services.md)。QA 部署页面、计划、提交及专属适配器暂停；独立外部系统操作继续由通用连接和用户专业技能（Skill）承担，不删除用户连接。

## 对象装配与跨模块依赖

| 入口 | 代表职责 |
| --- | --- |
| [`bootstrap/runtime.ts`](../../services/buildr/src/bootstrap/runtime.ts) | `createRuntime` 创建技术运行时（Runtime）并安装模块；`runtimeProvide` 读取具名能力，`runtimeContributions` 汇集入口贡献 |
| [`bootstrap/module-registry.ts`](../../services/buildr/src/bootstrap/module-registry.ts) | `install`、`provide`、`contributions` 校验依赖、提供者唯一性与装配顺序 |
| [`bootstrap/cli/registry.ts`](../../services/buildr/src/bootstrap/cli/registry.ts) | 将各模块贡献组合为唯一命令目录、帮助和分发入口 |

网页[预压缩构建](../../services/buildr-web/tools/precompressed-assets.mjs)在 Vite 完成普通产物转换后生成 gzip 与 Brotli；[构建校验](../../services/buildr/tools/build/web-dist.ts)逐份核对解压后的字节与最终原文件一致。[验证准备](../../services/buildr/test/verification/web-dist.ts)将前端 `tools/` 纳入产物缓存输入，构建插件变化会使旧准备失效。

分支操作的[界面适配](../../services/buildr-web/src/features/code/components/SourceControlBranchControl.tsx)在写入前取消旧列表读取，[来源范围](../../services/buildr-web/src/features/code/hooks/useSourceControlBranches.tsx)暂停同一代码库的分支、作者、历史列表与当前内容观察；操作结束后重新观察，固定提交阅读保留，后端仍拒绝读取期间发生变化的旧快照。

确需延后连接的依赖由上述装配中的一次性绑定器（Binder）处理，以当前代码为准，不另列易漂移的成员清单。生产运行时（Runtime）不暴露 `createTask`、`doctor` 等扁平业务方法；测试需要便利入口时使用 [`runtime-harness.ts`](../../services/buildr/test/helpers/runtime-harness.ts)。

资产装配逐项注入局部依赖，只公开调用方需要的方法。`AGENT_ASSETS_DIAGNOSTICS_READ` 只提供检查；`inspectPackageBuiltins` 固定以检查模式调用所属能力，诊断方不能请求同步写入。来源见[资产装配](../../services/buildr/src/modules/agent-assets/module.ts)和[诊断装配](../../services/buildr/src/modules/diagnostics/module.ts)。

投射的应用与计划交给唯一协调器执行；适配声明不反向导入执行器，也不直接写删文件。协调器保留冲突预检、比较模式、记录最后提交及旧回执迁移恢复，不因此承诺所有文件异常下的全局回滚。详见[投射地图](skill-projection.md)。

## OpenSpec 接入与恢复

任务关联读取先由任务应用选择受信任副本，再委托 `OPENSPEC_QUERY` 查内容；全局列表直接使用 OpenSpec 查询，不经过任务，也不扫描工作树（Worktree）。`task_changes` 关系仍归任务模块，OpenSpec 不反向依赖任务，见[任务地图](task-system.md)。

| 技术职责 | 唯一实现入口与边界 |
| --- | --- |
| 内容查询 | [`change-query.ts`](../../services/buildr/src/modules/openspec/application/change-query.ts)：列表、详情、活动及归档定位、产物和原型读取 |
| 用例组织 | [`openspec-application.ts`](../../services/buildr/src/modules/openspec/application/openspec-application.ts)：解析项目（Project）及变更（Change），组织校验与收敛 |
| 上游解析 | [`upstream-openspec.ts`](../../services/buildr/src/modules/openspec/application/upstream-openspec.ts) 与[工作进程](../../services/buildr/src/modules/openspec/application/upstream-openspec-worker.ts)：用锁定上游解析增量、形成预期内容并校验，不自行写主规范 |
| 归档与恢复 | [`openspec-converge.ts`](../../services/buildr/src/modules/openspec/application/openspec-converge.ts)：核对输入后调用上游归档并回读；[恢复模型](../../services/buildr/src/modules/openspec/application/convergence-model.ts)和[当前观察](../../services/buildr/src/modules/openspec/application/convergence-observer.ts)比较修改前、预期与实际内容；未知状态保留现场 |
| 只读预检 | [`openspec-convergence-preflight.ts`](../../services/buildr/src/modules/openspec/application/openspec-convergence-preflight.ts)：核对活跃冲突与归档输入，不代替正式归档 |

OpenSpec 只通过 `AGENT_ASSETS_OPENSPEC_SUPPORT` 获取所需资产能力，具体签名与筛选由[资产模块](../../services/buildr/src/modules/agent-assets/module.ts)中的 `OpenSpecAssetSupport` 和 `createOpenSpecAssetSupport` 维护，不注入完整私有资产对象。恢复机制保护可核对现场，不承诺整个上游归档原子写入。

## 前端技术层

前端不复制后端所有层次。[`features/`](../../services/buildr-web/src/features/) 内的业务客户端、请求状态、组件和页面按需要建立；共享传输在 [`api/client.ts`](../../services/buildr-web/src/api/client.ts)，协议类型来自生成目录。应用壳与功能各自持有状态，不互相复制。

后台代码观察的[跨页面共享等待](../../services/buildr-web/src/features/code/api/shared-source-control-watch.ts)在浏览器支持相关能力时，使用浏览器跨页面互斥锁（Web Locks）和同源广播通道（BroadcastChannel），让同一工作空间（Workspace）只占用一个等待连接；仅相同观察游标（Cursor）共享通知，关闭持有页面后由其他页面接续。通用请求在发出前禁用浏览器缓存（Browser Cache），避免当前读取在缓存入口排队。

- **共同展示与入口隔离**：[`AppShellView.tsx`](../../services/buildr-web/src/app/AppShellView.tsx) 和 [`AppNavigationItem.tsx`](../../services/buildr-web/src/app/AppNavigationItem.tsx) 提供展示；正式入口接入真实数据，已授权原型可复用展示并注入模拟数据，不能调用真实写入。
- **连续阅读与当前事实**：已访问页面保留筛选、滚动和局部输入；[项目资料阅读钩子（Hook）](../../services/buildr-web/src/lib/useMarkdownDocumentViewer.ts)只接受当前请求世代，重置、切换项目和卸载使先前读取失效，历史从实际初始文档开始。本地存储（localStorage）只保存偏好，不可用时不应阻断工作；保留页面不等于业务数据最新，保存仍需版本检查。
- **共享内容区与来源身份**：[`WorkspacePages.tsx`](../../services/buildr-web/src/app/WorkspacePages.tsx)组合保留路由和 [`WorkspacePaneHost.tsx`](../../services/buildr-web/src/app/WorkspacePaneHost.tsx)；工作台、工作空间与代码共用同一条页面页签集，代码页签进入该页签集而文件页签仍留在代码页内部。[`workspace-pages.ts`](../../services/buildr-web/src/app/workspace-pages.ts) 以可信页面身份区分打开列表与有序固定偏好；页面宿主（Host）在浏览器保留临时打开列表，固定身份和顺序由 Buildr 本机应用配置按工作空间保存，Cindy 更换内嵌网页 guest 后仍可恢复。关闭固定页保留其固定位置，手动重开恢复原位置，固定区与普通区各自排序。顶部页面激活只恢复内容并让页签可见，不重排用户顺序；右侧对象继续按自身激活顺序置首。`WorkspacePaneHost` 以页面来源 `ownerPath` 与局部对象键区分右侧标签，滚动身份则采用页面来源和真实资料 `identity`。[`WorkspaceStage.tsx`](../../services/buildr-web/src/components/WorkspaceStage.tsx)将原领域内容传送到固定目标，宿主在同一槽位挂载目标并切换显示，不复制数据或编辑器。菜单请求带递增序号，同一路径仍能恢复中间页面，右侧资料选择保持独立。
- **暂看与领域操作**：[`WorkspacePaneContext.tsx`](../../services/buildr-web/src/app/WorkspacePaneContext.tsx)分开临时显示与正式选择；领域的 `objectContent` 适配显示对象、原选择和可见性，已打开对象按稳定身份保留挂载。[`pageTabs.tsx`](../../services/buildr-web/src/app/pageTabs.tsx)的 `WorkspaceViewTransientContext`将暂看语义传入领域，[`FileEditingPane.tsx`](../../services/buildr-web/src/components/file-editing/FileEditingPane.tsx)据此抑制自动聚焦，保留用户明确编辑、原保存与冲突处理。悬停不提交正式选择，局部展开及明确打开资料通过原回调生效；代码区内部布局不由此宿主替换。
- **文件搜索与位置保留**：[`file-code-search.ts`](../../services/buildr-web/src/components/file-editing/file-code-search.ts)只为当前编辑视图提供匹配高亮和选中行，不修改正文或撤销记录。[`FileCodeEditor.tsx`](../../services/buildr-web/src/components/file-editing/FileCodeEditor.tsx)处理明确的字符定位请求，重新显示同一视图不会重放旧锚点；[`ReadOnlyFileCodeEditor.tsx`](../../services/buildr-web/src/components/file-editing/ReadOnlyFileCodeEditor.tsx)保留分段真实行号与匹配字符偏移，显示状态已初始化时避免重复重建。正文相对链接由原文件来源解析，代码页面的工作对象链接进入真实目标页面。
- **路由与文章编辑退出**：[启动入口](../../services/buildr-web/src/main.tsx)通过单个数据路由器（Data Router）继续装配原有 [App 地址树](../../services/buildr-web/src/App.tsx)，不增加加载器或路由数据缓存。[文章导航边界](../../services/buildr-web/src/features/publication/publication-navigation.ts)按实际路由判断同一工作空间壳是否保留；独立原型页属于释放边界。[文章编辑面板](../../services/buildr-web/src/features/publication/components/ArticleEditorPanel.tsx)持有唯一草稿与保存状态，离开释放现场的位置前复用放弃确认，保存中取消退出且不重放；同工作空间普通导航保持面板。浏览器刷新或关闭只请求原生离开提醒，不承诺未保存内容持久恢复。
- **指令与请求时效**：生成的智能体（Agent）指令只对应当前输入。目标或范围变化后旧指令失效，迟到请求不能恢复旧结果；上下文切换释放旧表单，生成失败也不回退到旧指令。
- **局部失败与草稿**：任务材料按需读取，某项失败不隐藏其他可读成果。共用抽屉外观不代表所有表单已经具有相同草稿保护；保存、错误和保留输入仍由各功能负责。
- **原型与侧读**：原型以 `sandbox="allow-scripts"` 隔离，不能继承主页面会话（Session）。说明和清单共用 [`SideReadingPanel.tsx`](../../services/buildr-web/src/components/SideReadingPanel.tsx) 及[阅读状态](../../services/buildr-web/src/components/useSideReading.ts)；任务内、独立阅读及可选说明解析见[任务地图](task-system.md#原型阅读怎样落到实现)，不新增一份业务状态。

正式规则见[前端约束](../../services/buildr-web/AGENTS.md)。前端阅读、交互和源状态分别核验，逻辑通过不能代替浏览器验收。

## 技术机制与结果边界

通用[文件机制](../../services/buildr/src/infrastructure/filesystem/)提供路径、原子替换、独占锁、身份及写入恢复；[SQLite 机制](../../services/buildr/src/infrastructure/sqlite/)提供连接、迁移和事务（Transaction）；[进程调用](../../services/buildr/src/infrastructure/process.ts)保存结构化结果。这些机制不拥有业务约束；具体数据与恢复边界见[数据设计](../docs/architecture/buildr-data-design.md)。

[诊断应用](../../services/buildr/src/modules/diagnostics/application/doctor-application.ts)组合检查，[结果模型](../../services/buildr/src/modules/diagnostics/application/result-model.ts)表达发现、健康和修复计划；[安装状态](../../services/buildr/src/modules/installation/application/product-installation-status.ts)与[更新应用](../../services/buildr/src/modules/installation/application/cli-update.ts)分别保存实际观察和更新结果。诊断、安装成功与当前运行实例已采用仍是不同事实。

npm 软件包更新后，安装模块通过窄端口（Port）委托[网页更新交接](../../services/buildr/src/web/application/update-web-handoff.ts)，以新登记的精确 Node.js 与软件包入口启动独立进程并核对运行身份；[实例生命周期](../../services/buildr/src/web/application/instance-lifecycle.ts)唯一拥有启动锁、同一安装实例的认证退出和新版启动。引导装配（Bootstrap）只连接能力，不复制交接策略。网页未运行时不启动，切换失败保留已经成立的安装更新结果。

Buildr Web 页面内的分阶段更新由[更新任务应用](../../services/buildr/src/modules/installation/application/update-flow.ts)承载：[本机记录](../../services/buildr/src/modules/installation/infrastructure/update-flow-store.ts)按安装路径隔离，以比较并交换（Compare and Swap，CAS）及原子写入保留目标、阶段和成功事实，记录不授予安装权限。`prepare` 核对安装凭据和发布登记后下载，`apply` 经用户确认后复核权限，再安装、[检查及修复已有启动入口](../../services/buildr/src/modules/installation/application/update-launcher.ts)、委托网页交接。`recover` 绑定任务与版本，仅重试失败环节；启动入口或网页恢复失败保留安装结果。实际运行版本来自进程启动身份，不能以磁盘版本冒充；新进程读取记录并重新核验安装及启动入口。开发源码只模拟状态流转，预览实例拒绝三个写入口；[更新 HTTP 接口](../../services/buildr/src/modules/installation/interfaces/http/update-flow-http.ts)提供状态读取、准备、应用和恢复。

前端[更新入口](../../services/buildr-web/src/features/installation/components/UpdateEntry.tsx)通过顶部更多菜单主动检查，发现更新或有待继续事项时才显示图标。[更新弹窗](../../services/buildr-web/src/features/installation/components/UpdateDialog.tsx)与原型共用组件，[视图状态](../../services/buildr-web/src/features/installation/lib/update-view.ts)分别呈现安装、启动入口、重连和版本核验结果。[更新观察](../../services/buildr-web/src/features/installation/hooks/useUpdateFlow.ts)轮询任务，断开时保留弹窗等待新会话（Session），页面恢复后核验实际运行版本；开发模拟通过既有重启接口重启实例。

任务协作记录保存在 SQLite，恢复、迁移与边界见[任务地图](task-system.md)与[数据设计](../docs/architecture/buildr-data-design.md)。工程包检查仍在 `tools/verification/`，不归资产应用或诊断所有。

对话文件输出由智能体服务（Agent Service）的 [presented-files.ts](../../services/buildr-harness/src/domain/presented-files.ts) 校验有界声明及旧成功调用来源，[DSH 协议适配](../../services/buildr-harness/src/executors/dsh/protocol.ts)保留新声明；[对话应用](../../services/buildr-harness/src/application/conversation-application.ts)生成兼容视图，紧凑历史保持文件信息。前端 [ConversationPresentedFiles.tsx](../../services/buildr-harness-web/src/features/agent-conversations/ConversationPresentedFiles.tsx)负责独立卡片及按需预览，对话面板复用代码来源读取和打开，不增加任意路径读取接口。共享 [markdownDestination.ts](../../services/buildr-web/src/lib/markdownDestination.ts)仅解释目的地语法，安全判断仍由渲染及来源读取各自承担。

Qoder [配套库解析](../../services/buildr-harness/src/executors/qoder/sdk-pair.ts)核对执行程序所属安装包并提供准确库入口，[独立工作进程](../../services/buildr-harness/src/executors/qoder/worker.ts)执行隔离升级对话验证。DSH [目标控制](../../services/buildr-harness/src/executors/dsh/goals.ts)在新输入前暂停旧目标自动续行，[协议归属](../../services/buildr-harness/src/executors/dsh/protocol.ts)保持目标轮次的原请求身份。

## Buildr 参与观察候选的职责落点

以下是当前候选源码的增量导航，行为承诺见 [参与观察设计](../../openspec/changes/archive/2026-11-03-observe-buildr-participation/design.md)，不表示候选已发布或全部验收。

- **[`services/buildr-harness/src/`](../../services/buildr-harness/src/)**：执行事实与私有记录的唯一所有者。
  - [`participation-contracts.ts`](../../services/buildr-harness/src/participation-contracts.ts)、[`participation-schemas.ts`](../../services/buildr-harness/src/participation-schemas.ts)：可选元数据、版本化查询和封闭传输投影；不包含源正文。
  - [`domain/participation.ts`](../../services/buildr-harness/src/domain/participation.ts)：原生文本计量、有界输入解析和安全元数据投影。
  - [`domain/participation-record.ts`](../../services/buildr-harness/src/domain/participation-record.ts)：从原输入／工具身份产生单次与跨次事实，分开已知结果和覆盖缺口。
  - [`application/conversation-application.ts`](../../services/buildr-harness/src/application/conversation-application.ts)：提交边界接线、异步可选来源核对及同身份保存；不执行命令消歧。
  - [`persistence/conversation-repository.ts`](../../services/buildr-harness/src/persistence/conversation-repository.ts)：原记录持久化与修订匹配的派生索引重建。
- **[`services/buildr/src/modules/agent-service/`](../../services/buildr/src/modules/agent-service/)**：通过公共 Agent 包装配宿主来源能力与认证 HTTP；[`application/participation-source.ts`](../../services/buildr/src/modules/agent-service/application/participation-source.ts)保持提供者、管理者与片段边界；[`application/participation-cli-source.ts`](../../services/buildr/src/modules/agent-service/application/participation-cli-source.ts)复用安装登记或当前开发身份核对精确入口，不维护命令白名单。
- **[`services/buildr-web/src/features/agent-conversations/`](../../services/buildr-web/src/features/harness-ui/)**：[`BuildrParticipation.tsx`](../../services/buildr-web/src/features/harness-ui/BuildrParticipation.tsx)组织轮次明细、工作空间汇总和按需原证据；专属 API 客户端复用共享只读取消逻辑，不从当前已加载页面估算总量。

当前“Buildr 参与”和“Buildr 参与汇总”两个界面入口暂时隐藏；自动采集、存储、只读查询及内部查看实现保留。隐藏状态不挂载面板、不自动请求参与数据。
