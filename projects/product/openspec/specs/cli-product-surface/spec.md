# Buildr CLI 产品表面

## Purpose

定义 Buildr CLI 与关联数据标识的 public、legacy compatibility、internal/maintenance 分类、可见性和兼容边界。

## Requirements

### Requirement: Canonical 输出不得推荐 legacy 形式
Buildr MUST NOT 在主帮助、主题帮助、bootstrap canonical 示例、doctor repair command 或当前使用说明中生成或推荐已删除的 Legacy CLI、Project Skill source 或旧 OpenSpec sidecar workflow。仍被其他 canonical specs 明确保留的 deprecated 参数兼容输入 MUST 与 executable command surface 分开描述，不得恢复 `legacy` command 分类。

#### Scenario: Legacy 输入仍被兼容
- **WHEN** 旧 workspace 使用仍由其他 canonical spec 明确保留的 deprecated 参数或数据输入
- **THEN** Buildr MUST 按对应 canonical spec 兼容解析或拒绝，并明确其非 canonical 状态
- **AND** Buildr MUST NOT 因输入兼容而恢复已删除 command、自动 Project Skill 迁移或 `legacy` command surface

#### Scenario: Legacy Project Skill source 不再自动迁移
- **WHEN** 旧 workspace 包含 Project Skill manifest 或用户请求 Project Skill source scope
- **THEN** Buildr MUST fail closed 并说明 workspace 是唯一 Skill source authority
- **AND** 当前 CLI MUST NOT 提供自动复制、合并、删除或迁移 Project Skill source 的 next action
- **AND** diagnostic MAY 要求用户在升级前使用旧版本完成迁移或人工审阅整理

#### Scenario: Unsupported layout is not compatibility surface
- **WHEN** 输入使用 canonical specs 已明确拒绝的 `organizations/<org>/` layout 或新的 Project Skill source scope
- **THEN** Buildr MUST 继续拒绝该输入
- **AND** 产品分类 MUST NOT 将它描述为受支持的 current source surface

#### Scenario: Canonical Skill 帮助使用新模型
- **WHEN** 用户查看 Skills add/remove/render、Project capability 或 runtime destination 帮助
- **THEN** 输出 MUST 将 workspace 说明为唯一 source authority
- **AND** MUST 将 Project 说明为 capability/applicability context
- **AND** MUST 将 user/workspace 说明为 runtime destinations

### Requirement: service create rules 参数仅作为兼容 no-op
Buildr MUST 将 `service create --rules <path>` 保留为 deprecated legacy compatibility no-op，而 Service Rule 的唯一 canonical 入口 MUST 是 Service 目录层级的 `AGENTS.md`。

#### Scenario: 旧调用携带 rules 参数
- **WHEN** Agent 调用 `buildr service create <project>/<service> <repo-ref> --rules <path>`
- **THEN** Buildr MUST 保持不带该参数时的 Service 创建和登记语义
- **AND** Buildr MUST 输出 deprecated 与迁移提示
- **AND** Buildr MUST NOT 读取、验证、复制或持久化 `<path>`，也不得向 Service manifest 写入 rule-source 字段

#### Scenario: Canonical Service help
- **WHEN** 用户查看根帮助、`service create --help`、命令参考或当前产品示例
- **THEN** canonical usage MUST NOT 包含 `--rules`
- **AND** Service 主题说明 MUST 指向目录层级 `AGENTS.md` 约定

### Requirement: Package 命令属于产品维护表面
Buildr MUST 保留 `package check` 与 `package build` 作为产品包校验、构建和发布维护命令，并 MUST NOT 将它们描述为普通 workspace 用户的日常资产管理入口。

#### Scenario: Maintainer discovers package commands
- **WHEN** 产品维护者查看根帮助的维护分区、package 主题帮助或 release checklist
- **THEN** Buildr MUST 提供 `package check` 与 `package build` 的准确用途和用法
- **AND** 两个命令 MUST 继续遵循现有 package manifest、output receipt、integrity 与安全替换契约

#### Scenario: User follows onboarding path
- **WHEN** 普通用户或 Agent 按 quick start、bootstrap 或主 workspace workflow 操作
- **THEN** Buildr MUST NOT 要求运行 `package check` 或 `package build` 才能完成 workspace onboarding 和日常维护

### Requirement: package source identity 不得成为公开资产 id
Buildr MUST 将 `package:<source-id>` 保留为 package manifest `skillSources` 与随包 Skill resolver 之间的内部 source reference，并 MUST NOT 将其作为用户创建的 Skill id、通用 source scheme 或 `skills add` 的公开参数格式推荐。

#### Scenario: Package baseline references bundled source
- **WHEN** Buildr package baseline 使用 `source: package:<source-id>` 引用已声明的 `skillSources`
- **THEN** Buildr MUST 按现有 package manifest 与 runtime 约束解析该引用
- **AND** `<source-id>` MUST 继续只标识随包 source，不改变 Skill 的用户可见 asset id

#### Scenario: Public Skill authoring guidance
- **WHEN** 用户查看 workspace Skill source、Project capability/applicability 或 user/workspace destination 的创建与安装说明
- **THEN** Buildr MUST 只推荐公开支持的 local path、remote source 或 resolved source 模型
- **AND** 说明 MUST NOT 引导用户手工构造 `package:<source-id>` 引用

### Requirement: 产品表面分类必须由验证保护
Buildr 产品验证 MUST 从同一 command metadata authority 验证 executable route、canonical leaf/aggregate help、三类 surface 和 unknown-command candidates 的一致性，防止 help、docs、spec 和实现再次漂移；验证 MUST NOT 仅以固定 command 数量或重复硬编码完整 key 清单保护存量表面。

