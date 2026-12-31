## ADDED Requirements
### Requirement: 模型优先选择执行连接
对话 SHALL 提供不受当前执行连接限制的模型目录，并在模型内选择兼容 Harness。
#### Scenario: 跨执行连接切换模型
- **WHEN** 所选模型不支持原连接
- **THEN** 仅提供支持的新连接，不沿用不支持的档位或推理强度
