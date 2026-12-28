## MODIFIED Requirements
### Requirement: 全局入口名称反映页面职责
独立 Buildr MUST 用「智能体」、「工作台」与「工作空间」分别表示对话模式、任务总览和工程资源。Cindy 嵌入 MUST 只提供「工作台」入口和工作空间导航。任务总览的用户可见入口与标题 MUST 使用「工作台」，并继续支持 `/development-workbench`、稳定任务链接及既有插件深链接。智能体模式刷新 MUST 恢复对话列表的展开或隐藏状态，「对话」标题 MUST 比「隐藏与归档」操作更醒目。

#### Scenario: 在独立与嵌入入口导航
- **WHEN** 用户打开独立 Buildr 或 Cindy 中的 Buildr 插件
- **THEN** 独立页面 MUST 以清晰可访问的名称提供三个入口；嵌入页面 MUST 以「工作台」标识任务总览，并提供工作空间导航

#### Scenario: 刷新智能体页面
- **WHEN** 用户展开或隐藏对话列表后刷新同一页面
- **THEN** 展开的列表仍展开，隐藏的列表仍隐藏，窄屏沿用单栏显示
