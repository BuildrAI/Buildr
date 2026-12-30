# task-environments Specification

## Purpose
定义统一Task Environment退役后的产品边界：普通工作不需要环境记录，位置、准备、资源与清理由独立owner负责。

## Requirements

### Requirement: Git worktree provider 必须只返回窄 Git evidence
Buildr MUST以`buildr.git-worktree-provider/v1`表达Git Worktree provider，并 MUST让默认`task-worktree` provider只拥有repository plan、checkout、branch、HEAD、remote、clean、worktree registration、caller-reviewed delivery input与Git cleanup effects。Provider MAY由Agent、Task Finish或OpenSpec/Change reader直接调用，且 MUST不读取或兼容Task Environment、Task Contribution、Contribution Handoff、统一ready、业务交付、Preview资源或总cleanup结论。

#### Scenario: 创建默认单仓 worktree
- **WHEN** Agent为明确Task选择Workspace root Worktree
- **THEN** provider MUST在`.worktrees/<task-id>`创建或复用root repository worktree
- **AND** MUST返回可复核的repository、checkout、branch、HEAD、clean与registration evidence

#### Scenario: 创建显式多 repo worktrees
- **WHEN** Agent提供一个或多个明确Project/Service selectors
- **THEN** provider MUST从canonical registries与实际Git boundaries解析source path、remote和integration branch
- **AND** MUST将每个nested worktree放在Task checkout内对应的canonical `source.path`，不得自动包含全部repositories

#### Scenario: repository plan 存在冲突
- **WHEN** selector、remote、branch、tracked target、路径、未知文件或既有worktree owner冲突
- **THEN** provider MUST在任何`git worktree add`前fail closed
- **AND** MUST返回失败selector、当前事实与未执行effects

#### Scenario: 多 repo 创建中途失败
- **WHEN** 完整预检通过后某个nested worktree创建失败
- **THEN** provider MUST保留已成功创建的checkout和分支并写入逐仓blocked evidence
- **AND** 相同plan重试 MUST幂等复用matching checkout，不得自动回滚

#### Scenario: provider 被直接检查
- **WHEN** 调用方执行`worktree inspect`
- **THEN** 结果 MUST只报告当前Git evidence和本次effects
- **AND** MUST不返回或暗示统一ready、runtime projection、依赖或业务结果

#### Scenario: 已核验交付直接清理
- **WHEN** Agent提供逐仓成对完整`expected-source`与`delivered-ref`
- **THEN** provider MUST核对既有evidence或显式提供并经当前事实验证的对象、当前source提交、dirty、registration以及交付提交仍由非任务retained ref持有
- **AND** 删除前任一事实漂移 MUST拒绝对应删除，已成立交付事实保持不变

#### Scenario: ancestor关系证明正常集成
- **WHEN** 调用方没有提供reviewed delivery input，但明确integrated ref包含Task branch HEAD且worktree没有source drift
- **THEN** provider MUST按ancestor evidence执行精确cleanup
- **AND** MUST保留其他Task与远端refs

#### Scenario: 等价任务贡献证明正常集成
- **WHEN** 调用方只提供旧Task Contribution或Environment等价证明
- **THEN** 当前Worktree provider MUST拒绝该输入
- **AND** caller MUST提供当前`expected-source`与`delivered-ref`或可重算ancestor事实

#### Scenario: provider 执行清理
- **WHEN** 全部逐仓删除条件保持成立
- **THEN** provider MUST按nested-first删除精确Task-owned worktrees、本地任务分支和provider evidence
- **AND** MUST不删除远端ref、其他Task资源或未证明归属的目录

#### Scenario: 缺少历史登记时接续清理
- **WHEN** 调用方提供明确的当前对象集合以及逐仓完整源与交付提交（Commit），但 Buildr 历史登记不存在
- **THEN** 提供者（Provider）MUST 从实际 Git 与当前来源核验路径、公共目录（Common Directory）、分支（Branch）、真实登记和完整嵌套集合，再按相同删除安全边界操作
- **AND** MUST NOT 补造历史创建记录；结果 MUST 区分本次观察与历史证据，未知创建起点 MUST 保持未知

#### Scenario: 没有登记也没有足够对象信息
- **WHEN** 清理既没有历史登记也没有明确的当前对象集合
- **THEN** 提供者（Provider）MUST 返回具体的接续诊断与零删除效果
- **AND** MUST NOT 仅因没有登记就返回 `cleaned`

#### Scenario: 显式对象不能覆盖真实冲突
- **WHEN** 当前对象与已有登记冲突、Git 身份不符、集合遗漏嵌套代码库（Repository）或对象被锁定及其他检出位置使用
- **THEN** 提供者（Provider）MUST 拒绝受影响的删除并保留现场
- **AND** MUST NOT 把输入本身当作已经核验的安全证明