#### Scenario: Verify retained route discoverability
- **WHEN** 产品验证遍历 command metadata 中的 executable routes
- **THEN** 每个 route MUST 具有唯一 key、合法 surface 和可查询的 canonical help topic
- **AND** 每个声明的 aggregate topic MUST 可以通过 `buildr help <topic...>` 与 `<topic...> --help` 查询

#### Scenario: Verify help and compatibility boundaries
- **WHEN** 产品验证渲染根帮助和当前 CLI Reference
- **THEN** primary、agent-machine 与 maintenance MUST 按 metadata 分区
- **AND** maintenance entries MUST NOT 被硬编码进 primary 区
- **AND** 根帮助 MUST NOT 渲染 Legacy compatibility commands 分组

#### Scenario: Verify compatibility boundaries
- **WHEN** 产品验证调用已删除的 OpenSpec baseline/check 或 Project Skill migration route
- **THEN** 验证 MUST 确认 route 不存在于 executable catalog、help topics、unknown-command candidates 或 public JSON schema registry
- **AND** 每次调用 MUST 返回标准 unknown-command 且保持目标 workspace 零写入

#### Scenario: Verify internal source identity boundary
- **WHEN** package check 或产品测试检查随包 Skill source reference
- **THEN** 验证 MUST 确认 `package:<source-id>` 只能解析 package manifest 已声明的 source
- **AND** 主用户文档与公开 Skill authoring help MUST NOT 把该引用描述为用户 asset id

### Requirement: CLI 必须公开自身版本 identity
Buildr CLI MUST 提供无需 workspace、网络或 Git 状态即可读取当前实际执行 package identity 的版本入口。

#### Scenario: 使用全局版本参数
- **WHEN** 用户运行 `buildr --version` 或 `buildr -V`
- **THEN** Buildr MUST 向 stdout 输出当前 CLI package 的 semver version
- **AND** 命令 MUST 以 0 退出且不读取或修改 workspace

#### Scenario: 使用 version 命令
- **WHEN** 用户运行 `buildr version`
- **THEN** Buildr MUST 输出与 `buildr --version` 相同的当前 package version
- **AND** checkout 与 npm tarball 入口 MUST 对相同 candidate tree 输出相同值

### Requirement: CLI 帮助入口必须支持命令式主题查询
Buildr CLI MUST 让 `help <command...>` 与既有 `<command...> --help`、`<command...> -h` 共享同一 canonical topic；所有 retained executable leaf command 及 metadata 明确声明的 aggregate command group MUST 可查询，且 topic identity MUST 来自同一 command authority。

#### Scenario: 查询一级命令帮助
- **WHEN** 用户运行 `buildr help doctor`
- **THEN** Buildr MUST 输出与 `buildr doctor --help` 相同的 canonical doctor 帮助
- **AND** 命令 MUST 以 0 退出且无 workspace 副作用

#### Scenario: 查询嵌套命令帮助
- **WHEN** 用户运行 `buildr help component install`
- **THEN** Buildr MUST 输出与 `buildr component install --help` 相同的 canonical topic
- **AND** 帮助 MUST NOT 回退到不相关的根帮助

#### Scenario: 查询聚合命令帮助
- **WHEN** 用户运行 `buildr help task finish` 或 `buildr task finish --help`
- **THEN** Buildr MUST 输出只列出 canonical `run|inspect` 的 Task Finish aggregate topic
- **AND** 命令 MUST 以 0 退出且不得创建或修改 finish run

#### Scenario: 遍历 retained leaf topics
- **WHEN** 产品验证对 command metadata 中每个 executable key 调用 `buildr help <key>`
- **THEN** 每个调用 MUST 返回该 key 的 canonical topic 并以 0 退出
- **AND** 不得存在可执行但无法通过 help 发现的 retained route

### Requirement: 未知命令必须返回简洁可操作诊断
Buildr CLI MUST 对无法匹配的命令返回稳定非零退出码、未知输入和可执行下一步，而不是默认输出完整 legacy usage。

#### Scenario: 未知命令存在相近候选
- **WHEN** 用户运行拼写接近公开命令的未知输入
- **THEN** Buildr MUST 在 stderr 标识未知命令并给出有限的相近 canonical 命令建议
- **AND** Buildr MUST 提示通过 `buildr --help` 查看完整帮助并以 2 退出

#### Scenario: 未知 help topic
- **WHEN** 用户运行 `buildr help <unknown-topic>`
- **THEN** Buildr MUST 报告未知 help topic 而不是静默显示根帮助
- **AND** diagnostics MUST 保持零 workspace 副作用

#### Scenario: 不占用小写 v
- **WHEN** 用户运行 `buildr -v`
- **THEN** Buildr MUST NOT 将其解释为 version
- **AND** Buildr MUST 以未知 option 诊断失败，为未来 verbose 语义保留该短参数

### Requirement: Skills CLI 明确区分 workspace source 与 render destination
Skills CLI MUST 将 workspace 作为唯一 source authority，并 MUST 使用 `--destination user|workspace` 表达 runtime 投射位置。Project Skill source scope MUST 被拒绝，且当前 CLI MUST NOT 提供自动迁移入口。

#### Scenario: skills add/remove canonical help
- **WHEN** 用户查看 `skills add` 或 `skills remove` 帮助
- **THEN** canonical usage MUST 只要求 Buildr workspace target
- **AND** MUST NOT 推荐 Project source scope

