# workbench-session-continuity Specification

## Purpose
TBD - created by archiving change workbench-session-continuity. Update Purpose after archive.

## Requirements

### Requirement: 执行会话关联可纠正

工作台 MUST 允许按观测版本更正标签及摘除单个关联。相同会话身份保持唯一；摘除立即释放一个名额，Cindy 保留原会话及历史。

#### Scenario: 更正唯一关联
- **WHEN** 任务仅绑定一个会话，用户更正其显示名
- **THEN** 用户可从任务界面完成操作，再次添加相同身份和标签仍只有一项

#### Scenario: 移除后接续
- **WHEN** 用户从已有十二条关联的记录中移除一条，并用新版本绑定正确会话
- **THEN** 新绑定可用，原会话可单独访问；旧版本更新不会覆盖这次更正

### Requirement: 改名后更新未发送的任务引用

同一任务再次加到对话时，Cindy MUST 在目标伙伴草稿中原位更新可点击任务标题与目标链接，保留周围内容、其他引用、附件及用户正在编辑的内容。成功回执 MUST 对应实际写入。

#### Scenario: 更新已有引用
- **WHEN** 用户给任务改名，再向原伙伴添加一次，输入框已挂载或暂未挂载
- **THEN** 同一稳定任务只保留一条可点击的最新引用，用户仍可决定何时发送并通过链接返回对应实例中的任务

### Requirement: 伙伴主对话打开独立开发工作台

宿主已确认的本机伙伴主对话显式打开 Buildr 时，插件 MUST 默认进入已有独立工作台，并保留嵌入参数与权限检查。

#### Scenario: 区分本机对话类型
- **WHEN** 用户在普通项目会话打开 Buildr
- **THEN** 插件按现有工作目录解析对应工作空间；全局、禁用、远程和未知上下文继续遵守各自入口限制