#### Scenario: 无登记清理在部分删除后重试
- **WHEN** 工作树（Worktree）已删除但分支（Branch）尚存，或此前明确提供的全部对象均已不存在
- **THEN** 提供者（Provider）MUST 重新验证版本、占用及交付保留位置，安全继续剩余动作或逐项确认不存在
- **AND** 只有实际删除或逐项确认全部目标不存在后 MUST 返回 `cleaned`，并区分删除与不存在确认效果

### Requirement: Buildr不得提供统一Task Environment模块

Buildr MUST不提供统一Task Environment Application、Plan、Receipt、ready状态、恢复、资源注册、总cleanup、CLI、HTTP、Web页签或SQLite current。普通编辑、构建、测试、Review、Verification、Finish和交付 MUST不因缺少环境记录而失败。

#### Scenario: 普通任务直接工作
- **WHEN** 智能体（Agent）已按任务分流确认实际工作位置，默认隔离或用户已明确要求原地修改，且不需要额外准备
- **THEN** Buildr MUST不创建任何Environment记录
- **AND** Agent MAY直接编辑、构建、测试、Review、Verification与交付

#### Scenario: 局部资源失败
- **WHEN** Preparation、Preview或Worktree cleanup中的具体动作失败
- **THEN** 失败 MUST只影响依赖该动作的工作
- **AND** 已成立的Task结果、Verification、交付或Publication事实 MUST保持成立

### Requirement: 工作树调用指引必须在不同宿主中保持契约与资源归属一致

Buildr 的工作树（Worktree）调用指引 MUST 要求智能体（Agent）在创建、检查和清理时遵循当前有效能力绑定（Capability Binding）及 `buildr.git-worktree-provider/v1`，保留默认创建目录 `.worktrees/<task-id>`、逐仓身份与删除安全保证；已有位置 MUST 允许通过显式当前对象核验接续，不能仅因缺少历史登记或更换智能体（Agent）而永久拒绝。指引 MUST 区分工具可用、契约兼容和既有资源归属，MUST NOT 把某一宿主的原生工具或目录当成通用例外。

#### Scenario: 宿主同时提供原生创建工具
- **WHEN** 当前宿主存在原生工作树（Worktree）工具，但没有证据证明它是满足当前契约的已选提供者（Provider）
- **THEN** 指引 MUST 要求按已有绑定调用，不凭工具可用性替换实现或默认目录
- **AND** 宿主硬性要求无法与当前契约同时满足时 MUST 说明具体不兼容，只停止受影响动作

#### Scenario: 当前任务已有其他入口创建的位置
- **WHEN** 当前任务已有工作位置，缺少可用的历史登记
- **THEN** 指引 MUST 要求接手智能体（Agent）提供明确对象并重新核验当前事实；真实身份冲突或安全无法证明时才保留现场并报告具体差异
- **AND** MUST NOT 为满足目录约定另建同任务副本、自动迁移或补造登记

#### Scenario: 绑定变化后尝试清理旧资源
- **WHEN** 当前能力绑定（Capability Binding）与既有工作树（Worktree）的创建实现不同
- **THEN** 指引 MUST 要求先核对真实资源归属及已有证据；证据缺失时通过明确当前对象核验接续
- **AND** 无法核验时 MUST 保留目录，不混用清理入口，也不撤销已成立的交付事实

### Requirement: 新工作树标识默认使用稳定语义名称

Buildr 的任务与工作树（Worktree）指引 MUST 在为新工作选择任务标识（Task ID）时默认使用简短、稳定的语义名称，不主动添加日期。已有任务标识（Task ID）和用户明确命名 MUST 继续沿用；该默认值 MUST NOT 改变命令接受的合法格式或创建另一套名称字段。

#### Scenario: 没有既有标识或用户指定名称
- **WHEN** 智能体（Agent）需要为新工作选择标识且用户没有规定命名
- **THEN** 指引 MUST 使用 `worktree-contract-consistency` 这类语义名称，不因当天日期主动添加前缀
- **AND** 必须区分同名但不同的任务时 MUST 核对真实归属并使用简短语义后缀，而不是复用他人目录

#### Scenario: 既有标识或用户命名包含日期
- **WHEN** 继续已有任务或用户明确指定了合法的带日期名称
- **THEN** 指引 MUST 保留其标识和已有位置，不拒绝、截去日期、另建记录或自动重命名

#### Scenario: OpenSpec 变更进入归档
- **WHEN** 关联的 OpenSpec 变更归档并获得归档日期
- **THEN** 指引 MUST 保持工作树（Worktree）与分支名称不变
- **AND** 归档本身 MUST NOT 替代原有交付核验和清理条件

