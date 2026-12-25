# Buildr Desktop Dev

macOS 自用开发入口。以 Desktop 为先，复用 buildr-web 当前完整页面及已有的 Harness 组件。暂不另开 Harness Web 窗口、不调整业务模型，不删除原有 Web、CLI 或 Launcher。此版本依赖本机开发检出和 Node，不能作为独立安装包分发。

## 开始

使用可信的开发检出。按项目 preparation.yml 准备 buildr-harness、buildr-harness-web、buildr 和 buildr-web 的依赖与开发产物。进入 projects/product/services/buildr-desktop，使用满足项目 .node-version 的 Node 24 和 npm：

```sh
npm ci
npm run typecheck
npm test
npm run dev
```

首次构建会准备 Electron、生成 .dev/Buildr Desktop Dev.app、使用本地临时签名并打开。首次启动还要准备开发服务。已有同名应用时先核对其绑定目录，勿覆盖。可将生成的 .app 复制到“应用程序”。它仍从原检出的 .dev/desktop.cjs 启动，不能删除工作树、依赖或移动 Node。若移动开发目录、升级 Electron 或更换 Node，退出外壳，移走原 .dev 应用，重新构建并替换自己的副本。不要把开发副本发给别人。

## 在应用中开发自己

- Desktop 与 Buildr Dev 共用主检出的 127.0.0.1:4458 及 Buildr Dev 数据目录。优先连接既有服务；无实例记录时使用主检出开发入口启动。Desktop 仅保留自己的 Electron 窗口存储与日志，不复制账号。浏览器 localStorage 不会跨应用同步。
- 日常使用默认保留现有服务的构建方式。需要编辑页面或后端时选择“开发 → 启用前后端热更新”。先保存所有访问同一服务的窗口，确认后在原端口切换到主检出 buildr dev。忙碌、身份变化或无法确认空闲时不切换。此操作影响所有连接该服务的窗口，热更新期间首次加载通常更慢。菜单中“在 Finder 显示主检出”和“在 Finder 显示桌面源码”分别定位两处代码，外壳可以位于任务工作树。
- 修改 buildr-web/src 时 Vite 自动更新。可热替换的组件或样式保留当前页面；依赖边界变化可能刷新。⌘R 会重新核验服务并刷新当前地址。
- 修改 buildr/src、bin 等由原有 buildr dev 监督器准备并切换快照。新服务 ready 后桌面核对 PID、身份和数据根，重载当前地址获取新会话。先保存未提交表单。后台重启不会自动重发 Agent 指令。
- 修改 buildr-desktop/main.ts 或 runtime.ts 后，用“开发 → 快速编译并重启外壳”（⌘⇧R）。esbuild 只重编主进程；成功才原子替换并重启。编译失败保持窗口。也可运行 npm run build 后退出重开。快捷键会重建页面，未保存状态可能丢失。
- 点击红色关闭按钮隐藏，Dock 恢复。⌘Q 只退出 Electron，开发服务独立留驻，便于快速重新打开。不能凭端口号结束进程。

## 故障与验证

用户目录为 ~/Library/Application Support/Buildr Desktop Dev，dev.log 记录从此应用拉起的服务输出。~/Library/Application Support/Buildr Dev/development-live.json 可检查准备、切换与失败状态。instance.json 含秘密，请勿粘贴或提交。端口占用时核对服务归属；不强杀其他实例。正式验收应另用主程序实际托管的构建产物，热更新不能替代正式验包。

手工回归：双击启动 → 启用热更新 → 编辑主题样式确认 HMR → 修改并撤销后端代码确认两次恢复 → 再验 HMR → 快速重启外壳核对后台 PID 不变 → 核对仍连接 4458。勿在有未保存输入或关键任务时执行切换实验。

## 本地独立测试版（P0b）

Apple Silicon macOS，构建机使用 Node 24.21.0。按 preparation.yml 准备 Harness 和 Buildr 前后端后，在本目录执行 `npm ci`，确认 Electron 42.11.16 已安装（如 npm 跳过下载，运行 `node node_modules/electron/install.js`），再执行 `npm run package:app`。输出 `.dev/Buildr.app`，不会覆盖旧包。仅作本地测试，临时签名不证明发布者身份。可在首次启动前移到用户应用程序目录。

双击打开；使用 Application Support 下独立的 Buildr Candidate 和 Buildr Desktop Candidate。未配置外部工具或账号时在设置中补齐。不要向测试版导入正在使用的工作空间。关窗隐藏，⌘R 重新核验并刷新，⌘Q 提示后只退出外壳；未发送草稿为会话级，完整退出前请自行保存。后台保留，不能在它仍使用包内文件时移动、替换或删除该应用。窗口菜单可重试或定位日志。不支持 npm 覆盖更新。

验收：用隔离主目录及仅系统 PATH 启动移出检出的应用，验证单实例、取消退出、恢复窗口和持久化。用隔离的空对话和设置检验后台重启后回读，不发送真实指令。另在全新 macOS 用户下验证 Finder 首启；隔离目录不能替代该项。真实供应商登录和公开分发不在此验证范围内。

### 独立智能体

候选版内置锁定的 npm，并将 Harness 运行时放在候选数据域内。首次安装需要联网，不要求终端、全局 npm 或已有智能体。在设置 → 智能体点击接入。若有多个来源，推荐由 Buildr 独立管理。选择本机程序仅使用它的可执行文件，不导入外部账号；仅信任自己维护的程序。其他位置的 CLI 可先用智能体菜单指定，再重新检查。仅受管的程序不支持该选择。外部程序自行更新，失效后不会自动改绑。程序就绪后仍须到模型页登录。

验收时使用两个隔离 HOME：一个不提供任何工具路径，经页面下载官方最新兼容 Codex 并重开验证；另一个提供本机命令，验证选择前不执行、选择后检查版本。确认两个环境都没有创建公共 Buildr/runtime。登录、模型调用和测试工作空间写入需使用独立授权，不从开发版复制凭据。

### 智能体下载源

在 macOS 菜单栏「智能体 → 下载源」选择自动、国内镜像优先或仅 npm 官方源。只影响下次通过本应用准备或升级的 npm 智能体，不改全局配置。进行中需要先取消，等清理结束再重试。自动模式同时向 npm 和 npmmirror 请求同一包开头最多 64 KiB，优先使用先返回有效样本的来源。官方模式不请求镜像。

版本与依赖仍由 npm 官方源确定。镜像优先和自动模式用无脚本的官方锁文件，按平台筛选有 SHA-512 的包；镜像文件经摘要核对后才复用。镜像缺失、超时或校验失败由官方源补齐，不执行第二次安装脚本。需要能够访问官方元数据，不提供离线安装。界面按当前包显示已传输字节及可核实的比例、估计速度与剩余时间；程序就绪另经版本检查。