#### Scenario: skills render canonical help
- **WHEN** 用户查看 `skills render` 帮助
- **THEN** CLI MUST 解释 `--target` 是 source workspace
- **AND** MUST 解释 `--destination workspace` 写当前工作目录 runtime、`--destination user` 写当前 Agent 用户层
- **AND** 省略 destination 的兼容默认 MUST 为 `workspace`

#### Scenario: legacy Project scope
- **WHEN** 用户执行带 `--scope projects/<project>` 的 Skills 命令
- **THEN** CLI MUST 返回结构化 breaking diagnostic
- **AND** diagnostic MUST NOT 包含当前版本可执行的 Project Skill migration command

### Requirement: Skill 冲突输出使用稳定机器契约
Skills render、sync、runtime check 和 doctor MUST 使用稳定 diagnostics 表达 Buildr 管理 Skill 的 identity、ownership、内容和已观察冲突，并 MUST 使用独立 assurance metadata 表达 runtime inventory 的可见性上限。

#### Scenario: 同名冲突 JSON
- **WHEN** JSON mode 检测到 Buildr 管理候选 Skill 的名称冲突
- **THEN** finding MUST 包含 candidate skillId、asset/source identity、destination、observed entries、ownership、digests、inventory evidence 和 nextActions
- **AND** MUST 使用稳定 reason，例如 `name_conflict`、`foreign_owner` 或 `equivalent_external`

#### Scenario: Partial inventory JSON
- **WHEN** adapter inventory 只能部分观察 Agent Skills 集
- **THEN** runtime scope MUST 返回 `skillInventoryEvidence.evidence: partial` 和 `opaqueSources`
- **AND** doctor health summary MUST NOT 将该 assurance metadata 计为 warning、error 或 actionable finding

#### Scenario: 冲突导致零写入
- **WHEN** 任一 Buildr 管理候选 finding 为 blocking
- **THEN** command MUST 以非零状态结束并报告 `mutationApplied: false`
- **AND** MUST NOT 只更新未冲突候选

### Requirement: Commands CLI 显式表达 task context
Buildr CLI MUST 让 Commands catalog 维护与 Project requirement/machine check context 在帮助、参数和 JSON 中可区分。

#### Scenario: Commands help
- **WHEN** 用户查看根帮助或 Commands 主题帮助
- **THEN** CLI MUST 将 `commands add/remove` 描述为 workspace catalog 维护
- **AND** MUST 将 Project requirement 维护描述为引用管理
- **AND** MUST 将 `commands check --project <id>` 描述为 context-aware machine check

#### Scenario: Commands check JSON
- **WHEN** Agent 请求 Commands JSON 输出
- **THEN** JSON MUST 分离 `catalog`、`requirements`、`effectiveConstraints`、`observations` 和 `findings`
- **AND** 每项 MUST 提供稳定 ID、provenance 和 reason code

#### Scenario: 无效 Project context
- **WHEN** 用户提供未登记、重复或不安全的 Project id
- **THEN** CLI MUST 在执行 version probe 前失败
- **AND** MUST 输出可操作诊断且不得修改任何 source 或 machine state

#### Scenario: Legacy version constraint guidance
- **WHEN** CLI 读取把 requirement version constraint 保存在旧 catalog definition 的兼容输入
- **THEN** canonical 输出 MUST 说明其 workspace default requirement 语义或迁移路径
- **AND** MUST NOT 将其静默复制到每个 Project

### Requirement: Project CLI 必须使用 canonical Domain 术语
Buildr CLI MUST expose Project creation and diagnostics using `code`, `name`, source and integration branch terminology while preserving explicit legacy input compatibility.

#### Scenario: Project create help
- **WHEN** 用户运行 `buildr project create --help`
- **THEN** help MUST document `--name`, `--description`, `--repo`, `--remote` and `--integration-branch`
- **AND** help MUST explain workspace versus Git source and MUST NOT call integration branch the current branch

#### Scenario: Legacy title input
- **WHEN** an existing automation uses `--title`
- **THEN** CLI MUST accept it as compatibility input and map it to Project `name`
- **AND** canonical output and examples MUST use `--name`

#### Scenario: App help includes Project boundary
- **WHEN** 用户运行 `buildr web --help`
- **THEN** help MUST mention Project list/detail and low-risk name/description edits
- **AND** help MUST state that Project creation is prompt-only and Git state changes are not performed by the UI

### Requirement: Project JSON 输出必须区分声明与观察
Buildr CLI and doctor JSON MUST expose canonical Project identity, declared source and observed Git state as separate objects.

#### Scenario: Canonical Project JSON
- **WHEN** Agent requests JSON diagnostics for a v2 registry
- **THEN** each Project MUST expose id, workspaceId, code, name, description and source
- **AND** observed Git fields MUST NOT appear inside source or persisted Domain fields

#### Scenario: Compatibility Project JSON
- **WHEN** Agent requests diagnostics for a readable v1 registry
- **THEN** output MUST mark migration required and expose a canonical next action
- **AND** MUST NOT claim that generated compatibility identity has been persisted

### Requirement: Service CLI 必须使用 canonical Domain 术语
Service CLI MUST 使用 `code`、`name`、`description`、`type`、`source` 与 `integrationBranch` 表达 canonical Domain，并兼容旧参数。

#### Scenario: 查看 service create 帮助
- **WHEN** 用户查询 `service create` 帮助
- **THEN** canonical usage MUST 展示 `--name`、`--description`、`--type` 与 `--integration-branch`
- **AND** `--branch` MUST 只作为兼容别名说明

#### Scenario: 创建 Service JSON 输出
- **WHEN** Agent 使用 JSON 输出创建或登记 Service
- **THEN** 输出 MUST 包含稳定 Domain、registry revision 与 declared/observed 分离结果