### Requirement: 工作树证据身份必须归一 linked checkout 目标

Git Worktree provider 在解析任务工作树证据与检查身份时，MUST 把作为目标传入的 linked task worktree 根归一到其 canonical checkout 身份，使 canonical workspace 根与工作树根产生一致的证据解析结果。已确认非 Git 且没有相关独立代码库（Repository）证据的目标，或其他无证据目标，MUST 保持既有 `git_worktree_evidence_missing` 类诊断；归一 MUST NOT 改变 evidence 中登记的 workspaceRoot、checkoutPath 或 repository selector 语义，MUST NOT 凭 `.worktrees/` 目录名猜测归属。

#### Scenario: 以工作树根执行 inspect

- **WHEN** `worktree inspect`（或依赖同一 provider 的读取方）的 target 是某任务的 linked worktree 根
- **THEN** provider MUST 按该 checkout 所属的 canonical evidence 解析并返回同一仓库集合
- **AND** MUST NOT 因目标拼写差异返回身份不匹配或证据缺失

#### Scenario: 目标不属于任何登记的 checkout

- **WHEN** target 是 Git 管理的普通目录但不是 canonical 根也不是登记的 task worktree
- **THEN** provider MUST 沿用既有缺证据诊断
- **AND** MUST NOT 猜测任务归属或读取其他任务的 checkout

### Requirement: 非 Git 根内的独立代码库必须按真实边界隔离

Git 工作树提供者（Provider）MUST 支持已确认非 Git 的工作空间（Workspace）根内明确选择的独立 Git 代码库（Repository），保持完整预检、共享去重、窄证据、当前身份与交付保全条件。未选来源 MUST NOT 自动加入；证据 MUST 保存在实际参与来源的 Git 公共目录（Common Directory），保持完整组身份；发现与关联读取 MUST NOT 要求根自身属于 Git，也 MUST NOT 新增任务状态或复制资料。

#### Scenario: 非 Git 根内显式选择两个独立来源

- **WHEN** 根已确认非 Git，任务明确选择多个服务（Service）且其实际来源属于两个独立 Git 代码库（Repository）
- **THEN** 提供者（Provider）MUST 只创建两份对应规范来源层级的工作树（Worktree），共享引用去重，不创建 `workspace` 项或初始化根 Git；同源且明确选择项目（Project）时 MUST 保留其完整项目候选语义，不受选择顺序影响
- **AND** 无远端但有本地集成引用的代码库（Repository）MUST 使用真实登记的集成起点

#### Scenario: 发现证据与关联查询

- **WHEN** 合法组证据保存在参与来源的公共目录（Common Directory），根没有 Git
- **THEN** 创建重试、检查、任务提交与代码工作树（Worktree）查询 MUST 读取同一真实组并保留任务关联
- **AND** 发现其他来源的登记 MUST NOT 自动改变本次参与集合；多个组记录或身份冲突 MUST 显式诊断；证据读取不完整时 MUST 保留真实 Git 目录且不得声称唯一任务归属

#### Scenario: 仅子代码库的无历史恢复

- **WHEN** 历史证据缺失，调用方提供仅含明确独立来源的完整当前对象集合及适用交付版本
- **THEN** 提供者（Provider）MUST 逐项核验实际 Git 身份、规范嵌套关系、登记、占用和完整集合，按已有删除安全检查接续
- **AND** MUST 保持观察起点未知，不补造历史记录，不以缺少 `workspace` 项拒绝合法集合；遗漏同组兄弟或嵌套 Git 来源 MUST 拒绝删除

#### Scenario: 资料与健康来源不受无关坏来源阻塞

- **WHEN** 一个已登记 Git 来源缺失、损坏、身份未知或落在错误父代码库（Repository），但资料及另一个明确来源可核验
- **THEN** 包含坏来源的创建 MUST 在完整预检阶段拒绝且没有 Git 创建效果，不能把坏来源当作非 Git
- **AND** 独立资料维护及只选择健康来源的隔离 MUST 继续按自身边界执行

#### Scenario: 清理保留非 Git 成果与预览边界

- **WHEN** 子代码库（Repository）的逐仓成对源与交付版本及其他删除条件均成立
- **THEN** 清理 MUST 只处理任务所有的 Git 检出、本地任务分支（Branch）与组证据，保留非 Git 组目录内的资料
- **AND** 已确认非 Git 的项目资料 MUST 继续从真实项目根读取；项目实际属于 Git 或身份未知时 MUST NOT 用保留根替代缺失的候选根；项目中位于已选服务（Service）来源内的代码资料 MUST 使用对应候选且不得在缺失或失效时回退原文件
- **AND** 仅子来源的组目录 MUST NOT 被当作完整工作空间（Workspace）；依赖完整根的预览（Preview）MUST 返回局部范围诊断

