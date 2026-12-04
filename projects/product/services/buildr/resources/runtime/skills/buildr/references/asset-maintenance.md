# 资产维护

## Workspace / Organization Root

- Workspace 是 Buildr 组织（Organization/Root）源资产根；`--target` 始终指向 Buildr workspace root，不指向 Service 代码仓。
- 工作空间（Workspace）必须完成 `buildr init`；身份已知时运行 `buildr init --agent <agent> --target <dir> --name <name> --profile <personal|team|company>` 一次完成源资产、运行时（Runtime）文件和最终诊断（Doctor）。身份未知可省略 `--agent`，保留唯一既有受管方式，无既有方式时默认 `agents-standard`；多个不等价方式要求明确选择。仅源资产使用 `init --source-only`，不能与 `--agent` 或 `--adapter` 混用，执行失败也不退回纯源流程。完整初始化的最终诊断（Doctor）通过后继续首次使用交接，而不是默认让用户执行 `project create`：用普通语言说明工作空间（Workspace）承载共同事实，项目（Project）承载业务目标，服务（Service）承担实现职责，代码库实例（Repository Instance）定位实际代码；多个服务可共用一份代码。没有 Project 时询问要管理的业务、产品、系统、长期工作或已有 repo；唯一 Project 没有 Service 时说明 Service 只在代码仓、应用、模块或可执行资产存在时需要，并询问接入还是直接开始；唯一范围时直接邀请第一项工作目标；多个候选时只问消除范围歧义的最少问题。不要创建 `WELCOME.md`、持久 checklist 或固定教学 Rule。用户已经给出明确目标时连续推进，不为展示教学中断工作。
- 普通初始化在源资产准备完成后，默认登记到当前产品对应的本机 Buildr Web，再执行运行时（Runtime）准备；已有登记直接复用，不启动网页或转移另一渠道的归属。`init --source-only` 不登记本机列表或建立网页管理归属。登记失败保留源资产，按具体原因修复后重试原初始化；后续运行时（Runtime）失败保留已成立登记，使用输出的 `sync` 指引接续，不要求重复初始化或手动添加。用户需要网页配置时，打开已登记的工作空间（Workspace），先选择工作空间（Workspace），再在“项目”“服务”“代码库”页面维护相应范围；用户只在智能体（Agent）工具中工作时无需打开网页。
- 实际存在的 `AGENTS.md` 是用户自有规则入口，按组织根、项目或服务作用域发现；Buildr 初始化、更新和同步不创建根规则文件，也不插入或恢复默认段。`projects/manifest.yml` 是项目清单（Project Registry）。

## Project

- 创建或修复项目（Project）和服务（Service）必须来自用户目标、已有源资产或具体诊断。先用 `buildr assets inspect` 核对当前清单，通过 `buildr help assets` 读取合法输入，再使用 `assets create project`、`assets register project` 与明确的服务（Service）关联。独立项目（Project）资产仓的兼容创建入口仍为 `buildr project create --repo`，具体参数以帮助为准；集成分支（Integration Branch）是稳定目标，不是当前检出分支。
- `currentBranch`、HEAD、dirty、upstream、ahead/behind 和实际 remote URL 由 doctor/app 实时观察，不写入 Domain；分支偏移可能是合法任务状态，任何 checkout、stash、merge 或 remote 修改前都核对任务、clean 状态、ownership 和授权，不盲目纠正。
- `projects/manifest.yml` v1 只兼容读取；使用 canonical `buildr sync <agent>` 迁移，不手工编造 UUID 或由页面静默迁移。`buildr web` 可查看 Project/Git 状态并受控修改 `name`、`description`；项目登记及关联可通过全局资产界面维护；Git 克隆仍由智能体根据明确来源执行。
- 项目（Project）可按需维护 `verification.yml`，测试建设与登记直接由 `project-testing` 负责；选择、实际执行及报告交给 `project-verification`，不设独立声明接入技能（Skill）。`preparation.yml` 只声明当前项目或服务的真实准备入口，按[准备声明维护](preparation-declarations.md)核对与维护。初始化、项目或服务登记、只读读取和诊断均不自动写入声明；只有已获授权的实际维护才更新长期事实。

## 遗留 Practices