### Requirement: CLI 必须提供最小 Task Review Result 管理入口
Buildr CLI MUST 公开 `buildr task review inspect <task-id>` 与 `buildr task review record <task-id>`，并 MUST 只把解析后的 canonical target、current target identity 或完整语义字段交给 Task Review Application。CLI MUST NOT 执行 Review、生成 plan/Candidate identity、接受 caller path 或写完整 next-state YAML。

#### Scenario: 查看两个 current slots
- **WHEN** 用户运行 `buildr task review inspect <task-id> --target <canonical-workspace> --json`
- **THEN** CLI MUST 返回 Planning/Completion 两个可选 slot 的 Application read model
- **AND** 未提供 current target identity 时已存在 Result 的 applicability MUST 为 unknown

#### Scenario: 记录完整 Review Result
- **WHEN** 用户运行 `buildr task review record` 并提供 type、target identity、method、reviewed、uncovered、findings、outcome 与 summary
- **THEN** CLI MUST 调用 Application record，并返回 recorded 或 blocked 的结构化结果
- **AND** CLI MUST 不接受 schemaVersion、taskId、completedAt、revision、current 或 applicability 作为 caller-authored字段

#### Scenario: 查看 Task Review help
- **WHEN** 用户运行根帮助、`buildr task --help`、`buildr task review --help` 或具体 action help
- **THEN** help MUST 说明 CLI 只管理完成 Result、两种类型均可选、record 需要明确 target identity、中断不写入且适用性由 identity 比较派生
- **AND** help MUST 不把命令描述为 Review engine、Development gate 或 Candidate generator

### Requirement: Task CLI 必须在既有 action 中管理 Parent Task
`buildr task create` MUST 接受可选 Parent Task ID，`buildr task update` MUST 提供互斥的 set-parent 与 clear-parent 参数；inspect/list MUST 返回 Parent/Child read model。CLI MUST NOT 新增独立 graph、board 或 relation 顶层 action。

#### Scenario: CLI 创建 Child Task
- **WHEN** Agent 使用 `task create` 并提供 Parent Task ID
- **THEN** CLI MUST 调用同一 Task Record Application 创建关系
- **AND** JSON result MUST 返回 Child 的 Parent 与 Parent 可查询的直接 Child

#### Scenario: CLI reparent 或 clear
- **WHEN** Agent 对 active Task 使用 set-parent 或 clear-parent
- **THEN** CLI MUST 提交单一明确 mutation
- **AND** 同时提供、缺失参数或非法 identity MUST 在写入前失败

#### Scenario: CLI help 描述独立生命周期
- **WHEN** 用户查看 Task CLI 帮助
- **THEN** help MUST 说明 Parent/Child 只表达层级关系
- **AND** MUST NOT 暗示 Parent 自动调度、完成或验证 Child

### Requirement: CLI command metadata 必须成为唯一产品表面 authority
Buildr MUST 通过一个封闭、可验证的 command metadata catalog 同时声明每个 executable command 的 canonical key、surface、summary、help topic、dispatch match 和执行 adapter；根帮助、主题帮助、unknown-command candidates 与表面验证 MUST 从该 catalog 派生，不得维护可独立漂移的完整 route/help key 清单。

#### Scenario: 登记新 command
- **WHEN** 产品新增一个 executable CLI command
- **THEN** 维护者 MUST 在同一 command descriptor 中提供 key、surface、summary、canonical help、match 和 run adapter
- **AND** dispatch、help 与 verification MUST 无需在第二份完整 key map 中重复登记即可发现该 command

#### Scenario: 删除 command
- **WHEN** 产品删除一个 executable CLI command descriptor
- **THEN** 该 command MUST 同时从 dispatch、root/topic help、unknown-command candidates 与 surface verification 中消失
- **AND** 删除操作 MUST NOT 要求继续修改另一份硬编码 supported-key 清单

#### Scenario: Metadata schema 非法
- **WHEN** command descriptor 缺少必需 metadata、使用未知 surface、重复 key 或声明 executable leaf 但没有 canonical help
- **THEN** 产品验证 MUST fail closed 并给出具体 command identity 与字段诊断

### Requirement: 零消费者的 OpenSpec 分阶段 CLI 必须退役
Buildr MUST 不再注册、执行或发布 `buildr openspec baseline create`、`buildr openspec check`、`buildr openspec sync-plan` 与 `buildr openspec sync-apply`；旧 baseline、pre-sync/post-sync stage 与 sidecar workflow MUST 不再拥有 current writer 或 reader。确定性 expected tree、冲突检查、隔离验证、条件式 canonical 应用与写后确认 MUST 只由 `buildr openspec converge` 单一事务持有。

#### Scenario: 调用已删除的 sync-plan
- **WHEN** 调用方运行 `buildr openspec sync-plan <change> ...`
- **THEN** CLI MUST 返回标准 unknown-command 诊断并以非零状态退出
- **AND** MUST NOT 写 plan、baseline、pre-sync receipt、canonical spec、convergence receipt 或 archive 状态

#### Scenario: 调用已删除的 sync-apply
- **WHEN** 调用方运行 `buildr openspec sync-apply <change> ...`
- **THEN** CLI MUST 返回标准 unknown-command 诊断并以非零状态退出
- **AND** MUST NOT 读取旧 plan 作为授权、修改 canonical spec 或创建 convergence receipt

#### Scenario: 使用当前收敛事务
- **WHEN** OpenSpec Contract Guard 需要确定性收敛 active Change
- **THEN** 它 MUST 只调用 `buildr openspec converge`
- **AND** converge MUST 在单一 operation 中完成冲突检查、规划、projected strict validation、条件式应用、写后确认和 archive

