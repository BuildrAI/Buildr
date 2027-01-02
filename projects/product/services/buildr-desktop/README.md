# Buildr Dev

macOS 自用开发入口。以 Desktop 为先，复用 buildr-web 当前完整页面及已有的 Harness 组件。暂不另开 Harness Web 窗口、不调整业务模型，不删除原有 Web、CLI 或 Launcher。此版本依赖本机开发检出和 Node，不能作为独立安装包分发。

## 开始

使用可信的开发检出。按项目 preparation.yml 准备 buildr-harness、buildr-harness-web、buildr 和 buildr-web 的依赖与开发产物。进入 projects/product/services/buildr-desktop，使用满足项目 .node-version 的 Node 24 和 npm：

```sh
npm ci
npm run typecheck
npm test
npm run dev
```

首次构建会准备 Electron、生成 .dev/Buildr Dev.app、使用本地临时签名并打开。首次启动还要准备开发服务。已有同名应用时先核对其绑定目录，勿覆盖。开发工作空间由自举执行器在“应用程序”安装带来源登记的 Buildr Dev.app，不能用本地临时构建覆盖。旧的 Buildr Desktop Dev 用户目录继续存放窗口信息。它仍从原检出的 .dev/desktop.cjs 启动，不能删除工作树、依赖或移动 Node。若移动开发目录、升级 Electron 或更换 Node，退出外壳，移走原 .dev 应用，重新构建并替换自己的副本。不要把开发副本发给别人。

## 在应用中开发自己

- Desktop 与 Buildr Dev 共用主检出的 127.0.0.1:4458 及 Buildr Dev 数据目录。优先连接既有服务；无实例记录时使用主检出开发入口启动。Desktop 仅保留自己的 Electron 窗口存储与日志，不复制账号。浏览器 localStorage 不会跨应用同步。
- 日常使用默认保留现有服务的构建方式。需要编辑页面或后端时选择“开发 → 启用前后端热更新”。先保存所有访问同一服务的窗口，确认后在原端口切换到主检出 buildr dev。忙碌、身份变化或无法确认空闲时不切换。此操作影响所有连接该服务的窗口，热更新期间首次加载通常更慢。菜单中“在 Finder 显示主检出”和“在 Finder 显示桌面源码”分别定位两处代码，外壳可以位于任务工作树。
- 修改 buildr-web/src 时 Vite 自动更新。可热替换的组件或样式保留当前页面；依赖边界变化可能刷新。⌘R 会重新核验服务并刷新当前地址。
- 修改 buildr/src、bin 等由原有 buildr dev 监督器准备并切换快照。4458 上的页面和 Vite 保留，业务 API 子进程使用动态回环端口。候选就绪且普通请求收尾后切换，事件流断开后由页面续接。准备失败或等待超过 5 秒保留旧代。更新桌面、Vite 宿主、监督器本身仍需保存输入后重启。后台重启不会自动重发 Agent 指令。
- 自举安装后会核对正在运行的开发外壳，版本变化且页面可安全离开时正常重开并恢复同源地址。未运行不拉起；有未保存输入、身份不明或旧版尚不支持交接时，保存后再重开。仅安装成功不表示当前窗口已换版。
- 本地手动开发时，修改 buildr-desktop/main.ts 或 runtime.ts 后，用“开发 → 快速编译并重启外壳”（⌘⇧R）。esbuild 只重编主进程；成功才原子替换并重启。编译失败保持窗口。也可运行 npm run build 后退出重开。快捷键和自动重启都会检查各窗口的编辑器、未提交文本及助手、讨论和对话的临时草稿。请按提示保存或处理对应内容后再按 ⌘⇧R。预填值、搜索和额外空闲窗口不会阻止重启。
- 点击红色关闭按钮隐藏，Dock 恢复。⌘Q 只退出 Electron，开发服务独立留驻，便于快速重新打开。不能凭端口号结束进程。

## 故障与验证

