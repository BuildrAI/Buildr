## ADDED Requirements

### Requirement: Harness 独立浮窗和模型族偏好
模型行图标 SHALL 打开独立浮窗，不改变列表排版或选中模型。

#### Scenario: 屏幕边缘
- **WHEN** 打开 Harness 选项
- **THEN** 优先显示在右侧，空间不足时换边或在可视区内避让，支持再次点击、外部点击与 Escape 关闭

#### Scenario: 聚合来源模型
- **WHEN** 目录标识或型号表明目标为 GPT、DeepSeek、Qwen 或 Gemini
- **THEN** 在可用项内分别优先 Codex、DSH、对应 Qoder，Gemini 仅允许 Antigravity，不突破独占限制
