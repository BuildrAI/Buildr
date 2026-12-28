## ADDED Requirements
### Requirement: 提交说明使用独立模型绑定
工作空间和目录提交说明 SHALL 在选定模型内提供兼容 Harness 绑定，保留直接生成与无工具限制。
#### Scenario: 指定生成身份
- **WHEN** 在模型内指定 Harness 后生成提交说明
- **THEN** 网关校验连接与模型组合且不修改对话、主聊或任务配置