- Practices 不再是独立 Buildr 资产类型；已有 workspace 或 Project `practices/` 是用户保留数据，不得自动读取、迁移、覆盖或删除，也不得因其存在阻塞正常命令。
- 用户决定整理时，先人工审阅内容语义：约束和值守边界迁移到对应作用域的 `AGENTS.md`，可复用专业动作和操作流程迁移为 Skill，产品事实、需求和变更迁移为 OpenSpec，其他说明保留为普通 docs。
- 不根据文件名或正文猜测迁移类别；用户确认内容已经妥善归类且目录为空后，才由用户自行决定是否删除遗留目录。

## 服务与代码库

项目（Project）通过 `projects/manifest.yml` 的 `serviceIds` 引用服务（Service）；全局 `services/manifest.yml` 中每个服务只引用一个 `repositoryId`，多个服务可以共用代码库实例（Repository Instance）。实例的来源、远端和集成分支在 `repositories/manifest.yml` 维护。新代码库使用 git 来源并对应真实 Git 根目录；工作空间自身仓库使用路径 `.`，服务子目录写入 `modulePath`。已有本地仓库允许不声明远端；旧 workspace 来源只兼容读取，不虚构 Git 地址或集成分支。

先运行 `buildr assets inspect --target <workspace> --json` 读取当前对象、版本和引用；这不是 Git 状态检查。界面服务与代码库列表分别使用 `/api/v1/services`、`/api/v1/repositories`；单仓库状态通过 `/api/v1/repositories/:id/status` 按需读取，完整关系接口不扫描 Git。新目录流程的服务规则位于实际服务目录；旧 `services/<code>/AGENTS.md` 保留兼容读取，代码目录的实际规则继续适用。结合任务明确选择项目业务上下文，不把所有引用项目的规则自动拼接，也不按当前目录猜测业务归属。

### 维护登记与关联

使用 `buildr help assets` 查询动作、合法输入与最小示例，不从旧文字复制字段。写入包含刚读取的 `revision`，成功后使用返回的新版本；冲突后重读并重新判断。创建代码库只登记来源，界面保存不代表已克隆。关联时提交完整的服务（Service）集合，解除只移除项目引用，保留服务和代码。

旧项目内服务清单可兼容读取；`migrationRequired` 为 true 时先检查转换后的身份、重复代码与实际目录，再显式执行 `buildr assets migrate --target <workspace> --input <json-file> --json`。迁移保留旧标识及代码位置，不按相同 Git 地址合并实例，不搬动代码。旧项目中的服务代码重名时，在迁移输入中明确提供 `codeMappings`，以旧 `project/service` 为键、新全局代码为值；核对映射后再写入。旧 `service create <project>/<service>` 仅用于尚未迁移的工作空间；迁移后使用全局资产入口。

移除项目、服务或未被引用的代码库登记使用 `buildr assets remove <project|service|repository> <id> --target <workspace> --input <json-file> --json`，输入只包含当前 `revision`。先说明受影响引用；移除只取消登记及关系，保留代码、文件与历史任务。核对返回清单确认对象及相关引用已移除，不把文件保留误报为删除失败。

旧 workspace 子目录登记需要归并时，先核对实际 Git 根和模块目录，再执行 `buildr assets normalize --target <workspace> --input <json-file> --json`，输入包含当前 `revision`。动作按真实根归并仓库并重算服务 `modulePath`，保留服务身份，不按相同远端合并不同目录。失败时保留原声明；成功后核对仓库数量、模块定位和旧服务文档。

服务编辑可以同时登记新代码库；合法组合以命令帮助为准。新登记和服务引用在同一事务保存，失败不留部分登记，取消草稿不写入。

### 已有目录与新建

先通过 `project-candidates`、`service-candidates` 或 `repository-candidates` 读取真实目录候选，按 `buildr help assets` 提交对应观察值；目录变化后重新核对，不能猜测或复用陈旧观察。选择已有服务目录或明确新建位置时，系统解析代码库及模块路径，未准备的代码库不得报告为可用。

目录登记保留外部绝对路径，不执行克隆、搬迁或远端改写。被服务引用的代码库必须先调整引用再移除。

技能网页支持选择 `skills/` 下未登记目录，或新建本地技能；通过命令重新登记保留目录时使用 `skills add --source <原目录>`。移除只取消登记，已有投射需另行同步，不声称其他会话已卸载。永久删除代码和文件属于未来独立功能；兼容的 `assets delete` 仍只取消登记，不可作为永久删除入口。