用户目录为 ~/Library/Application Support/Buildr Desktop Dev，dev.log 记录从此应用拉起的服务输出。~/Library/Application Support/Buildr Dev/development-live.json 可检查准备、切换与失败状态。instance.json 含秘密，请勿粘贴或提交。端口占用时核对服务归属；不强杀其他实例。正式验收应另用主程序实际托管的构建产物，热更新不能替代正式验包。

手工回归：双击启动 → 启用热更新 → 编辑主题样式确认 HMR → 修改并撤销后端代码确认两次恢复 → 再验 HMR → 快速重启外壳核对后台 PID 不变 → 核对仍连接 4458。勿在有未保存输入或关键任务时执行切换实验。

## 本地独立测试版

Desktop 从包内直接读取页面，独立版后台只提供本机 API。选择「窗口 → 在浏览器打开」才启动浏览器托管，使用一次性本机入口。选择「停止浏览器访问」仅关闭浏览器托管。正式退出会同时停止本安装的业务后台。不要转发链接。升级旧候选前需先确认原后台已安全退出。独立版不监听源码、仅在用户确认后更新应用包。

支持 Apple 芯片（arm64）和 Intel（x64）的 macOS 独立制包。包内 Node 要求 macOS 13.5 或更新版本。两版共用 `standalone.ts`、正式页面、后台、Harness 和桌面版本。新功能在原有入口开发，不分两套源码。

构建机使用 macOS 和官方 Node 24.21.0。按 preparation.yml 准备 Harness 和 Buildr 前后端后，在本目录执行 `npm ci`，确认 Electron 42.11.16 已安装（如 npm 跳过下载，运行 `node node_modules/electron/install.js`）。执行 `npm run package:app` 默认按当前 Node 架构构建，也可指定 `npm run package:app -- --arch=x64` 或 `--arch=arm64`。Intel 输出 `.dev/x64/Buildr.app`，Apple 芯片输出 `.dev/Buildr.app`，不会覆盖旧包。仅作本地测试，临时签名不证明发布者身份。可在首次启动前移到用户应用程序目录。

双击打开；使用 Application Support 下独立的 Buildr Candidate 和 Buildr Desktop Candidate。未配置外部工具或账号时在设置中补齐。不要向测试版导入正在使用的工作空间。Mac 关窗隐藏，Windows 关窗可选择最小化保留运行。⌘R 重新核验并刷新。⌘Q 或菜单退出需确认；退出前自行保存未发送草稿。确认后记录运行中的会话、取消排队发送并停止任务，核验后台退出。下次启动在一个窗口勾选要继续的任务并一次确认，默认不选；关闭或按 Esc 不继续，未选任务保留历史；状态不明请先核对原对话。停止不撤销已发生的操作。窗口菜单可重试或定位日志。不支持 npm 覆盖更新。

验收：用隔离主目录及仅系统 PATH 启动移出检出的应用，验证单实例、取消退出、恢复窗口和持久化。用隔离的空对话和设置检验后台重启后回读，不发送真实指令。另在全新 macOS 用户下验证 Finder 首启；隔离目录不能替代该项。真实供应商登录和公开分发不在此验证范围内。

### 独立智能体

候选版内置锁定的 npm，并将 Harness 运行时放在候选数据域内。首次安装需要联网，不要求终端、全局 npm 或已有智能体。在设置 → 智能体点击接入。若有多个来源，推荐由 Buildr 独立管理。选择本机程序仅使用它的可执行文件，不导入外部账号；仅信任自己维护的程序。其他位置的 CLI 可先用智能体菜单指定，再重新检查。仅受管的程序不支持该选择。外部程序自行更新，失效后不会自动改绑。程序就绪后仍须到模型页登录。

验收时使用两个隔离 HOME：一个不提供任何工具路径，经页面下载官方最新兼容 Codex 并重开验证；另一个提供本机命令，验证选择前不执行、选择后检查版本。确认两个环境都没有创建公共 Buildr/runtime。登录、模型调用和测试工作空间写入需使用独立授权，不从开发版复制凭据。

### 智能体下载源