#### Scenario: Fresh Change 进入 apply
- **WHEN** 一个没有旧 baseline sidecar 的新 Change 完成 apply-required artifacts
- **THEN** OpenSpec consumer MUST 使用 upstream strict validation 与 Planning Review 进入实现
- **AND** MUST NOT 创建、刷新、读取或要求旧 contract baseline

#### Scenario: 保留仍有消费者的兼容入口
- **WHEN** 当前或旧 consumer 调用 `openspec baseline create`、proposal `openspec check` 或 `skills migrate-project-assets`
- **THEN** Buildr MUST 返回标准 unknown-command，不保留兼容行为或 replacement route
- **AND** MUST NOT 读取或写入旧 sidecar、Project Skill source 或 capability context

### Requirement: Legacy Project Skill 自动迁移必须退役
Buildr MUST 不再注册、执行或发布 `buildr skills migrate-project-assets`，并 MUST 删除扫描、复制、合并或删除 Project Skill source 的自动迁移能力。workspace Skill registry MUST 继续作为唯一 source authority，Project MUST 只表达 capability context。

#### Scenario: 调用已删除迁移命令
- **WHEN** 调用方运行 `buildr skills migrate-project-assets --check` 或 `--apply`
- **THEN** CLI MUST 返回标准 unknown-command 诊断并以非零状态退出
- **AND** MUST NOT 读取、复制、写入或删除 workspace/Project Skill source、manifest、contract 或 capability context

#### Scenario: Doctor 遇到旧 Project Skill source
- **WHEN** Doctor 观察到 Project 下仍存在旧 Skill manifest 或 source
- **THEN** Doctor MUST 报告 unsupported/fail-closed diagnostic
- **AND** MUST NOT 推荐当前版本不存在的 migration command 或执行自动修复

### Requirement: OpenSpec Convergence Inspect必须提供唯一公共JSON契约
Buildr CLI MUST让`buildr openspec convergence inspect <change> --project <project> --target <workspace> --json`返回`buildr.openspec-convergence-inspect/v1`，并以`passed|not-applicable|recovery-unprovable`表达当前恢复检查结果。Command catalog、topic help、dispatch、unknown-command candidates、JSON registry与验证 MUST从同一当前入口收敛，不得保留`openspecAudit`或`buildr.openspec-convergence-audit/v1`当前注册。

#### Scenario: Inspect适用于当前恢复现场
- **WHEN** active Change存在可读取的当前事务Receipt
- **THEN** CLI MUST返回逐文件分类、disposition、diagnostic和唯一next action
- **AND** status为`recovery-unprovable`时 MUST以非零状态退出

#### Scenario: Inspect不适用于未开始或已终结事务
- **WHEN** active Change尚未写Receipt或Change已经archived
- **THEN** CLI MUST返回`not-applicable`、稳定reason code和空files
- **AND** 该结果 MUST以成功状态退出且不得创建Receipt

### Requirement: Task Record 必须提供六个明确 CLI action
Buildr CLI MUST公开 `buildr task create <task-id>`、`inspect`、`update`、`activate`、`complete` 和 `abandon`。`buildr help task` MUST列出全部六个 action。CLI interface MUST只拥有参数解析、Application 调用、输出和退出码；帮助 MUST准确说明每个动作是否写 Task SQLite，以及不会隐式执行的 Git、验证、交付、发布或清理副作用。Task Record Application MUST不解析 argv、打印 stdout/stderr、修改 process exit state 或暴露 SQL/storage internals。

#### Scenario: 查看 Task Manager 帮助
- **WHEN** 用户运行 `buildr help task` 或任一 Task Record action help
- **THEN** CLI MUST展示精确 usage、`activate`、canonical Workspace target、参数、副作用与停止条件
- **AND** create MUST不再声称复盘来源可重复，update MUST说明带原因和当前摘要的终态事实更正，abandon MUST不声称终态永远不可修改

#### Scenario: CLI 与 Application 分层
- **WHEN** command registry 路由任一 Task Record action
- **THEN** CLI MUST将结构化 action input 交给共享 Application 并映射输出
- **AND** Application MUST保持可由 Buildr Web 复用

#### Scenario: 创建 Task Record
- **WHEN** 调用方运行 `buildr task create` 并提供合法目标、范围和状态
- **THEN** CLI MUST只在 SQLite authority 中原子创建 Task
- **AND** MUST不创建 Change、执行 Git、验证、交付或清理

#### Scenario: 检查 Task Record
- **WHEN** 调用方运行 `buildr task inspect <task-id>`
- **THEN** CLI MUST只读返回 Task Record、Parent/Child、复盘登记摘要、record digest 与引用局部诊断
- **AND** MUST不更新任何业务字段

#### Scenario: 更新 Task Record
- **WHEN** 调用方运行 `buildr task update <task-id>` 并提供普通 mutation、终态事实更正或独立复盘两态 mutation
- **THEN** Application MUST校验当前 record digest、适用原因、实际新增引用与适用文档摘要
- **AND** MUST不执行 Git、验证、交付或清理

#### Scenario: 激活 Task Record
- **WHEN** 调用方运行 `buildr task activate <task-id>`
- **THEN** CLI MUST只允许 todo-to-active transition
- **AND** MUST不执行 Git、开发、验证、交付或清理

#### Scenario: 完成或放弃 Task
- **WHEN** 调用方运行 `complete` 或 `abandon`
- **THEN** Application MUST执行合法 todo/active-to-terminal transition
- **AND** MUST不自动执行 Review、Verification、Git、publication 或 cleanup