### 修改代码库声明

使用 `assets update repository` 更新声明，当前可写字段及省略、清空语义由 `buildr help assets` 说明。稳定身份与服务引用保持不变；无远端的本地仓库也能独立设置集成分支（Integration Branch）。

查看和编辑时通过 `/api/v1/repositories/:id/local-config` 读取真实本地远端配置，不从声明缺失推断本地未配置；已声明目标与实际不一致时分别展示，不能把当前任务分支当作集成分支。读取不写回清单。

保存不执行 Git 写入。读取单仓库状态中的 `alignment` 与实际值，核对远端、根目录和服务模块；`pending` 表示尚需对齐，当前分支不同不自动要求切换。需要改远端、克隆或搬迁时先说明具体动作与影响，在相应授权内执行，保留原代码与未提交内容。后续工作树（Worktree）未显式指定起点时使用声明的集成分支，明确任务起点优先。

### 准备真实代码

1. 沿项目引用、服务的 `repositoryId` 和可选模块目录定位目标实例；声明缺失时先从用户明确输入或可信源补齐 Git 地址与集成分支，不猜测。
2. 核对目标位置和真实 Git 边界。新受管实例默认使用 `repositories/<code>/`，创建输入可用 `path` 指定工作空间根、内部目录或外部绝对路径；已有实例沿用声明位置，附接目录不因登记获得内容所有权。
3. 已登记而代码缺失时，在当前任务授权内验证远端分支，克隆到空的目标位置；先暂存后发布，失败保留可核对结果。来源、权限或分支问题只阻止依赖该实例的工作。
4. 目录已经存在时核对来源、分支和未提交内容；身份不符就停止相关写入。不得覆盖、清空、丢弃改动或为了匹配声明擅自切换共享目录分支。
5. 验证实际目录、来源、当前提交和分支，说明已准备或失败事实。并行研发按任务使用隔离工作位置；当前任务分支不覆盖稳定集成分支声明。

本地检出目录（Checkout）是代码库实例落地的位置，不另建长期业务对象。规则（Rule）保护身份、授权与内容边界；以上过程由技能（Skill）指导智能体（Agent）按真实现场执行。

## Builtins

- 不再安装通用核心规则或要求根默认区块；规则（Rule）由用户通过实际 `AGENTS.md` 维护，技能（Skill）和命令（Command）继续按各自清单管理。
- 查看 workspace 内置能力状态：`buildr builtin list --target <dir> --json` 或最终 doctor。
- 卸载 optional 内置能力：`buildr builtin uninstall <id> --target <dir>`；required 能力不能卸载。
- 恢复 optional 内置能力：`buildr builtin restore <id> --target <dir>`。该命令表示用户已确认放弃此 Builtin 的本地修改；若当前 Builtin 声明 predecessor，只能接管 manifest 可证明为 Buildr-managed 且路径匹配 package 声明的旧 identity，ownership 不明或目标冲突时仍须停止。replacement source 恢复后继续运行 `buildr sync <agent> --target <dir>` 收敛当前 Agent runtime，不要求用户手工移动 Skill 目录。

