## MODIFIED Requirements

### Requirement: 模型行独立展开 Harness
共用选择器 SHALL 先按目标模型确定可用连接再选默认值，不依赖上一模型连接，不在底部常驻连接列表。

#### Scenario: 点击模型行右侧图标
- **WHEN** 用户展开或收起模型行右侧 Harness 图标
- **THEN** 不改变当前选择，仅展开该行实际可用项；点击具体连接才应用对应组合

#### Scenario: 跨来源选择模型
- **WHEN** 点击目标模型名称
- **THEN** Gemini 仅用 Antigravity，DeepSeek 优先 DSH，Qwen 优先对应区域 Qoder；GPT、Claude API 和其他情况默认 Codex。除独占限制外，首选不可用时优先兼容的 Codex，仍不可用时保留兼容项原顺序，不得补造连接。