#### Scenario: 已知业务冲突
- **WHEN** action 遇到重复 Task、非法状态/scope/Change、摘要冲突、文档摘要漂移或 canonical Workspace 冲突
- **THEN** CLI MUST返回 structured blocked result 和稳定恢复动作
- **AND** MUST保持 Task 与文档零额外写入

#### Scenario: Task Finish 命令保持兼容
- **WHEN** 用户运行当前默认 Task Finish 相关入口
- **THEN** CLI MUST保持其 Skill-only 组合语义
- **AND** Task Record 复盘字段 MUST不成为 Finish 依赖

#### Scenario: 登记本机复盘文档
- **WHEN** 调用方对 terminal Task 提交当前 record digest、实际文档摘要和 `pending-decision|decided`
- **THEN** Application MUST只保存摘要与状态并返回 current Task Record 结果
- **AND** MUST不生成或保存 Markdown 正文

### Requirement: CLI 产品表面必须显式分层并采用 Buildr Web 主入口
Buildr MUST 将当前可执行命令区分为 `primary`、`agent-machine` 与 `maintenance` 三类产品表面，并在 command metadata、help、产品文档、current-state knowledge 和验证中保持同一分类。该分类只控制可发现性与支持承诺，不改变命令自身的授权、安全契约或可执行 effects。Buildr MUST NOT 注册 `legacy` command surface。

#### Scenario: Public workspace surface
- **WHEN** 用户或 Agent 查看 Buildr 根帮助与主产品文档
- **THEN** Buildr MUST 在 primary 区展示普通工作路径需要的 workspace 初始化、核心范围维护、诊断、恢复、同步和 Buildr Web 入口
- **AND** `buildr web --target <workspace>` MUST 继续作为人查看 Workspace 并执行受控 metadata 修改的主产品入口
- **AND** primary 区 MUST NOT 混入产品构建、开发预览或 OpenSpec workflow internals

#### Scenario: Agent machine surface
- **WHEN** Agent、Skill、doctor repair 或 bootstrap 需要低频但正式支持的确定性命令
- **THEN** 对应 command MUST 保持可执行、具有 canonical help 和稳定契约
- **AND** 根帮助 MUST 将其置于独立 agent-machine 区，而不能仅因底层或高级而标为 unsupported/internal

#### Scenario: Internal maintenance surface
- **WHEN** 根帮助或产品文档提及产品构建、开发预览、自举或 workflow 编排命令
- **THEN** Buildr MUST 将这些入口与普通 workspace 用户主路径分区并标明 maintenance 用途
- **AND** `buildr web preview start|list|stop` MUST 作为 Agent 并行验收 task worktree 的 maintenance 开发入口继续可用

#### Scenario: Legacy surface
- **WHEN** 调用方使用已退役 command
- **THEN** Buildr MUST 返回标准 unknown-command，而不是注册 legacy surface、alias 或隐藏入口
- **AND** canonical 根帮助与新使用说明 MUST NOT 展示 Legacy compatibility commands 分组

#### Scenario: Buildr Web help
- **WHEN** 用户运行 `buildr web --help`、`buildr help web` 或 preview 子命令帮助
- **THEN** Buildr MUST 说明默认 Buildr Web 与 task preview 的边界、target、loopback、port、实例身份、页面修改白名单和 prompt-only 新增边界
- **AND** help MUST 明确 preview 不安装或替换 `Buildr Web Dev.app`
- **AND** help MUST NOT 声称 Buildr Web 提供数据库、远程服务或 Agent session connector

#### Scenario: Workspace init description help
- **WHEN** 用户运行 `buildr init --help`
- **THEN** Buildr MUST 展示可选 `--description <description>` 参数
- **AND** help MUST 说明未提供说明时会产生待补全提示，而不是静默编造 Workspace 说明

### Requirement: Buildr Web 命令族必须是唯一当前本机 Web 产品入口
Buildr CLI MUST 只将 `web` 注册为当前本机 Web 产品的 executable domain。`buildr web`、`buildr web launcher install|status|uninstall` 与 `buildr web preview start|list|stop` MUST 分别复用现有 Runtime、Launcher 与 preview Application；CLI MUST NOT 注册 `app` domain、隐藏 alias、legacy surface 或第二套路由。

#### Scenario: 根帮助展示主入口
- **WHEN** 用户运行 `buildr --help`
- **THEN** primary 产品表面 MUST 展示 `buildr web`
- **AND** executable catalog、帮助主题和 examples MUST NOT 包含 `buildr app`

#### Scenario: Web 主题帮助一致
- **WHEN** 用户分别运行 `buildr web --help` 与 `buildr help web`
- **THEN** 两个入口 MUST 返回完整且一致的 Buildr Web 帮助
- **AND** help MUST 包含 launcher、preview maintenance surface、loopback、按需启动与 `--no-open` 边界

#### Scenario: 旧 app domain 按标准 unknown command 处理
- **WHEN** 调用方运行 `buildr app`、`buildr help app` 或任一 `buildr app ...` 子命令
- **THEN** CLI MUST 使用现有标准 unknown-command diagnostic 和非零退出码
- **AND** suggestion、candidate、Doctor repair、bootstrap 或 Skill 指引 MUST NOT 推荐 `app` domain

#### Scenario: 普通 CLI 不启动 Web Runtime
- **WHEN** 调用方运行不属于 `web` domain 的普通 CLI 命令
- **THEN** CLI MUST NOT 启动 loopback HTTP 服务或创建 Buildr Web instance state
- **AND** Buildr Web Runtime MUST 只在 `buildr web` 或其明确 preview/Launcher 启动路径中按需启动