## Components
- Component 是 workspace 级统一生命周期单元；当前不支持 Project/Service Component。registry 为 `components/manifest.yml`，成员由 installed `component.yml` 唯一声明。
- 官方组件（Component）的补充内容（Contributions）和官方命令目录（Command Catalog）原文与官方技能（Skill）、能力契约（Contract）共同存放于 `~/.buildr/resources/`；已安装 `component.yml` 通过 `memberResources` 保存可移植引用，采用及完整性记录、根命令选择、项目要求（Project Requirements）及本机观察仍留在工作空间（Workspace）。普通同步在校验旧回执后清理未修改官方副本及空目录；定制、未知文件和自有组件正文保留。迁移后使用支持该引用的 Buildr，不用旧版管理。
- Component 必须自证 definition、全部成员 integrity、唯一 ownership 和 Skill Contribution 完整性；不能注册或注入 runtime adapter、runtime hook、可执行 member 或 registry patch。验证通过的 Contribution 只作为通用 runtime source input。
- Sidebar 是对外部能力的独立、可卸载增强；Skill Contribution 是其 runtime 组合机制。外部 Skill 源必须保持上游正文，Buildr 增强只进入 Agent runtime 派生版本，不在 `skills/buildr/` 维护外部 fork。
- 用户明确说“作为 Component”时，即使只有一个成员也走 Component；用户明确要单项 Skill 或 Command 时走单项入口。
- 用户只说“安装 X”时，先读取权威来源并识别会安装的资源；跨资产类型或需要统一版本、更新、卸载时创建或选择 Component，组成不明时继续调查，不让 CLI 猜测。
- 安装前用 `buildr component list/check --target <dir> --json` 核对来源、版本、成员和 integrity；执行 `buildr component install <id> --agent <agent> --target <dir>`。
- 用户只说“卸载 X”时，先查询 registry、ownership 和 `component check`。若 X 是 Component 或其成员，不得调用单项删除命令。
- 卸载前展示 Component id、source、version、workspace scope、将删除的 Skills、Command collections 和当前 Agent runtime 投射，并说明不会删除本机外部 CLI 或任何 Project 内容；取得用户针对该完整范围的明确确认。已有确认覆盖完全相同范围时直接继续。
- 只有完整范围已获用户明确确认才运行 `buildr component uninstall <id> --agent <agent> --target <dir> [--reason <text>]`；拒绝、未确认或范围变化时不得写入。
- install/uninstall 必须完成指定 Agent runtime reconcile 和最终 doctor；仍有 error 时不得报告完成。

## Rules