在 macOS 菜单栏「智能体 → 下载源」选择自动、国内镜像优先或仅 npm 官方源。只影响下次通过本应用准备或升级的 npm 智能体，不改全局配置。进行中需要先取消，等清理结束再重试。自动模式同时向 npm 和 npmmirror 请求同一包开头最多 64 KiB，优先使用先返回有效样本的来源。官方模式不请求镜像。

版本与依赖仍由 npm 官方源确定。镜像优先和自动模式用无脚本的官方锁文件，按平台筛选有 SHA-512 的包；镜像文件经摘要核对后才复用。镜像缺失、超时或校验失败由官方源补齐，不执行第二次安装脚本。需要能够访问官方元数据，不提供离线安装。界面按当前包显示已传输字节及可核实的比例、估计速度与剩余时间；程序就绪另经版本检查。

## macOS 试用包

沿用上面的独立版依赖准备（Node 使用包含根目录 LICENSE 的官方发行包）。先按下节配置公钥，安装 Xcode 命令行工具。在本目录执行 `npm run package:dmg:both`，正式页面只构建一次。只需一个架构时执行 `npm run package:dmg -- --arch=x64` 或 `--arch=arm64`，不指定则使用构建 Node 架构。跨架构制包需要联网，从官方获取对应的 Electron 和 Node，按本地锁定摘要校验后解压，不需要 Rosetta，也不替换开发用 Electron。

| “关于本机” | 目录 | 安装镜像 | 摘要 | 签名后更新清单 |
| --- | --- | --- | --- | --- |
| 处理器为 Intel | `.dev/desktop-<版本>-x64/` | `Buildr-<版本>-x64.dmg` | `SHA256SUMS-x64` | `desktop-update-x64.json` |
| 芯片为 Apple 系列 | `.dev/desktop-<版本>/` | `Buildr-<版本>-arm64.dmg` | `SHA256SUMS` | `desktop-update.json` |

每个目录另有同名更新 ZIP 和本地来源记录 `source.json`，不覆盖已有目录。改版本时同步本目录 package.json 与 lockfile，不要求发布 npm。未提交检出仅供演练。[公开发布流程](../../knowledge/docs/flows/open-source-release.md)默认使用三端联合发布；以下双 Mac 命令仍可用于单独验包。不要替换已有资产或发布演练包。

验包时分别验证镜像和解压后的 ZIP：`hdiutil verify` 核验 DMG，核对摘要、`codesign --verify --deep --strict`、`lipo -archs`（主程序、Electron 框架与助手、Node、更新助手分别应为 x86_64 或 arm64）。同一次双架构构建的两份来源记录须有相同的 `applicationPayloadDigest` 和公钥。跨架构时制包仅在宿主 Node 上验证内置 npm 脚本，不能替代目标 Mac 实测。分别在对应芯片的 Mac 上按上面的独立版验收步骤试用、检查更新。

在隔离环境挂载、拖入应用程序、推出后打开，核验签名、版本、权限、许可和无私有数据。使用原独立版数据目录。更新时先保存输入并完成任务，选择「Buildr → 退出并准备更新」，等待确认及应用退出后替换；无法确认时不要覆盖。旧版无此菜单时完成工作后重启 Mac，不重新打开窗口，启动前替换。真实网络下载和全新账号另验，不把隔离主目录当成 Gatekeeper 实测。

## 一键更新与发行签名

独立版在首次就绪 10 秒后静默检查一次，也可以点「检查更新…」。更新发现优先读取不消耗 GitHub REST API 匿名配额的 `releases.atom` 与候选标签的 `expanded_assets` 页面（支持 `ETag` 条件请求与 10 分钟跨重启发现缓存）；仅在订阅无法确认时（如请求失败、格式异常或最新 10 条均无适用本架构的桌面发行）回退至官方最近 100 条 Release API。限流冷却期按主机隔离并保留已有发现缓存，避免 `api.github.com` 冷却阻塞非 API 发现或下载。检查入口、来源、结果及弹窗事件记录在 `desktop.log` 的 `[update]` 行中。仅有另一架构的版本会跳过；清单或 ZIP 缺一时会报错。点击「立即更新」后下载，签名、摘要、实际程序架构等校验通过且确认空闲才退出。需要应用所在目录可写，不自动提权。临时签名仍可能需要 macOS 批准；应用内签名不代替 Apple 公证。0.1.0 需用 DMG 手动升级一次。