### Requirement: OpenSpec Semantic Readiness Preflight必须提供公共CLI与JSON契约
Buildr CLI MUST让`buildr openspec convergence preflight <change> --project <project> --target <actual-work-root> --json`返回`buildr.openspec-convergence-preflight/v1`，并以`ready|blocked`表达当前语义就绪结果。Command catalog、topic help、dispatch、JSON registry与验证 MUST从同一command descriptor发现该入口。

#### Scenario: Preflight ready
- **WHEN** 当前delta、canonical、active Changes和executable可形成唯一且strict有效的expected Project
- **THEN** JSON MUST包含change、project、status、identity、operations、validation、duration、effects与nextActions
- **AND** 命令 MUST以成功状态退出

#### Scenario: Preflight blocked
- **WHEN** planner、active conflict scan或projected strict validation返回blocker
- **THEN** JSON MUST返回blocked、稳定category、底层code、最小identity引用与零effects
- **AND** 命令 MUST以非零状态退出且不创建Receipt、修改canonical或archive Change

#### Scenario: Planning root或Change无效
- **WHEN** Project、实际工作根、OpenSpec executable或active Change不能安全解析
- **THEN** CLI MUST在任何持久写入前返回具体diagnostic和实际工作根修复提示
- **AND** MUST不扫描或猜测其他worktree

### Requirement: Project CLI必须提供测试地图维护入口
Buildr MUST提供`project verification inspect|validate|update <project>`。`validate`和`update` MUST接收Agent生成的候选文件；`update` MUST要求expected identity并在冲突时零写入。CLI MUST不扫描项目自动生成地图或执行测试。

#### Scenario: 校验候选测试地图
- **WHEN** Agent调用`project verification validate <project> --file <candidate>`
- **THEN** CLI MUST只调用Project Verification Application并返回closed diagnostics
- **AND** 当前`verification.yml` MUST保持不变

### Requirement: Task CLI必须只提供任务验证报告入口
Buildr MUST只提供`task verification record <task-id> --report <json-file>`与`task verification inspect <task-id> [--content-identity <identity>]`。CLI MUST不提供`verification plan|run|cleanup`或`task verification reconcile`。

#### Scenario: 保存完成报告
- **WHEN** Agent调用`task verification record`
- **THEN** CLI MUST只解析报告文件并委托Task Verification Application
- **AND** MUST不启动测试或创建Execution Record

### Requirement: CLI 不得保留旧 Development、Planning Identity 或 Finish history入口
CLI registry与internal workflow router MUST不登记`__internal task-development`、`__internal task-planning-identity`、`task finish inspect`或`task delivery inspect`。调用旧命令 MUST返回标准unknown command且零副作用。

#### Scenario: 调用旧命令
- **WHEN** Agent调用任一已删除CLI或internal route
- **THEN** CLI MUST返回非零unknown command/route诊断
- **AND** Task Record、SQLite、Git和文件 MUST保持不变

### Requirement: Parent Coordination CLI必须只提供v4只读结果
`task parent inspect --json` MUST输出Parent Coordination v4 closed对象。旧`record|refresh-planning|bind-child|reconcile|accept`命令 MUST不存在且不提供兼容转发。

#### Scenario: inspect成功
- **WHEN** Agent运行`task parent inspect <task-id> --json`
- **THEN** stdout MUST是单一v4对象且stderr为空
- **AND** MUST不包含v3 Contribution或Handoff字段

#### Scenario: mutation被拒绝
- **WHEN** 调用方运行任一旧Parent mutation
- **THEN** CLI MUST返回标准unknown-command错误与非零退出
- **AND** MUST保持Task与专业事实零写入

### Requirement: Task Verification CLI 必须显式接收 current 摘要
`buildr task verification record` MUST要求 `--expected-report <absent|sha256-digest>`，并将其作为调用参数传给 Application。Help MUST说明调用方先 inspect、冲突后重新读取并判断，不自动重试。

#### Scenario: 查看 Verification record 帮助
- **WHEN** 用户查看 `task verification record` help
- **THEN** usage MUST包含必填 `--expected-report`
- **AND** MUST说明该命令只保存报告，不执行测试、Git、交付、Task 完成或清理

### Requirement: 退休指南正文输出命令
Buildr MUST 删除 `buildr bootstrap guide` 的可执行路由、帮助主题、候选提示和随包 `docs/bootstrap-guide.md`，MUST NOT 保留隐藏别名或第二份指南正文。初始化、同步、产品技能（Skill）安装与事务恢复能力 MUST 继续保留。

#### Scenario: 旧命令或帮助请求
- **WHEN** 调用方运行 `buildr bootstrap guide`、`buildr bootstrap guide --help` 或 `buildr help bootstrap guide`
- **THEN** 开发入口与正式安装入口 MUST 返回标准未知命令或未知帮助主题，并以 2 退出
- **AND** MUST NOT 读取或写入工作空间（Workspace）文件，候选建议 MUST NOT 推荐该退休命令

#### Scenario: 资产帮助提供可执行输入依据
- **WHEN** 智能体（Agent）运行 `buildr help assets` 或 `buildr assets --help`
- **THEN** 帮助 MUST 说明现有动作的输入字段、当前 `revision` 与目录观察要求，并提供可替换实际身份后执行的最小示例
- **AND** MUST 说明关联提交完整 `serviceIds`，移除只取消登记，登记代码来源不等于克隆
- **AND** 帮助 MUST 可离线读取且不要求已初始化的工作空间（Workspace），MUST NOT 将旧 `service create` 描述为全局资产主入口

### Requirement: `buildr artifact` 命令族进入命令目录与产品表面分类

