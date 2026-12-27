## Why
助手主聊上翻需要手动翻页，滚动条占用阅读空间，刷新最近一页还可能丢失页间消息。

## What Changes
仅隐藏主聊滚动条，接近顶部时自动读取更早消息，保留阅读位置和失败重试。

## Capabilities
### New Capabilities

### Modified Capabilities
- `agent-bot`: 主聊连续上翻与跟随。

## Impact
只改助手主聊前端，复用原有分页接口。
