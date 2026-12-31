## ADDED Requirements

### Requirement: 原生主聊图片输入
助手 SHALL 按模型和对应可用连接共同声明的视觉能力显示看图支持，复用主聊附件读取规则。

#### Scenario: Antigravity 发送图片
- **WHEN** 用户选择支持图片的 Google AI 模型并上传可读图片
- **THEN** 在校验格式、大小及会话图片能力后把图片内容与文本发送到同一个指定模型，不仅传文件名；握手拒绝图片时不得改用其他模型