### Requirement: 同一任务的工作树集合必须支持增量追加

重复创建同一任务（Task）的工作树（Worktree）时，提供者（Provider）MUST 合并已有登记与显式选择的新增来源，逐项核对真实 Git 身份，只创建缺少的成员；MUST NOT 因完整清单摘要变化而拒绝安全追加。已有检出路径（Checkout Path）、分支（Branch）、创建起点及未提交内容 MUST 保留，未再次列出的旧成员 MUST NOT 被移除。共享同一实际来源 MUST 去重；同一选择指向其他来源、已有身份冲突或目标被占用 MUST 在新增 Git 写入前明确拒绝。

#### Scenario: 从方案扩展到多仓实现

- **WHEN** 已有位置包含未提交方案，调用方为同一任务（Task）选择两个新增独立来源
- **THEN** 提供者（Provider）MUST 保留方案内容和已有身份，只新增所选来源并返回完整成员集合
- **AND** 相同调用或只列出其中一个来源再次执行 MUST 复用全部已有成员

#### Scenario: 起点变化不重写已有成员

- **WHEN** 调用方省略起点或使用不同起点文本，已有成员身份仍一致
- **THEN** 提供者（Provider）MUST 保留已有创建起点和内容，新成员按其适用来源声明解析起点

#### Scenario: 追加途中失败后继续

- **WHEN** 完整预检通过后，一个新增成员创建失败
- **THEN** 提供者（Provider）MUST 保存旧成员、成功新增成员、失败成员及尚未创建成员的完整登记，不回滚已完成效果
- **AND** 再次调用 MUST 只补齐未完成成员，不丢失既有内容或历史身份

#### Scenario: 并发追加与清理

- **WHEN** 多个进程同时操作同一任务（Task）的成员集合
- **THEN** 创建与清理 MUST 互斥并在取得写入权后重新读取当前登记，不能以旧清单覆盖其他调用已成立的成员
- **AND** 清理输入遗漏新增成员时 MUST 拒绝删除

#### Scenario: 非 Git 根内追加排序靠前的来源

- **WHEN** 已有完整登记位于一个独立来源的 Git 公共目录（Common Directory），新选择来源的排序更靠前
- **THEN** 追加 MUST 保留原登记位置且更新同一完整组，不创建第二份记录

### Requirement: 工作空间产物清单不是 Task Environment 资源注册

`task-environments` 禁止的统一环境应用、资源注册与总 cleanup MUST NOT 被理解为禁止有界的工作空间产物（Artifact）清单。Buildr MAY 提供逐项、描述性、可核验的产物登记与处置能力，前提是该能力不把登记设为任何工作的前置条件、不提供统一 Environment Application/Plan/Receipt/ready 状态、不执行总 cleanup，且逐项动作独立核验归属与授权。产物清单不满足这些条件时 MUST 按本规范原边界拒绝。

#### Scenario: 有界产物登记不构成环境前置

- **WHEN** 产物清单提供登记、发现、诊断与逐项清扫能力，且正常工作不依赖其中任何一项
- **THEN** 该能力 MUST 被允许存在
- **AND** 环境相关规范 MUST NOT 据"资源注册"字样禁止它

#### Scenario: 产物能力越界为统一环境管理

- **WHEN** 产物清单开始要求登记作为编辑、构建或交付的前置，或聚合为统一环境状态
- **THEN** 该行为 MUST 按统一 Task Environment 的既有边界拒绝

### Requirement: 独立外部检出与分支授权
提供者 MUST 保留默认创建布局，接手续作不限制创建者或目录品牌；调用方 MUST 分别确认检出移除和本地分支删除授权、任务归属、运行占用、忽略文件保全和交付结果。

#### Scenario: 外部独立子仓检出
- **WHEN** 显式观察单个不符合来源相对层级的独立子仓工作树且没有历史证据
- **THEN** 提供者 MUST 按实际检出根检查 Git 登记、来源、公共目录、分支与嵌套仓库，不以默认创建目录限制位置
- **AND** 新支持的位置 MUST 默认保留分支，只有显式请求且能核验实际检出身份时才可条件删除本地任务分支

#### Scenario: 仅授权移除检出
- **WHEN** 清理指定 `--keep-branch`
- **THEN** 提供者 MUST 继续校验锁定、占用、未保存内容、源提交及保留引用，成功时只移除授权检出及适用组证据，报告分支保留或不存在，不修改远端

#### Scenario: 只报告组中一个成员
- **WHEN** 检出符合规范来源层级但组内遗漏兄弟或嵌套仓库
- **THEN** 提供者 MUST 在删除前拒绝，不得降级为独立检出
