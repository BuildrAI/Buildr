## ADDED Requirements
### Requirement: 工作页先选模型再选 Harness
工作页 SHALL 允许选择目录内已启用且可用的模型，只列出该模型兼容的 Harness。

#### Scenario: 跨来源选模
- **WHEN** 从 Codex 切换到 Google AI 的 Gemini
- **THEN** 只使用可用的 Antigravity，没有可用连接时仍可选中模型并显示原因，不允许按旧连接发送
