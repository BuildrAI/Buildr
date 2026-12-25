# buildr-desktop-standalone Specification

## Purpose
在没有开发检出、全局 Node 和 Buildr CLI 的 Mac 上独立运行 Buildr，并保护已有安装和用户数据。

## Requirements

### Requirement: 独立应用
Buildr.app MUST 使用包内 Node、正式页面与 Harness，不依赖检出或全局 CLI，使用独立数据和会话。

#### Scenario: 双击与恢复
- **WHEN** 用户双击应用并保存本地记录后重开
- **THEN** 在同一应用中读回记录，重复启动恢复窗口，不访问 Dev 或 npm 后台

#### Scenario: 来源异常
- **WHEN** 载荷、运行身份不符或连接失败
- **THEN** 拒绝导航，提供重试和日志，不重发指令或停止其他实例

#### Scenario: 退出
- **WHEN** 用户关闭窗口或请求退出
- **THEN** 关窗隐藏，退出前允许取消，保留归属不确定或忙碌的后台

### Requirement: 桌面智能体准备
独立应用 MUST 能在没有全局 Node、npm 或智能体时使用包内安装工具按需准备智能体，运行时与其他安装隔离。

#### Scenario: 首次接入
- **WHEN** 用户在精简 PATH 下选择独立安装 Codex
- **THEN** 使用内置 npm 下载并核实官方兼容版本，在独立数据域保存程序，不将程序就绪当成已登录

#### Scenario: 本机 CLI
- **WHEN** 检测到允许复用的本机 CLI
- **THEN** 不自动执行或接管，明确选择后核对来源和版本，不导入用户认证或改变既有绑定

#### Scenario: 慢速安装
- **WHEN** 下载持续写入超过十分钟
- **THEN** 展示下载进展并继续，十分钟没有下载进展或累计三十分钟后停止，保留用户取消操作

#### Scenario: 已知和未知包大小
- **WHEN** 独立版下载官方 npm 压缩包
- **THEN** 能核实总量时显示当前包名、已下载量、总大小和百分比，未知时不虚构比例；程序校验成功之前不宣称就绪

### Requirement: 桌面版受管 npm 下载
独立版 MUST 提供自动、官方、国内镜像优先三种策略，固定官方版本和依赖信息，只使用经官方完整性摘要核对的镜像内容，不写系统配置。

#### Scenario: 下载来源选择
- **WHEN** 用户在自动模式准备 npm 智能体
- **THEN** 比较官方与镜像响应并优先较快来源，允许用户为后续安装指定偏好

#### Scenario: 镜像不可用
- **WHEN** 镜像未同步、跳转越界、下载停滞或摘要不符
- **THEN** 不激活未验证文件，提示回到官方源，取消后不另启安装

#### Scenario: 进度反馈
- **WHEN** 下载正在进行
- **THEN** 显示实际来源、包名、已下载量和可用的速度、总量、百分比、预计剩余时间；未知总量时不伪造比例，下载完成后单独验证程序

### Requirement: 桌面本地页面
桌面 MUST 直接加载包内页面，仅向核验的动态后台发送 API 请求。

#### Scenario: 页面来源
- **WHEN** 打开独立桌面
- **THEN** 不启动额外的页面托管服务，浏览器托管按需启用

### Requirement: 独立安装与发布
桌面发行 MUST 默认只面向 GitHub Releases，保留已有独立数据，不隐式发布 npm。

#### Scenario: 准备试用
- **WHEN** 构建 Apple Silicon 发行包
- **THEN** 生成带 Applications 链接、临时签名 Buildr.app 的 DMG 及 SHA-256，不上传

#### Scenario: 手动升级
- **WHEN** 用户准备替换应用
- **THEN** 仅对已核验且空闲的后台请求退出，未知或忙碌时不得确认可以替换

#### Scenario: 发布
- **WHEN** 已授权公开指定桌面版本
- **THEN** 上传已验收的原包为预发布，回读核对摘要，不改变 npm 渠道
