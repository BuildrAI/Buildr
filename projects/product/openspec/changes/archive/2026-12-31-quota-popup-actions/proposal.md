## Why

上轮将取消设置跳转理解成禁止所有点击，导致用户无法点击查看额度，也无法从 ChatGPT API 打开账单。按[任务说明](@task/quota-popup-actions)恢复这两个不同用途的入口，不改变数据契约，无破坏性迁移。

## What Changes

- **BREAKING**：「额度」按钮仅点击打开浮窗，取消悬停预览，不导航至设置、不改变分屏。
- 仅在 ChatGPT API 右侧恢复原 OpenAI 账单按钮，其他来源保持现有信息和外观。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `model-usage-controls`：区分查看额度和显式打开账单。
- `harness-web-composition`：侧栏与导轨仅点击打开浮窗，设置独立。

## Impact

共享 Harness 网页组件、组合版入口样式、对应测试与接入说明；不改设置行为、额度读取、讨论菜单或后端接口。