发行负责人首次在受控环境创建 Ed25519 密钥对，长期保存并离线备份私钥。私钥不得放入仓库、应用、普通构建环境或日志。将 `BUILDR_DESKTOP_PUBLIC_KEY` 指向对应的 PEM 公钥文件；制包后，在签名环境中从本服务目录分别运行 `node sign-update.ts --arch=x64 < /安全位置/私钥.pem` 和 `node sign-update.ts --arch=arm64 < /安全位置/私钥.pem`，生成各自的签名清单。正式验收前核对更新公钥与前一版一致。密钥丢失或轮换需重新通过可信 DMG 建立信任，不从下载清单采纳新公钥。

演练使用独立 HOME、可写目录和临时密钥。以同一密钥构建两个不同版本，通过测试替身返回预发布列表、签名清单和实际 ZIP，确认原进程退出、原路径重启且新后台空闲。另用无法启动的测试包验证安装助手回退。不得替换日常安装或发布演练包。

助手使用同卷目录交换。启动服务明确拒绝且没有活跃实例时交换回原版；启动结果不明、启动后业务故障不自动回退。每次更新的另一份应用留在应用同级 `.buildr-update-*` 隐藏目录（访达按 ⌘⇧. 显示）。核对版本和数据兼容后再手动清理或恢复，不覆盖运行中的应用，不回滚数据库。

## 桌面三端制包和 Windows 安装

按上文准备依赖和 Ed25519 公钥，在 Mac 上使用 NSIS 3.13（Homebrew makensis，或设置 MAKENSIS 与 NSISDIR；Apple 芯片 Mac 缺少工具时自动下载并校验临时工具），执行 `npm run package:desktop`。共享正式页面和后台，输出两个 DMG 目录及 .dev/desktop-<版本>-windows-x64/。Windows 单独验包用 `npm run package:windows`。制包时下载经校验的 Windows x64 Node 和 Electron。Windows 用 `node sign-update.ts --windows` 从标准输入签署 Setup 清单。详见[发布流程](../../knowledge/docs/flows/open-source-release.md)。

在 Windows x64 双击 Setup.exe，当前用户安装到 %LOCALAPPDATA%\Programs\Buildr；从开始菜单启动，在系统已安装应用中卸载。无 Authenticode 发布者签名，核实来源后使用，不关闭系统保护。旧便携版需先选择“退出并准备更新”，手动运行一次 Setup。窗口和业务数据分别保存在 LocalAppData 下的 Buildr Desktop Candidate 和 Buildr Candidate，卸载保留。启动后自动检查或菜单检查；同意后下载已签名清单对应的 Setup，空闲时退出、替换、重启。换包不强杀。更新签名不等于系统签名。

三端更新从 desktop-v<版本> 取对应资产。新 Intel 客户端仍读取历史 desktop-x64-v 标签；只识别独立标签的旧 Intel 客户端需手动安装一次新版。保留 Apple 芯片原有更新格式。业务功能共用 standalone、工作台和 Harness，平台差异只在安装、更新、菜单和运行环境分别适配。

可选原生验收只在全新 Windows x64 虚拟机运行：使用同一演练密钥制作 0.0.1、0.0.2 两版 Setup，和 0.0.2 的签名清单放在同一目录。准备 Node 24、相邻 buildr 的 playwright-core 与 PowerShell 7。执行 `node test/windows-smoke.ts <安装包目录> --disposable-vm`，实际安装、打开、检查后台复用、模拟更新源、运行升级程序、核对重启及卸载后数据保留。不要在已有 Buildr 的用户环境运行。
