# Buildr

中文 · [English](README.en.md) · [下载桌面预发布版](https://github.com/BuildrAI/Buildr/releases) · [开始使用](#开始使用) · [文档](docs/README.md)

**Buildr 是面向多领域的智能体开发环境（Agent Development Environment，ADE）。**

在 Buildr 里，你既能和智能体一起完成任务，也能设计它下一次怎样工作。你提供项目背景、设定权限边界，再对照实际改动验收结果。一次工作结束后，项目资料、判断依据和验证方法都可以留下来，供下一次任务使用。

## 一份发布说明，两种做法

> 帮我核对新版的发布说明。逐条对照代码和测试，改掉不准确的描述，列出还没验证的功能。先别发布。

**想亲自把关每一步？** 在「直接对话」里，先让智能体找出每条描述对应的实现和测试。比如，构建出了安装包，能不能写成“已在真机验证”？你可以查看测试记录，决定措辞，再检查文档差异。

**想把整件事交给助手？** 在「助手」里说出目标。如果代码和文档在不同的工作空间，助手可以分别安排核查和修订，再把结果汇总给你。你可以从目标进入具体任务，打开执行对话，查看结论是怎么得出的。是否发布，仍由你决定。

## 为什么要有不同的工作台

做软件开发时，你关心哪个服务实现了功能、改了哪些文件、哪些测试通过了。跟进多项工作时，你更关心每个目标进展如何、哪里需要你做决定。Buildr 希望让不同领域的人都能从自己熟悉的工作对象出发，与智能体一起交付成果。

目前的重点是**软件开发和助手协作**。Buildr Development 用项目、服务和代码库组织研发工作；[Buildr Agent Bot](projects/product/knowledge/docs/flows/development-bot-handoff.md) 让你通过一个助手跟进多个目标。助手仍在改进，其他领域的专用工作台尚未推出。

无论采用哪种方式，文件都留在原来的目录里。你可以直接编辑，也可以把反复用到的约束写成规则，把核查步骤整理成[技能](projects/product/knowledge/docs/architecture/buildr-skill-system.md)。例如，下次准备发布说明时，就让智能体按同一份清单区分“已构建”“已测试”和“已发布”。

## 开始使用

桌面预发布版目前仅提供 **macOS** 安装包。**Windows** 独立客户端尚未发布，你可以[安装 CLI 和启动器](projects/product/services/buildr/docs/cli-reference.md#首次使用)，在浏览器中使用 Buildr Web。

### macOS 桌面版（预发布）

在 [GitHub Releases](https://github.com/BuildrAI/Buildr/releases) 按 Mac 芯片选择安装包。需要 macOS 13.5 或更高版本，无需另装 Node.js 或 npm。

| Mac 芯片 | 安装包文件名后缀 | 校验文件 |
| --- | --- | --- |
| Apple 芯片 | `-arm64.dmg` | `SHA256SUMS` |
| Intel | `-x64.dmg` | `SHA256SUMS-x64` |

Intel 首个预发布版（0.1.1）尚未在 Intel 真机上验证启动和升级，建议先在非关键环境试用。

先对照同一版本的校验文件核对 DMG。试用包使用临时签名，未经 Apple 公证。若系统提示无法验证开发者，仅在信任来源时按 [Apple 说明](https://support.apple.com/zh-cn/102445) 单独允许打开。若提示文件损坏或被管理策略阻止，请停止安装。

1. 打开 DMG，将 Buildr 拖入「应用程序」，推出磁盘映像后启动 Buildr。
2. 在设置中接入智能体。首次下载和登录需要联网。
3. 选择工作目录，打开直接对话，试着问：“请只读查看这个目录，告诉我项目从哪里开始、怎样验证。给出依据，先不要修改文件。”

### 更新桌面版

支持一键更新的版本启动后会检查 GitHub 预发布，也可选择 **Buildr → 检查更新…**。保存输入、结束任务后点击「立即更新」，应用验证下载包并重启。系统仍可能要求单独批准。ZIP 仅供更新器使用。

从 0.1.0 首次升级或需要手动安装时，保存输入、结束任务，选择 **Buildr → 退出并准备更新**，确认退出后再拖入替换。普通 ⌘Q 会保留后台。旧版没有该菜单时请先完成工作，重启 Mac（不重新打开窗口），打开 Buildr 前替换。保留已有独立版数据，不导入开发版或 CLI 账号。

### 其他入口与使用边界

- 习惯用终端或浏览器？参阅 [CLI 与启动器安装说明](projects/product/services/buildr/docs/cli-reference.md#首次使用)（macOS / Windows）和[工作空间使用指南](projects/product/knowledge/docs/guides/getting-started.md)。
- Buildr 以本机工作为主。文件可以通过 Git 共享，任务等本机记录不会自动跨设备同步。详见[当前使用边界](projects/product/services/buildr/docs/known-limitations.md)。

## 用 Buildr 开发 Buildr

**本仓库就是一个自举工作空间（Self-Bootstrapping Workspace）。** Buildr 用自身组织产品资料、工作方法和研发工作。`projects/product/` 保存产品知识、设计与规范，并关联实际实现；你可以从这个真实案例了解它怎样用于日常开发。

想参与开发，在智能体（Agent）工具中打开本仓库根目录，告诉它：

> 我想参与 Buildr 开发，请阅读仓库规则和产品开发说明，准备开发环境。

这是已有的工作空间（Workspace），无需重新初始化。开发使用仓库内的 `projects/product/buildr` 入口；实现组成、环境准备和检查方式从[产品开发入口](projects/product/README.md)继续阅读，贡献方式见[贡献指南](CONTRIBUTING.md)。

[反馈问题](https://github.com/BuildrAI/Buildr/issues) · [安全报告](SECURITY.md) · [MIT 许可证（License）](LICENSE)
