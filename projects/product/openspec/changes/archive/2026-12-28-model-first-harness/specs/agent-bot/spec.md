## ADDED Requirements
### Requirement: 助手模型与 Harness 独立绑定
系统 SHALL 在主聊和任务各自的模型内选择兼容 Harness，按绑定无工具生成或创建任务，保留旧配置和已启动任务。
#### Scenario: 修改主聊
- **WHEN** 从设置或输入框更新主聊组合
- **THEN** 两处同步，新任务独立配置与在途快照不变
#### Scenario: 展开目标
- **WHEN** 点击名称为目标的图标
- **THEN** 面板标题仅含目标图标与助手名称
