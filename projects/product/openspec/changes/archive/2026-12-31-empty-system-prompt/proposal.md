## Why

首次使用和恢复默认时，Harness 会替用户选择语言、篇幅和表达方式。表达偏好应由用户决定，基础工作要求应独立保留。

## What Changes

- 默认开关仍开启，正文与恢复默认内容改为空字符串。
- 不迁移已保存的配置，不内置建议文案，不改变其他指令。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `harness-system-prompt`：明确空默认、显式恢复和已有配置的保护行为。

## Impact

影响 Harness 默认配置、执行器和设置页的回归检查及对应说明。无接口或存储格式的破坏性变更。