Buildr CLI MUST 在封闭可验证的 command metadata catalog 中登记 `buildr artifact register`、`buildr artifact list`、`buildr artifact status`、`buildr artifact release` 与 `buildr artifact clean`，并将该命令族归类为 `agent-machine` 产品表面；canonical help、主题帮助与 `--json` 输出 MUST 共享同一命令元数据 authority。未持有 workspace 目标时命令 MUST 返回稳定非零退出码与可执行下一步，不得默认输出完整 usage。

#### Scenario: 命令目录可验证

- **WHEN** 产品验证核对 command metadata catalog
- **THEN** `artifact` 命令族 MUST 有 canonical key、`agent-machine` surface、summary、帮助与 JSON 契约声明
- **AND** 不得出现在 `primary` 日常资产管理入口的推荐位置

#### Scenario: 缺少 workspace 目标

- **WHEN** 在不带 `--target` 且无法定位 canonical Workspace 的位置执行 `buildr artifact list`
- **THEN** CLI MUST 返回稳定非零退出码与定位 workspace 的下一步提示
- **AND** MUST NOT 在错误根下扫描或写入登记目录

### Requirement: CLI 必须提供最小 Task 列表入口
Buildr CLI MUST 公开只读命令 `buildr task list`，把 canonical Workspace 中真实存在的 Task 以轻量列表投影返回给智能体（Agent）与人，并 MUST 只把解析后的过滤、分页与 canonical target 交给 Task Record Application。CLI MUST NOT 通过该入口创建、修改、激活、完成或放弃 Task，MUST NOT 返回 `brief` 正文，MUST NOT 扫描文件系统或读取复盘文档，MUST NOT 暴露 database path、table、row id、SQL 或 storage internals。

#### Scenario: 默认列出未终结任务
- **WHEN** 用户运行 `buildr task list --target <canonical-workspace> --json` 且未指定任何过滤或分页参数
- **THEN** CLI MUST 以 `status=open` 与 `pageSize=20` 调用与 HTTP `GET /tasks` 同一 Application query projection
- **AND** 响应 MUST 在 `filters` 中回显实际生效的默认值，使默认行为对调用方自描述
- **AND** 匹配结果超出单页时 MUST 通过 `hasMore` 与 `nextCursor` 显式表达截断，MUST NOT 静默省略剩余结果

#### Scenario: 显式过滤与翻页
- **WHEN** 用户提供 `--status`、`--project`、`--service`、`--q`、`--page-size` 或 `--cursor`
- **THEN** CLI MUST 把解析后的值原样交给 Application 校验，MUST NOT 自行实现第二套过滤、排序或分页语义
- **AND** 非法枚举值或越界 `--page-size` MUST 由 Application 拒绝并返回结构化诊断，MUST NOT 静默回退到默认值

#### Scenario: 拒绝任务标识位置参数
- **WHEN** 用户运行 `buildr task list <task-id>`
- **THEN** CLI MUST 以语法错误拒绝并返回该命令的 usage，MUST NOT 把该输入解释为单任务读取
- **AND** 单任务读取继续由 `buildr task inspect <task-id>` 承担，两个入口 MUST NOT 互相替代

#### Scenario: 查看 Task list help
- **WHEN** 用户运行根帮助、`buildr task --help`、`buildr help task list` 或 `buildr task list --help`
- **THEN** help MUST 说明该命令是只读轻量列表、默认 `status=open` 与 `pageSize=20`，以及 `--status all` 与 `--cursor` 的用法
- **AND** help MUST NOT 把它描述为 `workbench` 工作概览或 `task inspect` 的替代入口

### Requirement: worktree prune 必须仅清理已确认孤立的提供者证据
Buildr CLI MUST 在 `agent-machine` 产品表面登记 `buildr worktree prune [--task <task-id>] [--dry-run] [--target <canonical-workspace>] [--json]`，并复用 `buildr.git-worktree-result/v1` 契约。命令 MUST 仅删除已在工作树锁内实时复核满足全部成员「目录不存在、Git worktree 未登记且本地任务分支不存在」的 `.git/buildr/task-worktrees/<task-id>.json` 提供者证据文件；命令 MUST NOT 删除任何真实存在的工作树目录、已登记 worktree、本地分支、远端分支，也不得静默清理损坏、符号链接或冲突的证据文件。

#### Scenario: 预览与默认清理仅命中已确认孤立证据
- **WHEN** 工作空间同时存在已确认孤立证据、分支尚存的悬空证据与活跃任务工作树，调用方先运行 `--dry-run` 再执行实际 `buildr worktree prune --target <canonical-workspace> --json`
- **THEN** `--dry-run` MUST 返回拟清理候选列表且保持全部磁盘文件与 Git 引用不变
- **AND** 实际执行后 MUST 仅删除已确认孤立的证据文件并在 `effects` 中精确记录 `orphan-provider-evidence-removed`，悬空与活跃任务证据及相关分支 MUST 完整保留

#### Scenario: 显式指定不可清理任务时 fail closed
- **WHEN** 调用方运行 `buildr worktree prune --task <task-id> --target <canonical-workspace> --json` 指向活跃工作树、仍保留本地分支/Git 登记的悬空证据或损坏/冲突证据
- **THEN** 命令 MUST 返回 `status: blocked` 与非零退出码
- **AND** MUST NOT 修改任何证据文件、工作树目录或 Git 引用

#### Scenario: 锁内复核发现现场变化时保留证据
- **WHEN** 预检识别某证据为孤立，但在获取工作树锁后实时复核发现检出目录重建、重新登记或本地任务分支重新出现
- **THEN** 提供者 MUST 停止删除该文件并纳入保留列表说明原因
