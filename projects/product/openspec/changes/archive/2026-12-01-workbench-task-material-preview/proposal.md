## Why

工作台任务的资料入口目前藏在详情底部，任务接手人需要离开详情或向原执行者索取本地清单。把当前工作依据和成果放在进展旁，方便直接阅读和交接。

## What Changes

- 将「任务资料」放在「下一步」之后、执行会话之前，保留已有外部链接。
- 支持关联并在详情中预览同一工作空间中的 Markdown、SQL 和文本资料，资料可配一行用途。
- 为人和智能体提供维护资料关联的入口，保留原文件及已有任务流程。现有链接无需迁移。

## Capabilities

### Modified Capabilities

- `daily-workbench`：任务资料关联、上下文预览、维护和隔离边界。

## Impact

影响 Buildr Development 的工作台任务详情、任务接口与 CLI。Cindy 继续承载 Buildr 页面，伙伴对话中的文件预览沿用 Cindy 原生入口。
