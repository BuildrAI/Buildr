# Buildr

中文 · [English](README.en.md) · [下载桌面预发布版](https://github.com/BuildrAI/Buildr/releases) · [开始使用](#开始使用) · [文档](docs/README.md)

**Buildr 是面向多领域的智能体开发环境（Agent Development Environment，ADE）。**

**不同领域，需要不同的工作台。** 开发软件时，你要看代码改动、运行测试。做个人创作时，写文章需要能对照资料改稿的编辑器，做视频则需要能逐帧调整画面和声音的时间线。即使和同一个智能体合作，你也需要不同的工具来查看、修改和验收成果。

## 同一期视频播客，三种工作台

假设你在经营一档视频播客，既要维护节目网站，也要把最新一期访谈做成文章和短视频。下面是我们设想的工作台分工：

- **软件开发｜给播放器加上章节跳转。** 你和智能体在代码库里找到播放器组件，审查改动，运行测试，再点一下章节标题，确认播放位置正确。
- **个人创作 · 写文章｜把访谈整理成人物特写。** 编辑器一边显示带时间戳的访谈原文，一边显示稿件。智能体挑出引语，你对照上下文核实原意，调整段落和叙事节奏。
- **个人创作 · 做视频｜剪出一分钟预告。** 智能体从素材中标出精彩片段。你在时间线上调整剪辑点、对齐字幕和声音，播放预览，听听最后一句有没有被截断。

## 现在可以用 Buildr 做什么

目前，Buildr 以**软件开发**为主。Buildr Development 把项目、服务和代码库关联起来。你可以和智能体直接讨论实现、查看文件差异和验证结果，也可以通过 [Buildr Agent Bot](projects/product/knowledge/docs/flows/development-bot-handoff.md) 把工作交给助手，跟进多个任务。反复用到的检查步骤可以整理成[技能](projects/product/knowledge/docs/architecture/buildr-skill-system.md)，下次继续使用。

助手仍在改进。上面的写作和视频剪辑工作台是产品设想，尚未推出。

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