- Rules 源资产是当前 scope 的 `AGENTS.md`，按组织根、项目、服务逐层发现和读取；不再有 `rules/manifest.yml`、规则登记命令或组件 `members.rules` 成员类型。
- Rules 控制 Agent 的价值观、边界和约束；Skills 封装可复用的专业动作和操作流程。
- Rule 和 Skill 不以“是否必须加载”作为本质区分；Rule 描述是 Agent 判断规则语义相关性的索引，不是路径或角色路由表。
- Agent runtime adapter 按“scope 祖先链 + scope 子树”发现和投射 `AGENTS.md`，不替 Agent 判断 optional Rule 与任务的语义相关性，也不使用预设 role/path 路由。
- 新增或修改规则直接编辑对应作用域（Scope）的 `AGENTS.md`。旧默认区块不会被同步修复或删除；仅在用户明确授权清理时移除，并保留需要的自有约定。
- root/Organization、Project 与 Service 规则都通过各自目录的 `AGENTS.md` 维护；更具体作用域的规则补充而不削弱上层。
- 既有 `rules/manifest.yml` 与 `rules/*.md` 只保留为兼容文件，不再被登记、加载或删除；doctor 会提示迁移到 `AGENTS.md`，不阻断其他工作。
- 需要投射到智能体运行时（Agent Runtime）时，运行 `buildr rules render <agent> --scope <workspace-relative-path> --target <dir>`；身份未知可省略。标准适配器（Adapter）原生使用 `AGENTS.md`，Claude Code 使用逐源桥接，Cursor/Qoder/TRAE 使用作用域内厂商规则（Rule），TRAE Work/WorkBuddy 使用根引用桥接。本机查询与诊断见[运行时维护](runtime.md)；具体路径、刷新前置条件和兼容依据见[在线适配参考](https://github.com/BuildrAI/Buildr/blob/main/projects/product/services/buildr/docs/agent-runtime-adapters.md)。文件准备不证明当前会话加载，不维护品牌通过等级或历史冒烟状态。
## Commands

- Commands 分为三层：workspace `commands/manifest.yml` 与 `commands/**/manifest.yml` 是唯一 catalog definition source，Project `commands.yml` 只保存 requirement references，实际 binary/version/login 属于 user/machine environment。
- 新增或替换 catalog definition 用 `buildr commands add`，删除用 `buildr commands remove`；`--collection <path>` 选择嵌套 collection。Component-owned collection 只能通过 Component 生命周期维护，删除最后一个仍被 Project 引用的 definition 会整次零写入。
- 用户说明某个 Project 需要工具时，只在 `projects/<project>/commands.yml` 维护 `id`、`required`、可选 `version` 和 `purpose`；不得复制 executable、version probe 或 install hint。
- doctor 已聚合 Commands 分层检查；单 Project 使用 `buildr commands check --project <project> --target <dir> --json`，跨 Project 重复传入 `--project`，无 Project context 只检查 workspace defaults。
- Commands 只声明和检查，不渲染到 Agent runtime、不安装 binary，也不保存 token、cookie、登录态、license 或个人配置。
- machine observation 不满足 requirement 时，按 catalog `installHint` 或官方链接说明差异；安装、升级和登录配置必须取得用户授权。

## Skills

- 工作空间（Workspace）的 `skills/manifest.yml` 管理采用与绑定；组织自有技能（Skill）源位于空间 `skills/`，官方源通过清单中的 `resource` 引用共享资源集 `~/.buildr/resources/`。不要手工编辑共享官方资源或生成入口。项目能力上下文 `capabilities.yml` 已退役，不再生成或消费；Doctor 对已有文件只读提示；同步自动清理确认安全的空需求/绑定及技能名单配置，非空或异常文件保留。项目适用边界由技能说明和项目规则表达。
- 定制非组件管理的共享官方技能（Skill）时，核对影响后用 `skills add <id> --source <已核实的完整共享目录> --replace --target <workspace>` 建立当前空间副本，再修改与同步。保留原资产身份、绑定及附件，来源转为本空间维护；组件成员仍由组件维护入口负责，不编辑共享库。
- 本地作者型 Skill 可以只适用于某个 Project，但内容仍在 workspace 维护，由技能说明和项目规则表达业务范围；远端发布型 Skill 适合已发布或外部维护的 Skill。
- Buildr 随包场景化流程通过 workspace Skills 承载；Agent 价值观、边界和约束由 `AGENTS.md` 承载。
- 本地作者型：`buildr skills add [<id>] --source <skill-dir> --target <workspace>`；移除登记用 `buildr skills remove <id> --target <workspace>`，保留本地源目录和全部文件；组件受管技能继续走组件维护入口，不能借此删除成员。旧 `--scope .` 只作 deprecated 兼容；Project scope 已不受支持。
- 本地作者型和 package Skill 的完整源目录可包含 `SKILL.md` 以及 `agents/`、`assets/`、`examples/`、`references/`、`scripts/`、`templates/`；render 保留随附文件的原始字节与 owner executable 状态，只有 `SKILL.md` 会注入 managed marker、contributions、capability bindings 和 adapter context。
- 通用技能（Skill）省略 `runtimes`，不展开有限品牌列表；用户明确范围按真实 `runtimeId` 判断，未知身份不获得品牌专属许可。维护时仅把可识别的历史产品完整七品牌列表升级为通用，保留用户缩小的列表、绑定与卸载状态。
- 通用技能（Skill）及 Codex 发布只要求有效 `SKILL.md`，`name` 与 `description` 承担发现和路由。Codex 宿主资料（Host Profile）只校验已有的可选 `agents/openai.yaml`；缺失不阻塞、不生成也不反写，其他宿主保留但不解释。标准适配器（Adapter）没有厂商元数据（Vendor Metadata）要求。模板或脚本始终从当前运行时（Runtime）技能入口所在目录解析相对路径。
- Provider/consumer 声明使用可重复的 `--provides <capability>@<version>` 和 `--requires <capability>@<version>:<required|optional>`；显式选择用 `buildr skills bind <capability>@<version> --provider <skill-id> --scope <scope> --target <dir>`，取消选择用 `skills unbind`。
- 远端发布型：先用 `buildr skills add <id> --remote-source <url> --target <workspace>` 登记；解析出确定安装源后用 `--resolved-source <url> --replace` 更新。
- `--resolved-kind` 默认 `skill-url`，表示 URL 内容是 raw `SKILL.md`；`--version`、`--integrity` 和 `--ignore-unsupported` 等细节按 CLI 帮助和 manifest 补齐。
- 当前工作目录使用 Skill 时运行 `buildr skills render <agent> --destination workspace --target <workspace>`；用户明确要求所有 workspace 共享时才运行 `--destination user`。省略 destination 默认 workspace；`init`、`sync` 和组合 `render` 不隐式写用户层。`buildr skill install <agent>` 只安装或修复 Buildr 产品入口 Skill。
- render 在任何写入前检查 workspace/user roots、receipts 与完整目录 inventory；`equivalent_external`、`foreign_owner`、`name_conflict` 阻止整次 mutation。首版不自动 adopt/transfer，`--replace` 也不能取得外部 ownership。
- legacy `projects/<project>/skills/` 已不受支持，当前 Buildr 不提供自动迁移。升级前使用旧版本完成迁移，或人工审阅后把 source 整理到 workspace `skills/`；当前命令不得复制、合并、改写或删除这些 bytes。
- render 结果分三类：本地源由 Buildr 安装，已解析远端源由 Buildr 安装，未解析远端信息源由 Buildr 生成 Agent 可读安装说明并要求 Agent 处理。
- 标准共享根采用 `.agents/skills/<skill-id>/` 一级目录，即使源目录嵌套也不改变随附文件的相对路径；其他厂商根保留原布局。所有标准共享文件（包括 Cursor/TRAE 技能）共用 `agents-standard` 所有权回执（Ownership Receipt）。旧品牌回执（Receipt）和嵌套目录仅在完整归属、内容、权限一致时迁移；漂移、未知用户文件、多份证据或新目标冲突时整组零写入，保留现场。迁移后不要用旧版 Buildr 管理，回退需要完整的操作前文件与回执（Receipt）备份。
- 源删除、卸载和重复投射只清理仍匹配回执（Receipt）的文件；共享根中其他品牌仍有启用来源的技能（Skill）不被误删，品牌限制导致共享正文或能力绑定（Capability Binding）不同时必须报告冲突。`resolved.kind: skill-url` 仍只表示单个原始 `SKILL.md`，不得推测 URL 邻近目录。

## 安装与更新

用户在网页更新时，一次确认后自动完成安装、维护已有启动器（Launcher）、网页交接、全部本来源已登记工作空间（Workspace）准备和诊断（Doctor）。页面按目录保留实际结果；失败只重试对应目录，不要求用户理解同步或投射。目录选择后可直接初始化并准备，重复添加复用身份。官方资源的完整性、采用身份与入口漂移由诊断（Doctor）核对；版本及内容身份只保存在内部元数据。更新完整替换官方共享目录并清理旧文件；失败空间恢复后按最新版重新准备，不依赖旧资源。组织自有与定制内容仍保留在工作空间。当前未增加智能体（Agent）发起更新的页面联动。以下命令行（CLI）指引保留独立入口的既有行为。

用户要求安装 Buildr 时，从 npm 官方仓库查询 `@buildr-ai/buildr` 的实际标签、版本与 `engines.node`，说明正式版（GA）和候选版（RC），按用户明确选择安装；不把仍带预发布标识的 `latest` 当成正式版。验证命令入口与 Buildr Web，包内已经包含网页。按用户要求的完整上手路径安装 macOS / Windows 启动器（Launcher）时，执行 `buildr web launcher install` 并核对同一安装、Node.js 与包入口；用户只要求命令行安装时不追加图形入口，不写未知工作目录。

用户要求“更新 Buildr”或“同步 Buildr”时，以及完整检查 Buildr 安装状态时，先运行 `buildr update check --json`，说明 `stable` 的 GA 正式版和 `candidate` 的 RC 候选版。用户尚未选择时，询问更新轨道或暂不更新；已有明确选择且范围未变时直接继续，不得自动切轨或降级。

按用户选择运行 `buildr update --track stable|candidate`；成功后重新解析当前入口，再执行 `buildr skill install <agent> --target <dir>`。用户明确要求“只更新 CLI”时不追加技能安装、工作空间（Workspace）同步或诊断。更新受阻时保留实际效果，不用旧 CLI 继续安装技能（Skill）。产品更新包含包内 Buildr Web；工作空间（Workspace）采用新版源资产与投射还需在已授权范围继续 `sync`，分别确认产品版本、网页和最终诊断（Doctor）；若受 Git 管理的工作空间在更新或同步中改写了受跟踪的受管清单与回执文件（如 `skills/manifest.yml`、`.buildr/builtin-receipts.json` 等），须继续按下方[工作空间更新与检出变化](#工作空间更新与检出变化)完成 Git 收尾或向用户汇报，不得在 Doctor 通过后停在脏工作区。

npm 更新会自动将同一安装槽位（Installation Slot）中正在运行的旧版 Buildr Web 切换到新版，无需让用户再次打开启动器（Launcher），也不为交接安装启动器（Launcher）。交接由新版独立进程完成；没有运行实例时不额外启动，开发版与其他安装实例保持独立。更新前说明网页会短暂中断，旧服务中未完成的生成可能取消。读取更新结果中的 `webUpdate`：`not-running` 表示未运行，`current` 表示已是当前版，`restarted` 表示已核实新版服务就绪，`failed` 表示交接失败；再运行 `buildr installation status --json` 核对实际运行版本，安装成功与交接成功分别报告。旧版仍在运行或结果未确认时，保留已成功的安装，按原因恢复交接；同轨道再次更新可恢复遗留交接，不重复安装已是当前版本的软件包。不使用 kill 等强杀方式，不把交接已发起、调用方中断或服务已更新当成浏览器页面代码已刷新。

## 工作空间更新与检出变化

用户要求“更新 workspace”或“同步 workspace”时，核对真实工作空间、宿主与 Git 目标。确需从上游更新代码时，按 `buildr.git-operations/v1` 核对对应授权和真实上游。有分叉或未结束操作时保留现场，处理得到安全证据和原有授权的部分。已有同一范围授权时继续资产同步，不重复询问同步。

### 同步后受管清单与回执的 Git 收尾

受 Git 管理的工作空间因 `buildr sync` 或更新 Buildr 改写了受 Git 跟踪的受管清单与回执文件（如 `skills/manifest.yml`、`.buildr/builtin-receipts.json` 等）时，不能在同步与 Doctor 通过后就停在脏工作区，也不得把这些变动遗留为无人认领的孤儿改动。同步完成后必须核对工作区真实 Git 状态并按两类现场处置：

- **工作区改动仅限本次同步改写的受管清单与回执**：在已有同步或交付授权内，按下方复核流程核验精确路径后，通过 `git-operations` 直接提交收尾（获推送授权时一并推送）并回读真实 Git 状态；未获提交或推送授权时，显式列出本次同步改写的受管文件清单请求用户确认，不自行推断或扩大 Git 写入授权。
- **工作区同时混有其他本地未提交业务改动**：明确列出并区分“本次同步改写的受管清单与回执”与“工作区原有本地未提交业务改动”，报给用户决定处理方式（如仅精确提交同步产物、合并处理或暂留）。不得擅自混提，也不得静默丢置为孤儿改动，同时保留原有暂存、未暂存与未跟踪内容。

### 当前 Agent 接续 Git 交付

本轮更新由你执行且已有本次资产 Git 交付授权时，按以下顺序连续执行，取得 Git 回读后再报告。同步命令退出非零时也读取完整 JSON，局部跳过不否定已成立的独立结果。

1. 在当前任务已核对的资料目录保存一次 `buildr sync <agent> --target <workspace> --json` 的标准输出。读取 `handoff.workspace`、`source`、`updateId` 和 `actions`。将同一次结果保留在任务内，任务恢复、重开工作空间或结果未知时优先读取原结果。没有旧结果时使用 `buildr code git-attention --target <workspace> --json` 从实际现场查找未结束操作和待核对提交。
2. 对原结果执行 `buildr sync review --target <workspace> --input <原同步结果文件> --json`。核对实体为当前目标。由复核命令解释文件内容凭据。`digest` 使用 Buildr 的路径指纹格式。对 `ready-for-closeout` 先按上方两类现场核对工作区是否混有其他本地未提交业务改动：改动仅限本次同步路径时，直接沿 `git-operations`、`task-finish` 或项目已选 Git 交付入口接续，重验目标、授权、身份及待推范围，仅提交列出的本次路径；混有其他本地未提交业务改动时，先明确列出区分并报给用户决定，不擅自混提，仅在用户确认仅精确提交本次同步路径后再继续。已有暂存和草稿从实际 Git 回读并保留。验收远端时读取真实目标引用，不能用「同步成功」代替。
3. 对 `blocked-operation` 读取该工作树的准确操作、冲突路径、待应用提交和上游。只有本次授权明确且可证明安全才用项目已选入口接续。内容归属改变、旧结果对应的 Git 引用已变化或结果未知时，先回读是否已交付，不重复提交或推送。只就真正需要授权或取舍的对象请示。独立且已获授权的对象继续。
4. 同一动作以 `actionId` 对账并使用当前观察。小心保留已完成的效果，避免两轮执行同一提交。所有可执行工作完成后分别说明资产和已回读的 Git 状态。

普通网页更新、启动后台准备，以及缺 Git 写入授权的更新只返回结构化事实；缺提交或推送授权的 Agent 更新须显式列出同步改写的受管清单与回执路径请求用户确认。会话接续和任务投递本身不传递 Git 写入授权。不得从操作结果、已登录账号、提醒或本机权限推断仓库写入授权。

任一提供者（Provider）返回 `treeChanged: true` 后，对相关工作空间（Workspace）执行当前智能体（Agent）的 Doctor。协作者的 upstream 提交属于普通更新；本地没有协作者任务是正常事实，不能按作者、HEAD、脏目录或投射漂移补造任务或交付记录。

Doctor 只指向当前智能体（Agent）受管源或运行时投射陈旧时，执行一次适用的 `buildr sync` 并消费最终诊断；仅在缺少该范围授权时询问用户是否由 Agent 立即同步，并提供准确手动命令作为备选。同步若改写了受 Git 跟踪的受管清单或回执，同样按上方「同步后受管清单与回执的 Git 收尾」处置，不在 Doctor 通过后遗留脏工作区。包含 CLI、组件（Component）、命令（Command）、Git 或其他问题时，分别交给对应所有者，不能把一次同步称为完整修复。当前 session 是否重新发现新资产由 Agent runtime 决定。普通同步不创建任务、工作树（Worktree）、验证或自举证据。

## Agent HOME 与公共缓存占用

新执行优先复用宿主HOME，账号、会话和专属配置通过适配器独立指定；旧私有HOME及兼容例外继续按以下机制维护。HOME发现不包括真实用户主目录，不获得宿主工具或缓存的通用删除权限。项目node_modules仍由对应项目管理，不以重复包数量授权合并或删除。

调查Agent存储时，先核对准确应用数据目录。若该版本提供`agent-service/process/storage-observation.json`，读取其生成时间、`homeStorage.complete`、各对象归属/调查动作和公共缓存策略；这是原维护线程生成的有界元数据快照，不是删除许可。扫描不完整时，大小仅为已观察部分，不能据此声称完整占用或实际释放量。需要当前完整事实时沿产品公开存储inspect能力与实际文件归属继续核对，不复制账号正文。

公共内容对象有视图引用时保留；公共缓存不设容量预算，下载缓存30天、编译加速7天；分类窗口不能绕过当前执行、安装、系统占用、待确认结果或恢复引用。未知HOME大目录须查明创建者和可再生性后，才交给明确工具策略迁移；不能因为目录大或旧就直接删除，也不能把迁移字节当净空间释放。账号、原生会话、宿主Maven仓库、项目依赖与工作成果不统一过期。旧版本可能没有该诊断快照；缺失只说明能力或观测尚未形成，不能当作目录为空。

使用时间核对cache-use观察与当前引用，不把目录mtime当最近使用。首次无历史使用观察时保守重新起算；运行对象的30天从最后视图引用变化起算。有引用的安装依赖/运行环境持续保留；Yarn/uv等可能兼作安装来源的目录，外部引用未查清时不整目录过期。已结束临时测试现场沿原24小时策略，不把业务构建成果仅按目录名或后缀删除。

新增工具无需按包名逐一登记：维护线程从HOME元数据发现npm安装锁，再核验本地归档SRI与安装文件。只有归档一致的安装文件可进入共享，额外配置/账号文件不进入对象池；缺少完整证据会保留并周期复查。发现游标会接续单个大HOME，`componentSharing`给出实际共享、预算延迟、占用或协议/完整性保留原因。新安装改变后自动重新核验，不能把“已发现”说成“已共享”。

未知组件没有只读契约时，共享采用文件系统写时复制，原路径、可写权限和各自修改隔离仍保留；已明确不可变的Buildr运行版本沿用硬链接。平台不支持可靠写时复制则保留并报告，不能用可写硬链接代替。共享字节是成功建立视图的数据量，不是净回收量；APFS逐路径分配不能证明独占共享块，空间验收须另看卷可用及新增对象。
