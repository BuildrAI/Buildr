# Buildr CLI Reference

本文说明 Buildr 0.1.x 的安装入口、公开命令与适用边界；文档版本不证明正式版已经发布。以 `buildr <topic> --help` / `buildr help <topic>`、`buildr runtime list --json` 和 `buildr doctor --agent <agent> --json` 的当前输出为最终参数事实。

安装包保留本文供离线查阅，入口失效时先看[安装与恢复](#入口不可用与恢复)。其他文档及源码链接需要仓库或网络，不承诺全部随包交付。

支持 `--json` 的命令在顶层输出 `schemaVersion`。该字段及兼容规则见 [公开 JSON 契约](../../../knowledge/docs/reference/json-contracts.md)；消费者应按 schema identity 判断格式，而不是依赖未声明的内部实现。

标准默认接入使用 `buildr.runtime-list/v3` 与 `buildr.doctor/v2`：前者区分文件适配器（Adapter）清单、运行时身份映射和宿主资料（Host Profile），只登记 `agents-standard` 与已注册例外 `claude-code`；后者分别报告请求身份与实际文件约定，标准检查结果位于 `runtime.agentsStandard`，不再位于旧 `runtime.codex`。这是非加法的格式变更，旧消费者必须先识别版本并调整解析；不能把共享标准结果解释为 Codex 或任意宿主已安装、已加载。

根帮助从同一命令目录（Command Catalog）按三层显示：`primary` 是普通工作主路径，`agent-machine` 是 Agent/Skill 依赖的稳定机器接口，`maintenance` 是产品构建、开发预览和 workflow；已删除的命令不另设兼容分区。Surface 不是授权边界；每个 retained executable route 都可通过 canonical topic 查询帮助。

## CLI identity、帮助与错误

- 支持按归属选版的默认 npm `buildr` 在解析业务命令前，优先根据 `--target <dir>`，否则根据当前目录所属工作空间（Workspace）的现有网页管理归属选择发布版或开发版。子目录、符号链接（Symbolic Link）和可证明关系的独立工作树（Worktree）可用于定位；原参数和执行目录保持不变，各业务命令接受的目标位置仍以其帮助为准。
- 开发版通过本机 Buildr Web Dev 的有效启动登记发现，不要求网页正在运行。未登记目录继续当前 npm；归属损坏、冲突或开发来源不可用时明确失败，不自动换版。默认链接仍由 npm 管理，旧安装须升级入口包后才具备此能力。
- `update`、`update check`、`installation status`、`web launcher` 和内部安装动作保持当前安装。`web` 不带 `--target` 时保持本安装的目录列表，带目标的普通 `web` 按归属选择；显式 `projects/product/buildr` 和图形启动器（Launcher）继续执行绑定来源。
- `buildr --version`、`buildr -V` 和 `buildr version` 输出当前实际执行 package 的版本；`buildr version --json` 输出 `buildr.version/v1`。
- `buildr help <command...>` 与 `buildr <command...> --help` / `-h` 使用同一 canonical 帮助主题。
- 未知命令默认向 stderr 输出简洁错误、有限建议和 `buildr --help` 提示，并以 2 退出；携带 `--json` 时 stdout 只输出 `buildr.cli-error/v1`，stderr 为空。
- `-v` 不作为版本别名，为未来 verbose 语义保留；本 change 不提供 Shell completion。

## 首次使用

以下命令由智能体（Agent）执行，或供选择手动操作的人参考。先检查已有安装，并使用满足安装包 `engines.node` 要求的 Node.js；已有工作内容应保留，不重复初始化或擅自覆盖。

### 安装 Buildr

当前产品要求运行它的 Node.js 满足 `>=24.15.0`；安装包不会自动下载替代版本。工作空间（Workspace）声明的受管 Node.js 只供该范围拥有的子进程使用，不能替代产品的安装要求。先检查 `node --version` 和 `npm --version`，再查询 npm 官方仓库：

```bash
npm view @buildr-ai/buildr dist-tags --json --registry https://registry.npmjs.org/
```

正式版轨道（Stable Track）对应 `latest`，候选版轨道（Candidate Track）对应 `next`。检查标签指向的实际版本：若 `latest` 仍带预发布标识，就不能报告已有正式版。按用户选择使用确切版本；已有选择和授权在相同范围继续适用，不自动切轨或降级。

将 `<version>` 替换为已查实的版本，再检查该版本的 Node.js 要求并安装：

```bash
npm view "@buildr-ai/buildr@<version>" version engines --json --registry https://registry.npmjs.org/
npm install --global "@buildr-ai/buildr@<version>" --registry https://registry.npmjs.org/
buildr --version
buildr installation status --json
```

安装包包含命令行工具（CLI）与 Buildr Web。用户明确需要 macOS 或 Windows 的本机图形入口时，再安装 Buildr Web 启动器（Launcher），将其绑定到同一 npm 安装：

```bash
buildr web launcher install
```

Buildr 当前只承诺支持 macOS 与 Windows，在这两个平台也可通过下文的 `buildr web --target "<dir>"` 在浏览器中打开 Buildr Web。Linux 暂无支持承诺。

全局安装与启动器（Launcher）不会向尚未确认的工作空间（Workspace）写入内容，也不会安装智能体（Agent）的技能（Skill）；这些在确认目录并初始化时完成。

### 确认目录并初始化

安装后核对用户已经明确的目标目录；目标有歧义时才询问。用户也可以在智能体（Agent）工具中打开目录后要求初始化。核对当前智能体（Agent）的身份与支持情况：

```bash
buildr runtime list --json
```

将下面的占位内容替换为已确认的值；`<agent>` 使用当前工具对应的标识，`<profile>` 选择 `personal`、`team` 或 `company`，`<dir>` 是工作空间（Workspace）根目录：

```bash
buildr init --agent "<agent>" --target "<dir>" --name "<name>" --description "<description>" --profile "<profile>"
```

`init` 默认先初始化源资产，将工作空间（Workspace）登记到当前产品对应的本机 Buildr Web 列表，再复用完整 `sync`，安装或更新 Buildr 技能（Skill）、投射当前工作空间（Workspace）的内容并给出最终诊断。登记无需网页正在运行，不启动服务或打开浏览器；同一目录已有登记时直接复用，不重复添加，也不转移另一产品渠道的管理归属。已知身份使用 `--agent`；未知身份可省略，保留唯一既有接入方式，没有既有方式时采用 `agents-standard`。多个不等价方式要求明确选择。仅需源资产时使用 `buildr init --source-only --target "<dir>"`；该模式不登记本机列表、不建立网页管理归属，且与 `--agent`、`--adapter` 互斥。

登记失败时，源资产仍保留，命令明确报告本机登记未完成及原因，不继续宣称整体初始化成功；按诊断修复后重新执行原初始化命令即可接续。登记成功后的同步或最终诊断失败，不撤销登记或源资产，按输出的 `buildr sync` 指引恢复，无需重复初始化或手动添加目录。

`--adapter <adapter-id>` 显式选择文件约定，不替换真实品牌身份；未知适配器（Adapter）、非法品牌或互斥参数都在写入前失败。已选实现失败时保留错误，不切换其他实现，也不以纯源资产结果冒充完整初始化。根据最终结果继续项目（Project）、服务（Service）和第一项工作。`init` 与 `sync` 不隐式安装用户级技能（Skill），文件准备成功也不证明当前会话已加载。

### 打开 Buildr Web

打开已初始化的工作空间（Workspace）：

```bash
buildr web --target "<dir>"
```

也可以通过启动器（Launcher）打开 Buildr Web，从本机列表选择已登记的工作空间（Workspace），再配置项目（Project）、服务（Service）和代码库（Repository）。此前已初始化但尚未登记的目录，可以在选择页使用“添加已有工作空间”；上述带 `--target` 的打开命令也会按既有保护补齐登记。

启动器（Launcher）的状态检查、修复或卸载使用 `buildr web launcher status|repair|uninstall`。

页面内主动检查位于顶部更多菜单的“检查更新”。发现可安装更新或有待继续事项时才显示更新图标；下载完成后再确认安装，随后分别核验软件包、已有启动入口、网页恢复和实际运行版本。启动入口失败可独立修复，网页恢复失败可单独重试交接，均保留已成功的安装结果；未安装启动入口时跳过。候选版也检查更高的正式版，低于当前版本的目标不会提供安装。

工具支持情况与使用注意事项见[运行时适配参考](agent-runtime-adapters.md)。

### 后续维护

已有安装与工作空间（Workspace）的更新，按当前 Buildr 技能（Skill）处理。更新产品与更新工作空间（Workspace）是不同动作，不能以其中一项代替另一项；不要自行切换已选版本轨道或降级。

标准技能（Skill）目标采用一级 `.agents/skills/<skill-id>/SKILL.md`，保留源目录及随附文件的相对路径。所有权回执（Ownership Receipt）属于 `.buildr/agent-runtime/<workspace|user>/<ownership-id>/skill-projection-ownership-receipts/` 本机控制状态；标准共享根（包括 Cursor/TRAE 技能）统一归属 `agents-standard`，专用规则（Rule）保持独立。旧品牌或旧运行时根内回执（Receipt）及嵌套受管目录仅在身份、完整内容、权限和目标安全均可证明时迁移；冲突、漂移、额外未知文件时整组零写入。迁移后不要用旧版 Buildr 继续管理；回退需要完整的操作前文件与回执（Receipt）备份。

`buildr update` 只更新安装回执（Installation Receipt）证明的当前 npm 安装或开发检出（Development Checkout）：前者更新同一安装位置中的软件包，并自动将该安装中正在运行的旧版 Buildr Web 切换到新版；后者按 Git 状态更新源码，开发版正式激活仍由自举执行器负责。来源不明时停止。它不接收 `--target`，不负责同步工作空间（Workspace）。

npm 更新后的网页交接由新版独立进程执行，复用认证退出、启动锁与健康检查；无需重新打开或安装启动器（Launcher），没有运行实例时不额外启动。切换时网页短暂中断，旧服务中未完成的生成可能取消。安装更新与网页切换分别报告；退出被拒绝、超时、归属冲突或新版未就绪时，保留已成功的安装并报告交接原因。软件包已经更新、网页仍旧时，可再次运行同轨道更新恢复交接，不重复安装软件包。

结果中的 `webUpdate.status` 分别用 `not-running`、`current`、`restarted`、`failed` 表达未运行、已是当前版、已切换和切换失败；失败带具体原因。只有核对新版服务健康身份后才报告 `restarted`，不据此宣称浏览器已加载的前端代码也已刷新。包更新成功时，网页切换失败不会抹去顶层 `status: updated` 的安装事实。

开发环境、开发版与发布版共用一套 `~/.buildr/resources/`。普通 `sync` 消费当前共享技能与附件，不因调用程序的随包内容不同而替换共享集。软件更新负责显式发布完整资源；Buildr 自举激活由唯一执行器使用 `sync <agent> --publish-resources`，先核对并发布本次交付来源，再同步工作空间。该选项不是普通用户同步的默认步骤；候选工作树禁止借此发布真实用户资源。较低版本不能回退覆盖当前集，同版本不同内容只在显式发布时选择来源。

共享集变化会刷新可重建的本机入口，保留工作空间自有技能、规则和定制源。共享目录存在但清单缺失、损坏或不是普通文件时，准备会按当前安装重建完整共享集，不再因底层文件错误而无法重试；目录顶层含 Buildr 无法识别的内容时保留原样，报告真实路径与条目并提示移走后重试。局部附件缺失或损坏会报告具体资源，已准备工作空间仍可打开；查看共享位置显示实际共享集，而非假定它必须等于当前安装包。未升级的旧程序仍可能执行旧覆盖逻辑；共存程序需要一起升级，单边升级不能约束旧二进制。

用户要求“更新工作空间”或“同步工作空间”时，智能体（Agent）先判断根目录是否由 Git 管理：受 Git 管理时，按 `buildr.git-operations/v1` 能力绑定（Capability Binding）选择提供者（Provider），明确目标目录、上游和更新动作，成功后执行 `buildr sync <agent> --target <workspace>`；不受 Git 管理时直接同步。所需提供者（Provider）不可用，或遇到本地改动、分叉、冲突等需要决定的情况时，停止相关更新与同步并保留现场，不自动执行 `stash`、`reset`、`rebase`、`merge` 或覆盖文件。Git 更新成功后不重复询问同步。

`buildr sync` 同步当前本地工作空间（Workspace）的产品源能力，安装产品入口技能（Skill），投射当前智能体运行时（Agent Runtime）并执行最终诊断（Doctor）；它不隐式更新 Git 或 Buildr 产品安装。

更新或同步由已获 Git 交付授权的 Agent 执行时，运行 `buildr sync <agent> --target <workspace> --json` 并在同一轮消费 `handoff`。每个动作包含工作树、分支、提交、上游、既有变更、操作和文件内容凭据。用 `buildr sync review --target <workspace> --input <同次结果文件> --json` 重验现场，把 `ready-for-closeout` 的精确路径交给原项目收尾。状态或内容漂移时先核对是否已经交付，避免重放。网页更新可读同格式的有界回执，自动派发需要可绑定的执行会话和明确 Git 写入授权。

### 入口不可用与恢复

命令帮助可离线使用，不依赖工作空间（Workspace）已经初始化。`buildr help init`、`buildr help skill install`、`buildr help sync` 和 `buildr help mutation recover` 分别说明当前参数；首次安装仍以前文 npm 入口为准，联网失败时不要猜测版本。

| 当前问题 | 恢复依据与完成条件 |
|---|---|
| 命令无法启动 | 核对实际 Node.js 与安装包 `engines.node`；按前文安装入口修复。能输出 `buildr --version` 和 `installation status --json` 后再处理工作目录。 |
| 产品入口技能（Skill）缺失或未发现 | 先确认宿主身份和 `runtime list --json` 支持情况，再运行 `buildr skill install <agent> --target <dir>`；按该工具要求刷新或开始新会话。投射成功不等于当前对话已加载。 |
| 初始化中断，或工作空间（Workspace）投射过期 | 保留已经初始化的源资产；按诊断修复具体问题后运行 `buildr sync <agent> --target <dir>`，消费其最终诊断（Doctor），不重复初始化。 |
| 源资产写入事务中断 | 读取诊断给出的事务标识和当前 `mutation recover` 帮助，只对有完整日志及备份的确切事务恢复；不手工删除锁或猜测半完成状态。 |
| 启动器（Launcher）无法打开网页 | 用 `buildr installation status --json` 和 `buildr web launcher status` 核对绑定；按诊断选择 `repair`，不把网页未刷新误判为安装包未更新。 |

需要独立诊断时明确传入 `buildr doctor --agent <agent> --target <dir> --json`；`init --agent` 或 `sync` 已返回同一现场的最终诊断（Doctor）时直接复用。未确认宿主时只暂停依赖该运行时（Runtime）的动作，不借用其他适配器（Adapter），也不扩大为所有工作都不能继续。

## 本地源码开发

在 Buildr 产品检出目录，从工作空间根运行 `projects/product/buildr dev`。主入口默认为 `http://127.0.0.1:4458`，主页面、`/harness/`、API 和热更新同源；不再使用 5173/5174，也不再提供 `--web-port`、`--harness-web-port`。可用 `--port <固定端口>`、`--target <workspace>` 和 `--no-open`。

- 两个前端修改由 Vite 更新；编译错误在页面层报告，修复后自动恢复，不重启模型执行。
- 后端连续保存合并处理，先准备与导入检查，再协调宿主重启。失败时保留原运行或尝试用上一份保留代码恢复；不会回滚源码、依赖安装或数据库。终端分别显示目标、实际采用快照和失败/恢复结果；同源认证的 `GET /api/v1/development/status` 可读取当前观察。
- Harness 后端通过新进程准备包、生成接口并交接运行单元，随后协调宿主；旧执行、后台工具和等待回答仍归原代次。结果未知只观察，不自动重发业务写入。
- 正式开发安装与源码更新共享互斥窗口，自举激活期间暂停相关更新，结束后重读并认证同一来源再恢复；不抢占未知进程或其他工作树。开发模式不是正式交付证明。
- `Ctrl+C` 停止本命令拥有的网页与监听；独立执行后台不被强制停止，开发数据和预览保留。任务工作树运行必须设置隔离的 `BUILDR_APP_DATA_DIR`，不能用未集成候选更新保留开发环境。

独立 Harness 使用源码入口 `buildr-harness web --profile development --live`，在其默认 9519 端口提供同源热更新，仍使用自己的启动器票据和会话，不能借用 4458 登录；显式源码模式会兼容采用当前已准备后台，原执行继续归旧代次。普通独立网页保持静态模式；已显式启用的 live 端点在兼容后台交接后继续恢复。改变源码根或关闭 live 可通过其公开本机网页管理连接的 `web.enable({developmentRoot: null})` 显式恢复静态模式。

预览仍是独立数据根与候选生产构建，不使用开发 Vite。开发配置仅按原有启动时复用与显式刷新语义沿用，不实时共享开发会话或数据。依赖安装与监督器自身代码变化不属于后端代码恢复范围；按项目准备入口更新依赖后重新启动开发命令，不让不完整依赖被冒充为成功更新。

## 工作空间（Workspace）与资产

当前全局模型分别登记项目（Project）、服务（Service）和代码库实例（Repository Instance）。项目（Project）通过 `serviceIds` 引用服务（Service），服务（Service）通过 `repositoryId` 引用一个实例；实例保存实际代码位置和 Git 来源，可承载多个服务（Service）。目录嵌套不决定业务归属，写入登记也不代表代码已准备。

```bash
buildr assets inspect --target "<workspace>" --json
buildr help assets
```

`inspect` 返回当前对象、引用、`revision` 和 `migrationRequired`。当前初始化仍可能返回需要迁移的清单；`migrationRequired: true` 时，核对返回的对象与重名问题，准备 `{"revision":"<刚读取的 revision>"}`，通过 `buildr assets migrate --target "<workspace>" --input "<json-file>" --json` 显式迁移，再使用返回的新版本。旧服务（Service）重名时还需提供明确的 `codeMappings`；迁移不搬动代码，不按相同地址合并不同代码库实例（Repository Instance）。

`buildr help assets` 与 `buildr assets --help` 提供当前动作的输入字段、目录观察要求和最小示例，可离线读取。写入使用 `--input <json-file>`，提交刚读取的版本和明确选择；版本冲突后重新读取并核对，不盲目重复写入。

项目（Project）关联必须提交完整的 `serviceIds`，解除关联保留服务（Service）和代码。已有目录先读取相应的 `*-candidates`，再提交候选的观察值；目录变化时重新核对。登记只保存身份与来源，不执行克隆、拉取、切换分支或搬迁。`assets remove` 和兼容的 `assets delete` 都只取消登记；代码库仍被服务（Service）引用时拒绝移除。

| 命令 | 用途 |
|---|---|
| `buildr init [--agent <agent>] [--adapter <adapter-id>]` | 默认初始化源资产并完整同步标准或已选文件约定，安装产品入口技能（Skill）、投射并执行最终诊断（Doctor）。仅源资产使用互斥的 `--source-only`。 |
| `buildr web [--target <workspace>] [--no-open] [--replace-mismatched-development]` | 启动或复用只监听 `127.0.0.1` 的默认本机 Web 应用；默认打开浏览器，登记和切换多个 Workspace，`--target` 登记并打开指定 Workspace。`--replace-mismatched-development` 仅 development 实例：运行中的开发版与当前来源不匹配或缺少来源证明时，先认证退出旧实例再按当前来源启动；来源仍匹配的实例照常复用，正式版及与更新交接、Launcher binding 的组合拒绝该选项。 |
| `buildr web preview start\|list\|stop` | 启动、查看或停止隔离的开发预览。带 `--task <task-id> --target <canonical-workspace>` 时，Preview使用matching Task Worktree并保存精确owner；停止时复核Worktree evidence与进程secret。不带Task时保持独立checkout preview。`start --reuse development[:facet,…]` 显式沿用开发版模型目录或智能体运行时，已存在副本默认复用，`--refresh-reuse` 原子刷新；`stop --purge` 在停止确认与owner匹配后删除实例根。 |
| `buildr installation status [--json]` | 分别报告receipt证明的npm CLI、Buildr Web Launcher、Buildr Web Dev、当前安装与当前Web实例的版本、路径、runtime role、protocol、payload和ownership identity；不扫描PATH。 |
| `buildr web launcher install/status/repair/uninstall` | 从verified formal npm安装显式创建、诊断、修复或卸载本机Buildr Web Launcher；wrapper只执行binding中的Host Node和同一package entry。Windows 入口经 `wscript.exe` 隐藏运行的 `.vbs` 托管 `.cmd` runner，后台启动不占用控制台窗口，输出写入 Launcher 自有日志。Development checkout使用隔离的Buildr Web Dev入口。 |
| `buildr project create <code>` | 创建或登记 Project；`--name`/`--description` 设置 metadata，`--repo`、`--remote`、`--integration-branch` 声明独立 Git source，并补齐空 `commands.yml` requirement context。 |
| `buildr assets create service --input <json-file>` | 当前全局服务（Service）登记入口，输入包含当前 `revision` 和明确的服务（Service）、目录及代码库选择；通过 `assets associate` 维护项目（Project）引用。 |
| `buildr service create <project>/<service> <repo-ref>` | 仅保留给未迁移的旧工作空间（Workspace）。存在全局 `services/manifest.yml` 时会要求使用 `assets create service`，不能作为新用户接入入口。 |
| `buildr worktree create\|inspect\|cleanup\|prune [<task-id>]` | 窄Git worktree provider。`create`接受branch/start point与显式Project/Service selectors；`inspect`复核checkout/branch/HEAD/clean/registration；`cleanup`要求每仓成对提供expected source与delivered完整提交；`prune [--task <task-id>] [--dry-run]`仅在锁内复核全部成员目录不存在、Git worktree 未登记且对应本地分支不存在后清理孤立 provider evidence。它不判断Task完成，也不准备Runtime、CLI、依赖、projection或动态资源。 |
| `buildr project verification inspect\|validate\|update` | 读取、校验或按expected identity更新Project测试地图。候选由Agent从真实测试、构建脚本、CI和说明形成，Application不生成内容。 |
| `buildr task verification record\|inspect` | 保存或读取开发完成后的Task验证报告。Agent直接调用项目测试工具；Buildr不生成计划或代跑测试。 |
| `buildr task create\|inspect\|update\|activate\|complete\|abandon` | 在主工作空间（Canonical Workspace）的 SQLite 中维护 Task Record v4，`create\|update --brief-file <utf8-file>` 保存任务说明，`update --clear-brief` 显式清空。除`create`外的写动作都必须提交刚观察到的`--expected-record <digest>`。完成只保存真实结果摘要，不保存`noChange`、Git、验证、环境或发布事实。终态Task可通过`update`登记固定本机复盘文档或显式更正业务事实。 |
| `buildr task brief migrate <task-id> [--dry-run] [--expected-record <digest> --expected-materials <digest> --expected-document <digest>]` | `--dry-run` 零写入返回观察版本；实际导入必须提供三个版本。显式导入唯一旧说明，校验记录、关联及实际正文版本；保留原文件和其他材料，释放旧说明关联，不覆盖已有正文。 |
| `buildr task brief migrate --all [--dry-run] [--target <canonical-workspace>] [--json]` | 在明确批次授权内逐项观察与导入旧说明；`--dry-run` 只读报告，不迁移。各项成功、缺失、冲突及部分完成分别返回。 |
| `buildr task commits <task-id> [--target <canonical-workspace>] [--json]` | 只读查询任务范围内带有有效 `Buildr-Task` 尾注（Trailer）的当前可达 Git 提交（Commit），包含本机未推送提交。返回真实完整说明、哈希值（Hash）、来源、读取范围和局部诊断；不抓取远端，不写任务或 Git。 |
| `buildr code repositories [--task <id>] --target <workspace> --json` | 返回已登记代码库的稳定标识（ID）、本机位置、Git 身份、真实工作树（Worktree）目录与分组及局部诊断。`worktrees` 含具体成员 `id/repositoryId/groupId/path/branch/kind/taskId/available`，`worktreeGroups` 表达实际任务关联；跨库同任务归为一个选项，无任务关联的原生目录独立显示，不凭名称合并。`selectedWorktreeGroupIds` 默认选择 `main`，任务入口预选真实任务组；没有独立工作树（Worktree）时使用主目录并说明。任务代码库范围按关联服务去重，无可确定范围时显示全部，不裁剪文件树。 |
| `buildr code source-control-inventory [--task <id>] --target <workspace> --json` | 只读登记身份和目录，不执行 Git 扫描；待查来源以 `code_source_control_pending` 和空数量表达。按返回的实例标识逐库读取状态，不能把轻量清单作为 Git 写入依据。 |
| `buildr code source-control [--task <id>] --target <workspace> --json` | 全部登记实例及其Git实际主目录和关联工作树（Worktree）的分支（Branch）、本机上游、分层元信息与独立变更数量；不预读差异，不按任务证据过滤Git事实。库级汇总区分工作树的同名文件，未知数量为空值，单来源失败保留其他结果。返回与代码浏览器（Code Explorer）共享的 `checkout-…` 工作树标识与观察版本、全部/已读数量和截断；任务参数仅提供已确认范围的预选配对。 |
| `buildr code branches --repository <id> --worktree <opaque-id> --target <workspace> --json` | 只读查看具体工作位置的本地和远程分支（Branch），最多1000项。完整引用（Ref）、提交（Commit）、上游（Upstream）、当前位置和其他位置占用分别返回，远程项的 `localBranch` 只表达已确认跟踪关系；`observedRevision` 绑定当前位置、引用（Ref）、跟踪关系和占用。只读本机远程记录，不抓取（Fetch）。 |
| `buildr code authors --repository <id> [--worktree <opaque-id>] [--branch <local-name-or-full-ref>] --target <workspace> --json` | 在所选可达范围独立观察作者（Author）的姓名与邮箱身份，最多扫描最近2000条提交（Commit）及8 MiB对象；候选不依赖当前结果页或关键词，截断明确返回。同名不同邮箱分别保留。`currentAuthor` 独立返回所选具体工作位置的已配置姓名与邮箱，非空 `author.*` 优先、否则 `user.*`；缺失邮箱或不可确认时为 `null`，不猜测系统或环境身份。当前身份进入观察版本，网页“我的提交（me）”使用其准确邮箱筛选。 |
| `buildr code history --repository <id> [--worktree <opaque-id>] [--task <id>] [--branch <local-name-or-full-ref>] [--author-email <email>] [--query <text>] [--limit <1-200>] [--cursor <value>] --target <workspace> --json` | 读取本机可达历史、引用和完整提交（Commit）说明，未指定范围或 `HEAD` 使用当前位置；兼容本地名称，也支持完整 `refs/heads/…` 或 `refs/remotes/…`。按邮箱身份和关键词组合筛选后再分页，游标（Cursor）绑定条件与观察版本。检查最近2000条记录，默认每页200条；关键词只搜索实际检查范围，覆盖和后续游标明确返回。有效唯一 `Buildr-Task` 尾注（Trailer）及存在任务才提供关联，不抓取远端。 |
| `buildr code commit --repository <id> [--worktree <opaque-id>] --commit <full-sha> [--task <id>] --target <workspace> --json` | 固定完整提交的元信息及文件；根提交使用空内容，合并提交使用第一父提交，返回明确比较基线。 |
| `buildr code diff\|source-file --repository <id> [--worktree <opaque-id>] --path <relative> --area unstaged\|staged\|untracked\|commit [--task <id>] [--commit <full-sha>] [--expected-revision <value>] [--page <index> \| --line <number>] --target <workspace> --json` | 差异（Diff）与全文保持所选比较层；暂存内容读取索引（Index）对象。首次全文不传页码，续读传真实文件 `revision`；提交级观察版本不能冒充文件版本。差异最多5000行或8 MiB，正文沿用5 MiB完整文本、约512 KiB大文件分段及8 MiB图片边界；只接受各操作适用参数，保留路径和版本拒绝边界，详见[只读代码观察](../resources/runtime/skills/buildr/references/code-observation.md)。 |
| `buildr code directory\|file\|search --repository <id> [--path <relative>] [--task <id>] [--checkout <checkout-id>] [--worktree <same-id>] [--commit <full-sha>] [--query <text>] [--mode name\|content] [--show-ignored] [--page <index> \| --line <number>] [--match-query <text>] [--expected-revision <value>] --target <workspace> --json` | 与界面使用同一只读应用能力。`--checkout` 使用目录查询返回的具体检出标识，网页查询字段为 `checkoutId`；`--worktree`/`worktreeId` 是同一 `checkout-…` 身份的源代码管理别名，界面跳转将它准确传给代码浏览器（Code Explorer）的 `checkoutId`；每次读取验证当前登记与身份，已移除或同路径重建的旧身份明确失败，不能回退到主目录。未指定时兼容原默认/任务位置解析；固定提交（Commit）不依赖原工作树（Worktree）继续存在。`source` 返回实际 `checkoutId/worktreeGroupId`，历史版本两者为空。目录按层加载；当前与历史文本不超过5 MiB时完整读取，更大文本仅显示约512 KiB的只读段，图片保持8 MiB。文件的 `page` 返回0起始段编号、总段数、UTF-8字节起止位置、真实全局行号和首尾续行标志；切段不累积全文。`--page` 与 `--line` 二选一，续读指定段必须同时传上次 `revision` 的 `--expected-revision`；当前文件读取前后核对身份、大小和纳秒修改时间，变化返回 `code_file_changed`，历史文件绑定完整提交和文件对象。`--line` 可搭配 `--match-query` 在目标行内定位首个字面匹配，返回可选绝对字节范围 `matchOffset`/`matchEndOffset`；跨段匹配保留固定段边界。历史大文件流式读取 Git 文件对象，定位和读取共享15秒边界。当前目录名称/内容搜索使用 Buildr 进程 PATH 中的 ripgrep（rg），缺少时请按 Buildr 建议工具清单安装，按字面内容忽略大小写，默认搜索未忽略普通文件（含隐藏源码）；`--show-ignored` 放开忽略与构建目录排除，包括实际存在且被忽略的隐藏目录，仍不跟随链接或搜索 Git 管理目录。历史搜索只读取完整提交中的普通文件。每个代码库结果最多100个匹配文件、累计200个匹配行，文件按 `path` 分组，`occurrences` 提供各匹配行的 `line` 与 `excerpt`，原有字段仍保留首个匹配行，名称搜索的 `occurrences` 为空。文件或匹配行超限，以及15秒执行与8 MiB输出上限触发时如实报告部分覆盖，不再使用旧累计文件或字节预算。界面输入至少2个字符才搜索，CLI 与 HTTP 仍接受1–200个字符。任务参数核对受管工作目录；不抓取远端、不修改文件或任务。HTTP 查询使用 `filePath` 表达相对路径，`page`/`line` 为十进制整数字符串。 |
| `buildr task materials inspect <task-id> [--target <canonical-workspace>] [--json]` | 零写入读取独立任务材料清单、逐项正文、实际摘要、来源及局部诊断；无需 OpenSpec。 |
| `buildr task materials record <task-id> --materials <json-file> --expected-current <absent\|sha256-digest> [--target <canonical-workspace>] [--json]` | 按已观察版本整值更新材料引用；输入文件只包含 `schemaVersion: buildr.task-materials/v2` 与完整 `documents`，不保存正文或改变任务状态。 |
| `buildr task materials write <task-id> --path <relative-md> --content <utf8-file> --expected-document <absent\|sha256-digest> [--target <canonical-workspace>] [--json]` | 按已观察正文版本写入固定任务目录中的本机 Markdown；不写项目文件、不自动建立引用。 |
| `buildr development-workbench list\|read\|create\|update` | 读取或维护开发工作台任务与版本（`revision`）。`list` 支持 `workspace: "all"\|"unassigned"\|<workspaceId>`、`status`（`open` 置顶需人处理，`review` 涵盖 `acceptance` 与 `decision`）、`q` 与 `cursor` 并返回 `facets`；`create`/`update` 支持显式多选 `workspaceIds?: [<workspaceId>, ...]`（历史缺失任务仅从 `formalTaskKeys` 与 `materials` 的工作空间外键严格推导）；`update` 可传 `attention: {kind: "acceptance"\|"decision", reason}\|null`，并逐项提交 `addMaterial: {workspaceId, path, label, description?}`、`editMaterial: {id, label, description?}` 或 `removeMaterial: <material-id>`。原文件在已登记工作空间 `.buildr/local/artifacts/` 内，以工作空间相对路径引用。伙伴挂载时机见[工作台操作说明](../resources/runtime/skills/buildr/references/agent-operations.md#挂载任务资料)。 |
| `buildr task work-context inspect\|record\|respond <task-id>` | 独立工作摘要与显式待处理事项。`record` 使用 `--expected-current <absent\|digest>`、`--progress`、`--next-step`；可明确登记或清除事项。`respond` 以当前版本、事项身份和真实用户意见保存答复，不改变任务状态或完成结果。 |
| `buildr task parent inspect` | 只读查看整体目标、真实子任务及结果、完成观察身份和历史父计划。旧 record、reconcile、bind-child、refresh-planning、reconcile-child-delivery、accept 写入口已退役。父任务通过已有 task complete 提交当前版本、验收和明确用户授权。 |
| `buildr task verification inspect\|record <task-id>` | 读取或整值保存Workspace SQLite中的current任务验证报告。`record --report <json-file>`接收Agent在开发完成后形成的实际检查、选择范围、目标、结果、未覆盖项和结论；`inspect`可带当前内容identity判断报告是否仍适用。命令不生成计划、不执行测试、不绑定Candidate。 |
| `buildr rules render` | 按 `AGENTS.md` 的 scope 祖先链与子树投射规则内容；`rules add/remove` 与 `rules/manifest.yml` 已退役，既有文件保留为兼容内容。 |
| `buildr skills add/remove` | 只维护 workspace `skills/` 中的 Skill source；旧 `--scope .` 仅兼容并警告，Project scope 被拒绝。 |
| `buildr skills bind/unbind` | 仅维护 workspace 默认 binding；项目 scope 已退役，请求会在写入前拒绝。 |
| `buildr skills render [<agent>] [--adapter <adapter-id>] --destination workspace\|user` | 从 `--target <workspace>` 读取源资产，投射到工作空间（Workspace）或个人用户层；默认 workspace，不按品牌登记限制通用技能（Skill）。 |
| `buildr commands add/remove` | 维护 workspace Command catalog definitions；最后一个 definition 仍被 requirement 引用时零写入。 |
| `buildr commands check [--project <project> ...]` | 按显式 Project task context 合并 requirements 并观察本机环境；无 Project 时只检查 workspace defaults。 |
| `buildr component list/check/install/uninstall` | 管理 workspace 级 Skills、Command collections 与声明式 Skill Contribution。 |
| `buildr builtin list/uninstall/restore` | 查看或维护 Buildr 内置能力；required 能力不能卸载。`restore` 表示明确放弃该 Builtin 的本地修改；replacement 只接管可证明为 Buildr-managed 的 predecessor，恢复 source 后再运行 `sync <agent>` 收敛 runtime。 |
| `buildr update [check]` | 按安装回执（Installation Receipt）检查或更新当前 npm 安装或开发检出（Development Checkout）；不负责工作空间（Workspace）同步。 |

新 Workspace 使用 `.buildr/workspace.yml` 的 `buildr.workspace/v1` schema，并与 `skills/manifest.yml.workspaceId` 共享同一 UUID。旧 metadata 可以在 `buildr web` 中只读查看；`buildr sync <agent>` 通过同一 source transaction 显式迁移两份 Manifest，identity 冲突时零写入失败。页面修改使用 revision compare-and-swap，不自动覆盖 Agent、Git 或编辑器已经产生的外部变化。

任务记录（Task Record）使用闭合 `buildr.task-record/v4`。顶层状态为 `todo|active|completed|abandoned`，查询态 `open` 派生为待办和进行中。`intent` 是一句话目标，`brief: string | null` 是该任务唯一 Markdown 正文，非空时保留原始格式与内容，按 1 MiB UTF-8 字节上限校验；空值表示尚未填写。说明随主工作空间（Canonical Workspace）的任务数据库保存，不随代码分支或 Git 推送。详情返回正文，列表不读取或携带正文，但同一任务的记录摘要与详情一致。所有非创建写入比较当前 `recordDigest`；正文变化进入终态更正历史与父任务验收观察。

可空 `retrospective` 只保存本机复盘文档的 SHA-256 与 `pending-decision|decided`，不保存复盘正文、处置说明或后续关系。只保存子任务的 `parentTaskId`，反向关系由查询派生；`isParent` 保存明确父身份。更正终态记录继续使用真实原因，不能把导入的正文伪装成历史已有事实。

独立任务材料（Task Materials）的清单固定在 `.buildr/local/task-materials/<task-id>/materials.json`，新写入使用 `buildr.task-materials/v2`，只允许 `solution|implementation|delivery`。每项包含 `id`、`role`、`title` 与 `source`；来源为 `{kind:'task',path:<relative-md>}` 或 `{kind:'project',project:<code>,path:<project-relative-md>}`。这些过程正文仍以真实文件为权威，不复制进清单或记录。公开读写仅呈现 v2 过程引用；旧清单尚含唯一 `brief` 时，普通方案、实施或交付更新在内部保留该 v1 关联，不能隐式丢失迁移来源。任务本机文件在同一固定目录，项目文件按真实任务范围及工作树（Worktree）证据读取，候选缺失不回退主目录。

旧 `buildr.task-materials/v1` 清单保留受限读取，`brief` 只供遗留诊断及显式 `task brief migrate` 导入，任务说明节点不再读取文件或变更说明作为兜底。记录正文为空时，迁移比较记录、关联与实际正文版本，导入后释放旧说明关联；已有记录正文时，明确请求只释放退休关联并保留当前正文，包括部分导入后已编辑正文的恢复。两种动作均保留原文件和其他材料；缺失、安全失败、版本漂移及部分完成分别报告。批次不是全库原子提交，重试不能覆盖导入后已编辑的内容。普通列表、详情及材料读取均不自动迁移。

材料 `inspect` 返回 `buildr.task-materials-result/v2`，包含 `materialsDigest: absent|sha256-<64hex>`、清单、逐项 `content`、`actualDigest`、来源（Provenance）及局部诊断；本机正文写入返回 `buildr.task-materials-write-result/v2`。`record` 和 `write` 使用同一逐任务独占锁（Exclusive Lock），锁内重读并比较各自版本，原子发布（Atomic Publication）；冲突需重读判断。旧失效引用可安全修改元数据或解除，不阻止无关材料。读取不创建目录或清单。任务限定超文本传输协议（HTTP）入口为 `GET /tasks/:taskId/materials`、`POST /tasks/:taskId/materials`（`{expectedCurrent,documents}`）及 `POST /tasks/:taskId/materials/documents`（`{path,content,expectedDocumentDigest}`）；写入仍校验同源、会话（Session）、闭合字段与有界正文。记录说明通过已有任务创建/更新入口的 `brief` 字段维护。

变更的 proposal、design 等标准材料可按需要使用 `[任务说明](@task/<task-id>)` 进入当前工作空间的稳定任务正文；Buildr 不再生成、更新或专用展示额外 `brief.md`，已有历史文件仍按普通项目文档读取。任务记录中的项目文档引用使用明确 `projects/<project>/<path>`。导入时可证明的旧相对文档链接转为明确引用，未知链接报告诊断，不扩大文件读取范围；旧文件和归档内的原链接继续保持文件语义。

`task commits` 先确认任务存在，再读取其项目、服务、关联变更对应项目与已知任务工作树（Worktree）中的真实代码库（Repository）；不会扫描任意目录。没有项目、服务或关联变更的工作空间级任务（Workspace-only Task），只检查任务所属主工作空间（Canonical Workspace）根目录本身的 Git 代码库，不向父目录寻找替代来源。关联依据是实际提交说明（Commit Message）末尾的 `Buildr-Task: <taskId>`，正文普通提及不算关联。查询按真实代码库和完整哈希值（Hash）去重，读取本机当前可达引用；JSON 使用 `buildr.task-commits/v1`，必须结合 `status`、`coverage` 与 `diagnostics` 判断结果完整性。部分结果不能表述为确定的零提交，读取成功也不代表任务完成。旧提交不自动补尾注或改写历史。

工作台（Workbench）默认展示工作概览，并提供任务（Task）入口；文章位于工作空间（Workspace）区域。最近进展、下一步和显式待处理事项由独立工作摘要维护，人的答复按事项身份和已观察版本保护。置顶、接下来、关注、收藏和最近访问是本机偏好，与任务四态独立；查看概览不扫描 Git。旧任务深链继续可用。

Task Record、Task Verification与Planning/Completion Review以`.buildr/local/workspace.sqlite`作为单机持久化authority。复盘正文保存在被Git忽略的`.buildr/local/task-retrospectives/`，SQLite只保留Task上的文档摘要和决定状态。旧复盘current/source表、研发、旧收尾和统一Task Environment current表已删除，不建立history或双读。

默认 App 的用户级登记文件只保存规范化 Workspace root 和最近使用项；Workspace 名称、说明、Project、Service 与全局 Change 列表始终从 retained Workspace 实时读取。任务（Task）详情按“任务说明、方案设计、开发实现、任务收尾”组织内容，读取工作摘要（Work Context）、关联 OpenSpec 材料、原型、审查（Review）与验证（Verification），并展示完成摘要和本机复盘入口。“改动与提交”是独立阅读标签，不增加工作阶段，与命令使用同一只读应用。页面不启动专业执行，也不重新建立旧研发或机器交付状态库。

Project registry 使用 `buildr.projects/v2`：每个 Project 保存 UUID `id`、所属 `workspaceId`、可读 `code`、`name`、`description` 和 `source`。`source.path` 是文件系统物化位置；Git source 另外保存 URL、remote 和稳定的 `integrationBranch`。`currentBranch`、HEAD、dirty、upstream 与 ahead/behind 是实时观察状态，不写入 Domain。v1 registry 可只读查询，`buildr sync <agent>` 显式迁移；页面不会静默迁移、切分支、stash 或改写 remote。

当前服务（Service）保存 `id`、`workspaceId`、`code`、`name`、`description`、`type`、`repositoryId` 和 `modulePath`；代码来源由独立代码库实例（Repository Instance）保存，项目（Project）引用不建立唯一父级。旧 `service create --integration-branch` 仅作用于旧模型的 Git 来源，`--branch` 是兼容别名。当前分支、HEAD、未提交内容及上游差异由实际 Git 状态观察，不写回稳定来源声明。

Project根可选`preparation.yml`，长期说明Project-wide或Service-scoped真实准备入口。Agent只在当前动作需要时，从matching Project或Service根直接调用对应wrapper；没有额外准备的Project无需声明空步骤。Buildr不生成Task Plan、不保存选择和执行结果，也不把局部准备失败扩大为统一工作许可。

项目与服务登记后如存在声明差异，直接按职责处理：`project-testing` 负责测试及 `verification.yml`，`buildr` 准备指引负责 `preparation.yml`，`project-verification` 负责选择、实际执行与证据。登记事务与只读读取不自动写入声明；已有授权内的普通维护直接完成，只有授权缺失、外部效果或业务取舍反馈用户决定，不另设声明接入技能。

Git provider evidence使用`buildr.git-worktree-evidence/v1`，保存在Git common-dir的`buildr/task-worktrees/<task-id>.json`。它只包含repository selector、source/checkout、branch/start point、HEAD、clean、registration、remote和Git effects。成果交付后，Agent把已核对的逐仓source与delivered完整提交直接交给provider；provider复核source版本、dirty、registration和retained ref后才删除。provider不删除远端分支，也不执行交付或验证判断。若因手工命令或历史失败仅残留证据文件，`buildr doctor` 会分别指出可清理的孤立证据（`worktree.orphan_evidence`，可使用 `buildr worktree prune` 预览或清理）与仍关联本地分支/登记的悬空证据（`worktree.dangling_evidence`，需先 `worktree inspect` 核对）。

历史登记缺失时，`worktree inspect` 和 `worktree cleanup` 可使用 `--observed-checkouts <json-file>`。JSON 为数组，每项包含 `selector`、`sourceRepository`、`checkoutPath`、`branch`；路径使用规范绝对路径，完整列出根及独立嵌套代码库（Repository）。当前来源、Git 公共目录（Common Directory）、真实登记与占用必须核验一致；不能用观察输入覆盖已有证据冲突。调用方先确认任务归属、完整交付、正在进行的工作和需要保留的忽略内容。清理仍需全部源与交付提交（Commit），观察只在本次使用，不补造创建记录；返回 `evidenceSource: observed`，未知 `startPoint` 为 `null`。示例和输入格式见[工作树管理方法](../resources/workspace/skills/buildr/task-worktree/SKILL.md#缺少历史登记时接续)。

没有登记也没有明确对象时返回 `blocked` 和接续指引；实际删除或逐项确认对象不存在后才返回 `cleaned`。部分删除后可重传相同对象集合，重新核验版本与占用，结果区分删除和不存在确认。


## 外部系统连接（Connection）

`buildr connection-skill --help` 提供声明发现、实例及完整认证组维护、程序检查和专业执行。网页与命令使用同一应用，实例按准确技能源、定义及配置版本绑定；专业参数由所选程序解释。

| 命令 | 用途 |
| --- | --- |
| `buildr connection-skill definitions list --target <workspace> --json` | 发现已登记声明、绑定来源及可用性。 |
| `buildr connection-skill list --target <workspace> --json` | 读取当前实例及遮蔽认证的观察。 |
| `buildr connection-skill get --connection <id> --json` | 读取准确实例及当前 `revision`。 |
| `buildr connection-skill create --file <json-file\|-> --json` | 从明确输入保存团队实例和认证。 |
| `buildr connection-skill update --connection <id> --file <json-file\|-> --json` | 核对文件中的已观察版本后更新。 |
| `buildr connection-skill auth set\|clear\|use-team --connection <id> --file <json-file\|-> --json` | 独立保存或清除完整本机个人组；恢复团队认证仅在声明允许团队来源时可用。 |
| `buildr connection-skill auth migrate --connection <目标id> --file <json-file\|-> --json` | 明确迁移准确来源到本机个人组，核对双方观察及认证接收方；应用内部重新绑定，不输出秘密。 |
| `buildr connection-skill auth relocate --connection <id> --file <json-file\|-> --json` | 将当前本机应用身份的旧个人密文显式迁入规范工作空间 `.buildr/local/` 私有忽略目录；冲突不覆盖。 |
| `buildr connection-skill auth authorize --connection <id> --file <json-file\|-> --json` | 显式启动所声明的个人授权程序，完整新组只经私有通道加密保存，不输出令牌；取消或提交前失败保留原组。 |
| `buildr connection-skill remove --connection <id> --expected-revision <revision> --json` | 删除已观察实例，不操作外部数据。 |
| `buildr connection-skill check\|help\|test --connection <id> --json` | 分别核对程序依赖、读取离线帮助及执行只读测试。 |
| `buildr connection-skill run --connection <id> --expected-revision <revision> --program cli [--timeout-ms <10..300000>] -- <专业参数>` | 向所选专业程序交接准确实例；默认时限60000毫秒，认证不进入参数或普通输入。 |

所有命令可指定 `--target`。配置及认证只从受支持输入读取，不在参数中传密码；个人组存在时整组覆盖，失效不自动回退团队。执行前重读当前观察，冲突后重新判断。Nacos、Kibana 和 XXL-JOB 的详细动作查所选技能（Skill）及程序帮助，通用入口不维护另一份专业命令表。更多使用方法见[外部系统连接](../resources/runtime/skills/buildr/references/external-connections.md)。

`authentication.allowedSources: [personal]` 的定义只使用本机个人组，不使用或保存共享认证。`auth clear` 只移除本机组，不自动换账号；`auth use-team` 对此模式明确拒绝。`auth relocate` 输入为 `{expected:{teamRevision,localRevision,definitionRevision}}`；`auth migrate` 输入为 `{source:{id,authenticationSource,expected:{teamRevision,localRevision,definitionRevision}},expected:{teamRevision,localRevision,definitionRevision},removeSource:boolean}`，源和目标观察都须刚读取。迁移仅在同一绑定来源与准确认证接收目标间进行，目标已有不同个人组时停止；源删除明确指定且必须晚于目标保全。配置不兼容的旧实例只能作为可证明认证目标未变的迁移来源，目标须为当前兼容实例，不自动改写旧绑定。本人查看已保存密码仅由界面的显式单字段动作提供，不设输出秘密的命令行接口（CLI）。

`auth authorize` 同样使用 `{expected:{teamRevision,localRevision,definitionRevision}}`，无需读取或输入认证值。它只启动当前声明的专用个人授权程序；首次和重新授权使用同一准确实例动作，浏览器依赖、外部登录和范围由专业方法说明。成功结果只包含遮蔽后的实例；等待期间可以取消，提交前取消或失败不替换旧组。若保存已发生而持久化核验未确认，按实际诊断重新读取，不自动再次授权。

旧 `buildr connection` 已退役并提示现行入口，旧网页地址跳转到连接目录，旧应用接口返回退役结果。旧数据直接清理，不迁移为团队实例或新个人认证；按需要在现行入口自行建立实例。

## 服务本地运行

服务目录、详情、任务本地验证和命令行接口（CLI）共享本机运行实例。`--target` 指向规范工作空间（Workspace）；代码目录从已观察的服务工作树（Worktree）选择，不接受任意路径。

| 命令 | 用途 |
| --- | --- |
| `buildr service-runtime overview --target <workspace> --json` | 全部服务的本地状态；单服务定义与实例使用 `show --service <code>`。 |
| `buildr service-runtime worktrees --service <code> --target <workspace> --json` | 读取真实目录、主检出或任务归属、分支（Branch）、提交（Commit）和改动。 |
| `buildr service-runtime start --service <code> --worktree <id> --connection local\|remote --origin agent --target <workspace> --json` | 启动单项并等待就绪；连接二选一，仅对有已验证连接声明的前端生效。 |
| `buildr service-runtime restart --run <id> --connection local\|remote --target <workspace> --json` | 先核对原实例代码来源和新目标，再重启该前端；目标不可用时保留原前端。 |
| `buildr service-runtime task-show --task <id> --target <workspace> --json` | 读取任务范围服务、对应目录及实例；不回落主工作库。 |
| `buildr service-runtime task-start --task <id> --services <code1>,<code2> --connection local\|remote --origin agent --target <workspace> --json` | 只启动或复用明确选中的任务服务，逐项返回结果；一个编码即可独立启动。 |
| `buildr service-runtime log --run <id> --max-bytes 65536 --target <workspace> --json` | 按运行编号有界读取本机日志。 |
| `buildr service-runtime stop --run <id> --target <workspace> --json` | 停止准确受管实例，任务停止逐项核对该任务运行编号。 |

任务默认本地后端，主工作库前端默认固定远程测试后端；本地连接只使用同任务或主工作库匹配的唯一已就绪后端及其实际地址。独立前端缺目标时界面禁选；任务同时选中后端时先等待其就绪，不暗中启动未选服务。运行定义缺失时由智能体（Agent）在授权范围实际验证后保存；连接快照和进程就绪均不等于业务验证完成。具体选择、失败接续与定义字段见[服务本地运行指引](../resources/runtime/skills/buildr/references/local-services.md)。

本模块已暂停 QA 部署，`plan`、`deploy` 及对应网页入口移除；旧 `environments` 兼容忽略，用户已有配置、连接及历史不自动删除。独立外部系统操作继续走通用连接程序。

## 独立 MySQL 查询

通过 `buildr connection-skill definitions list`、`list` 及 `get` 选择准确的内置 `mysql-connection` 实例及当前 `revision`。连接配置与完整认证继续由通用连接入口维护；`buildr-mysql` 随主包安装，只通过私有进程间通信（IPC）执行测试、数据库发现、结构摘要与受控变更；查询工具使用独立 `buildr mysql-query`，始终单条只读。

| 命令 | 用途 |
|---|---|
| `buildr mysql-query databases --connection <id> --expected-revision <revision> --target <workspace> --json` | 列出当前账号可访问的数据库。 |
| `buildr mysql-query tables --connection <id> --expected-revision <revision> --database <name> --json` | 读取当前数据库的表；`columns` 另加 `--table <name>` 读取字段。 |
| `buildr mysql-query query --connection <id> --expected-revision <revision> --database <name> --sql-file <file\|-> --json` | 使用明确实例观察执行单条只读查询，沿用 100/500 行、10 秒和 4 MiB 限制。 |
| `buildr mysql-query preferences --connection <id> --expected-revision <revision> --json` | 只读取得实例的本机启用库、当前库和独立偏好版本。 |
| `buildr mysql-query save-preferences --connection <id> --expected-revision <revision> --file <json-file\|-> --json` | 按文件中的 `{enabledDatabases,currentDatabase,expectedRevision}` 保存偏好；不修改连接或认证版本。 |

所有命令可指定 `--target`。版本或完整认证来源变化后重新读取，不回退团队组或同名实例。连接页的“查询”动作打开独立查询工作面；偏好与团队配置分别保存。

未传 `--database` 时使用连接默认库，`--database ""` 明确不设当前库。只执行单条只读查询；无最外层 LIMIT 时补充 100 行，显式 1—500 保留，超过 500 拒绝。每次最多 10 秒、4 MiB，失败不当作完整结果。

受控变更只经 `buildr connection-skill run --connection <id> --expected-revision <revision> --program cli -- apply ...` 执行。被标记为 `prod` 的连接一律拒绝；未声明环境时按非生产执行并在结果中标注。`DROP TABLE` 与 `TRUNCATE` 默认拒绝，可在连接配置开启允许破坏性语句。一次只执行一条语句：数据修改必须带 `WHERE` 并显式提供受影响行数上限，结构变更不接受上限且不可回滚。写前以 `fingerprint` 返回的结构摘要核对目标，未知结果不自动重试。

结果的 `columns` 与行数组 `rows` 按位置对应，支持重名列和空结果表头，大整数与小数以文本保留精度。`limitReached` 只表示达到本次限制，不推断总数或自动读取下一页。查询结果不落库，启用库和当前库是每个实例独立的本机偏好。

## Runtime 与诊断

| 命令 | 用途 |
|---|---|
| `buildr runtime list` | 查看标准默认值、静态适配器（Adapter）、已知品牌映射、文件能力及证据边界。 |
| `buildr doctor [--agent <agent>] [--adapter <adapter-id>]` | 只读检查资产、当前产品安装、所选或已有受管运行时（Runtime）文件及已声明外部命令（Command），报告问题与修复建议。 |
| `buildr render [<agent>] [--adapter <adapter-id>]` | 组合投射规则（Rule）与工作空间（Workspace）技能（Skill），不安装产品入口技能（Skill）。 |
| `buildr sync [<agent>] [--adapter <adapter-id>]` | 同步本地产品源能力，安装产品入口技能（Skill）、投射并执行最终诊断（Doctor）。 |
| `buildr runtime check [<agent>] [--adapter <adapter-id>]` | 专项比较所选文件约定在目标作用域的期望状态。 |
| `buildr skill install [<agent>] [--adapter <adapter-id>]` | 只安装产品入口 Buildr 技能（Skill）。 |
| `buildr mutation recover <id>` | 从完整 transaction journal/backup 恢复未完成 source mutation。 |

`doctor` 的 `ok` 为兼容字段，只表示没有 error，不表示 workspace 已无需处理。Agent 应同时读取 `health.workspaceValid`、`health.ready`、`health.actionRequired` 和 `repairPlan`：例如只有 actionable warning 时，结果可以是 `ok: true` 但 `ready: false`。canonical workspace identity 要求根 `AGENTS.md`、`.buildr/workspace.yml` 和 `projects/` 同时存在；只存在其中一部分时报告 `incomplete`，不会误判为已初始化。

默认 doctor 分三层声明诊断边界：`core` 每次检查 workspace identity、mutation recovery 和 root registries；`conditional` 只在相关 scope、资产或 selected Agent 适用时检查 Project/Service、Rules/Skills、package assets、Commands 与 runtime；`specialty` 是显式场景。对已声明的独立 Git Project，doctor 会比较 remote、`integrationBranch` 和本地实时状态，但不会执行 Git 修改；它不深检 OpenSpec active change，也不运行 build/test。需要更多细节时进入对应 Git、OpenSpec、验证工作流。

`codex`、`dsh`、已退役品牌（`cursor`、`qoder`、`trae`、`trae-work`、`workbuddy`）及未登记的有效品牌都选择 `agents-standard`，只有 `claude-code` 是已注册的专有例外并保留专用文件约定。`--adapter` 是严格选择，只接受当前登记的适配器（Adapter）取值，错误不回退并列出支持取值；品牌标识区分大小写，只允许字母、数字、点、下划线和连字符。省略选择时优先保留唯一既有受管方式；多个不等价方式只读可列出，写入前需明确选择。无既有方式则默认标准，不伪造品牌。

诊断分别表达请求 `runtimeId`、实际 `adapterId`、选择原因和文件状态；产品不再探测品牌安装与版本，`supported` 只表示可准备所选文件，不能解释为品牌已经安装或会话已经加载。未传身份的诊断只检查已有受管方式（无既有方式时检查标准），不会为所有未安装适配器（Adapter）制造缺失噪声。具体路径、刷新方式和证据边界见[运行时适配参考](agent-runtime-adapters.md)。

通用技能（Skill）省略 `runtimes`；明确列表继续按请求品牌限制适用性，不因共享标准而扩权。历史产品拥有的完整品牌列表可升级为通用，用户缩小的列表、绑定和卸载状态保留。共享根中仍有启用来源的技能（Skill）不会因本次品牌未选择而被清理；品牌差异导致相同技能（Skill）的正文或绑定不一致时报告冲突，不后写覆盖。

## Commands 三层模型

- workspace `commands/manifest.yml` 与 `commands/**/manifest.yml` 是唯一 catalog definition source，保存 `id`、`executable`、version probe 和最小 `installHint`。
- `projects/<project>/commands.yml` 使用 `buildr.project-commands/v1`，只保存 `id`、required/optional、可选版本约束和用途；它不复制 definition。
- `commands check` 的 `catalog`、`requirements`、`effectiveConstraints`、`observations` 和 `findings` 分别表达源定义、业务要求、合并结果、本机观察和诊断。重复 `--project` 表达跨 Project task context；不兼容版本约束在 probe 前以 `command_requirement_conflict` 失败。

Buildr 不 render 或安装 Commands，不保存 binary、token、cookie、登录态、license 或个人配置。machine warning 只说明当前环境与有效 requirement 的差异；安装、升级或登录仍需要用户单独授权。

## Project 测试能力声明

`projects/<project>/verification.yml` 只接受closed `buildr.project-verification/v4`测试地图。每项testing family声明稳定id、Project/Service scope、purpose、sourcePaths、testRoots、完整command或Agent入口、选择指导与requirements，不列举具体测试文件，也不保存一次性计划或运行结果。

`project-verification` 根据用户目标、实际改动和公共调用面选齐相关静态检查（Static Check）、单元测试（Unit Test）、集成测试（Integration Test）与端到端测试（End-to-End Test，E2E），直接调用项目实际工具并交付证据。用户可指定具体检查、某类全量或相关范围，不要求正式任务或比较基线。Buildr 产品推送前执行已登记服务全部静态检查（Static Check）与单元测试（Unit Test）；其他项目遵循其明确政策。测试失败先修复或如实报告；已有且仍为 `active` 的任务可通过应用（Application）保存实际报告。

没有声明或没有适用能力时，doctor 不产生 finding，`project-verification` 在实际结果中报告覆盖缺口。文件存在时 doctor 只做 closed schema、路径、scope 与资源引用校验，不运行命令或探测测试环境。`project-testing` 从真实构建脚本、持续集成（CI）、文档和已有测试维护测试登记；已授权的事实维护直接完成，业务取舍、授权缺失或范围扩大才反馈用户决定。

current Task报告使用`buildr.task-verification-report/v1`，绑定Task scope、Agent提交的实际内容版本和current Project测试地图identity，保存实际checks、选择范围、targets、结果、gaps与结论。Task Verification Application只提供`record|inspect`并整体替换current报告；`inspect`按调用方内容identity与current测试地图派生`current|stale|unknown`。它不创建Execution Record，不保存stdout/stderr或临时路径，也不决定Task完成或交付。

## Skill capability contracts

`buildr.skills/v3` 为每个 workspace Skill 保存稳定 `assetIdentity`/`sourceIdentity`，并支持 versioned contract、provider `provides`、consumer `requires` 和 workspace 默认 binding。项目能力上下文 `buildr.project-capabilities/v1` 已退役，旧 `capabilities.yml` 不参与解析；Doctor 只读提示，同步自动清理确认安全的空需求/绑定及技能名单文件，其他内容保留，不自动迁移。安装 provider 本身不会静默改绑。

Contract 格式、scope 规则、替换示例以及 `ready` 的边界见 [Skill Capability Contracts](skill-capability-contracts.md)。

## Product maintenance / workflow internal

- `buildr package check/build`：产品 package 维护和构建，不是普通 workspace 日常命令。
- `buildr openspec converge <change> --project <project> --target <actual-work-root> --json`：Buildr OpenSpec单一收敛事务；target是Agent已确认的当前Workspace或matching Worktree。内部检查相关变更冲突，使用锁定 OpenSpec 1.13.0 完成规范写入与归档，并保留必要的文件观察与中断恢复；仅恢复时已确认规范全部写入才使用`archive --skip-specs`，结果为`passed|blocked|recovery-unprovable`。
- `buildr openspec convergence inspect <change> --project <project> --target <workspace> --json`：只读检查仍存在的未决事务Receipt及before/expected/actual；active Change未开始或Change已归档时返回`not-applicable`。它不写canonical、Receipt或archive，也不用于环境清理后的长期审计。
- `openspec audit`、`openspec baseline create`、阶段型`openspec check`、`openspec sync-plan`与`openspec sync-apply`均已删除；旧调用返回标准unknown-command。
- `openspec baseline create`、阶段型 `openspec check`、`openspec sync-plan` 与 `openspec sync-apply` 均已删除；旧调用返回标准 unknown-command 且不会读取或写入旧 sidecar。标准规范解析、重建和正常写入由锁定上游负责，Buildr 不另行实现同一算法。
- `skills migrate-project-assets` 已删除。legacy Project Skill source 继续 fail closed，当前 Buildr 不复制、合并、改写或删除其 bytes；升级前需使用旧版本完成迁移，或人工审阅后整理到 workspace `skills/`。

这些命令可执行，但不构成普通用户需要记忆的 public asset API。

## 内部实现边界

`bin/buildr.mjs` 是稳定的 npm 命令入口。正式安装包包含打包后的 `runtime/buildr.cjs` 与 `payload/`，不依赖开发目录中的完整 `src/` 模块树；具体内容由[发布打包实现](https://github.com/BuildrAI/Buildr/blob/dev/skills/buildr-release/scripts/release-artifact.ts)确定。内部文件不是公开 JavaScript 接口（API），不承诺文件级导入兼容；维护约定见[命令架构](cli-architecture.md)。

## 远端 Skill 请求

resolved `skill-url` 默认具有有限请求时间。维护者可设置：

- `BUILDR_REMOTE_SKILL_INACTIVITY_TIMEOUT_MS`
- `BUILDR_REMOTE_SKILL_TOTAL_TIMEOUT_MS`

值必须是 `1..120000` 的整数毫秒。生产环境建议为 resolved source 提供 `sha256-<hex>` integrity。

父任务使用 `task create --parent-task` 或 `task update --parent-task` 明确标记；`--parent <id>` 表示子任务归属。完成父任务时提供 `--expected-record <recordDigest>` 与 `--parent-completion <json-file>`，输入格式由随包 `task-manager` 说明。子任务完成不自动完成父任务。

## 被动来源与内容对象读取

`buildr agent-assets source inspect --target <workspace> --input <JSON-file|-> --json` 是独立被动只读入口；`--target` 可为工作空间（Workspace）根或其内部当前目录，仅沿当前目录祖先寻找最近元数据入口，再核对工作空间身份，不扫描其他目录或登记表。文件的相对定位器仍相对已确认工作空间（Workspace）根，实际调用方宜传绝对定位器。该入口不需要网页服务，不启动应用、不修复投射、不登记工作空间（Workspace）、不写业务或遥测。输入版本为 `buildr.agent-asset-source-observations/v1`，包含可选 `scope` 和 `observations`。`scope` 是已登记项目（Project）的查看上下文（Viewing Context），不是来源权威或扩大读取许可；每个对象的 `scope` 单独返回真实登记范围。当前规则（Rule）只解析工作空间（Workspace）根清单和核心区块，不冒称支持项目级规则清单。每项需明确 `id` 与 `type`（`file`、`skill`、`task-brief`、`task-material`、`capability`）；文件和技能（Skill）使用实际 `locator.path`，可附 `resourceBase`、`provider` 和 `adapterId`，当次正文用 `observedContent` 或完整 `observedDigest: sha256-<64hex>`。裸名称和提供者字符串不能证明归属。

输入可选 `mode: metadata|content`，默认 `content` 保持独立读取兼容。`metadata` 返回身份、定位、版本、片段范围和依据，`current` 为 `null`、`observed` 不含正文。DSH 当次来源采集（Capture）以实际读取摘要调用此模式，不发送普通用户正文；保存后的查看路径直接读取原事件来源及片段，不调用本接口反查历史。

输出版本为 `buildr.agent-asset-source-result/v1`，按项返回 `detected`、`unknown`、`conflict` 或 `error`，以及对象身份、实际来源作用域（Scope）、`providedBy`、`managedBy`、当前正文及摘要值（Digest）、观察版本、依据和局部诊断。`historical: matched-current` 仅表示观察文本或摘要值（Digest）与当前权威内容相符，不证明当时治理状态、模型采纳、规则遵循或任务完成；无历史证据时是 `unknown`。历史核心规则（Rule）只确认精确匹配旧原文的区块；混合文件保留区块外内容的独立关系。根文件没有旧区块时返回未知，不要求生成或恢复默认规则。投射技能（Skill）需实际定位器与当前回执逐文件摘要匹配。

一次最多 32 项，输入与返回正文分别限 2 MiB，完整 JSON 输出（含包装和换行）限 2 MiB，单份文本限 512 KiB；标准输入等待和查询检查有 5 秒边界。路径越界、秘密、符号链接、特殊文件和局部回执冲突仅影响相关项。当前只读取明确目标工作空间（Workspace）内的源和投射；用户层或其他工作空间（Workspace）的技能（Skill）位置不因同名被自动授权。本来源观察入口仅返回 Buildr 自身方法与能力内容；`task-brief` 与 `task-material` 返回 `unknown` 和 `source_user_material_excluded`，不调用正文读者。经 Buildr 能力访问资料时仅关联调用和必要对象引用；普通任务（Task）及资料读取接口保持原行为。普通产品源码不是方法来源。

严格来源读取（Strict Source Read）在读取正文前、返回正文前，均通过保持打开的根目录及叶文件的文件描述符（File Descriptor）核对实际内核（Kernel）路径，随后始终读取同一个文件描述符（File Descriptor），不重新按可变路径打开文件。它不把重复路径检查冒充原子目录遍历，也不证明同一文件不存在其他硬链接别名（Hard-link Alias）。Linux 使用 `/proc/self/fd`，当前 macOS 使用固定 `/usr/sbin/lsof` 的本进程两个已持有描述符查询，关闭域名和端口解析，不用外壳（Shell）、不扫描其他描述符，不安装依赖或启动服务；查询输出和等待时间有界。平台机制缺失、模糊或路径已变时，仅相关来源读取失败，不降级到旧路径校验。Windows 的严格来源读取（Strict Source Read）当前未支持；原有普通技能（Skill）及任务（Task）读取接口不会因此整体关闭。

## 专业结果的接续

Nacos 的专业接口地址与可选网站明确分开，配置版本 1 保留为不兼容事实，不隐式迁移认证。完整方法由所选技能（Skill）说明，通用入口不猜测专业目标。

专业程序提供 `--result-file` 时，按帮助使用受限本机新文件接续准确结果。Nacos 的授权范围及原文位置从该文件读取；普通展示可能遮蔽业务标识，不能作为准确机器输入。文件保存失败不撤销已发生的外部效果，先调查真实目标，不盲目重发。

## Agent service 对话

`agent` 包含八个命令，统一使用本机 Agent service HTTP 接口，不维护任务数据：

```bash
buildr agent send '请检查当前代码' --target /path/to/workspace --json
buildr agent read <conversation-id> --target /path/to/workspace --limit 50 --json
buildr agent stop <conversation-id> --target /path/to/workspace --json
```

`--target` 默认当前工作空间目录；也可用 `--workspace-id <id>` 指定当前本机实例中已登记的空间，两者互斥。需先运行对应配置的 Buildr Web；命令不启动服务、不接受远程 URL、不生成访问令牌。`send` 不接受 `--connection` 或 `--model`，可指定 `--permission-mode default|full-access`。省略权限时使用 `full-access`；接入未声明支持时使用其原生 `default`，显式选择不受支持的模式仍报错。`send` 不接受 `--connection`，只自动选择唯一已启用且就绪的连接；零个或多个连接时明确报错，不创建对话。连接与模型仍由服务端校验。

`send` 默认创建新对话后依次预发送、发送，显式使用 `--conversation <id> --skip-questions` 时在指定对话开启新一轮。失败时若已创建对话会保留并报告 ID；超时或冲突不会自动重发，应先用 `read` 核对。`read` 核对状态后读取 entries，支持 `--before <sequence>` 和 `--limit <count>`，保留服务分页信息，不标记已读、不回答待处理问题。`stop` 使用刚观察到的版本与执行身份；没有执行、已终止或已请求停止时只返回当前结果。冲突不自动重放，也不会强杀进程。


```bash
buildr agent list --target /path/to/workspace
buildr agent list --query '关键词' --limit 100 --json
buildr agent reply <conversation-id> <request-id> '用户明确给出的回答' --target /path/to/workspace
buildr agent continue <conversation-id> '继续检查' --target /path/to/workspace
```

`list` 默认遍历 conversations 接口全部分页（包含隐藏对话），以中文表头显示对话标识、标题、状态和最后更新时间；`--query` 使用服务端文本过滤，`--limit` 指定每页数量而非总条数，`--json` 返回原始对话数组。范围遵循服务端列表语义：没有消息或工作的空白对话不在列表中。不直接读取数据库，避免依赖内部存储结构、锁和迁移状态，也保留统一的工作空间隔离。

`reply` 先 observe，再从当前待处理请求取得原执行身份，携带当前版本调用 `requests/:requestId/reply`。文本回答原样作为 `answer` 提交，即使像 JSON 也不自动解析。结构化问题使用可重复的 `--option 问题ID=选项ID`、`--other 问题ID=补充文本`，或 `--answer-json '{"问题ID":["选项ID或自由文本"]}'`。三种输入方式互斥；问题与选项均使用 `read` 返回的准确 ID，不能用显示顺序或标签代替。单选只能有一个值；多选可重复指定同一问题；仅允许自由回答的问题可以提交补充文本。CLI 核对完整问题集合、选项、单选/多选和 allowOther 后提交原生结构化 `answer`。请求不存在、已处理或冲突时报错，不重试。

```bash
buildr agent reply <conversation-id> <request-id> --option 'plan=a' --other 'notes=补充说明'
buildr agent reply <conversation-id> <request-id> --answer-json '{"plan":["a"],"notes":["补充说明"]}'
buildr agent send '新的要求' --conversation <conversation-id> --skip-questions
```

`send --conversation <id> --skip-questions` 在同一个 `conversationId` 下跳过当前挂起的问题卡片、开启新一轮，保留历史且不生成卡片答案。两个参数必须一起使用；沿用当前连接、账号、模型、档位、推理和权限，不接受覆盖配置。CLI 先 observe，以当前版本、原执行身份和完整问题集合预发送，再调用 `pending-send` 持久投递；返回待发送状态不代表已完成执行，应使用 `read` 核对。仅接受当前执行的完整问题卡片集合，不处理审批、旧轮问题或已有待发送内容；问题或版本变化时拒绝，不自动新建对话、不重放未知投递。服务记录旧卡片未回答，由现有机制保留并善后旧执行。跳过不代表同意；新一轮仍缺必要业务决定时必须重新询问。

`continue` 先 observe，只在对话空闲、没有未结束的保留执行、待回答问题及排队消息时，沿用原参与者的连接、模型及已有执行配置，调用 prepare-send 和 send。对话标识保持不变，不调用 create。运行中或状态未知时报错，不自动转为 supplement 或 pending-send；需先核对状态并等待空闲，或由用户明确停止执行后再继续。所有命令拒绝缺失或无效工作空间标识；失败和超时均不盲目重试。

### 运行中补充与事件重放

```bash
buildr agent supplement <conversation-id> '补充要求' --target /path/to/workspace
buildr agent replay <conversation-id> <event-id> --target /path/to/workspace
```

`supplement` 先观察原执行，再以准确 runId、participantId、generation 调用既有 supplement。沿用原连接，不新建对话、不把新内容当作卡片回答；未受理、已结束、未知状态、已有待发送内容或原执行器不支持时明确报错。返回 delivery=unknown 时先 read 核对，不盲目重发。

`replay` 只重放已保存的 Webhook 事件，不重发模型输入。eventId 必须为完整 64 位十六进制；服务核对事件所属 workspace 和 conversation 及配置目标，原样保留 payload、eventId 与 timestamp。未知事件、错误作用域或不同通知目标均拒绝。通知的自动补推由发送端负责，不需要接收端调度。公共事件格式见 [智能体事件契约](agent-event-contract.md)。

CLI supplement 显式使用 sameRunOnly=true，仅向原 runId 追加。挂起问题卡片时不接收该补充；需要放弃卡片并开启新轮时用 send --conversation <id> --skip-questions。投递过程中原轮已结束则返回 rejected 并保留内容，不自动转成新轮；delivery=unknown 仍须先读取核对，不能重发未知操作。
