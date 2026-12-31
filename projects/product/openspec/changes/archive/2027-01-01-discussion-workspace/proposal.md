## Why

[新建讨论](@task/discussion-workspace)每次都要重选常用空间，列表缺少空间时还得退出另找入口。

## What Changes

- 空白新稿沿用该助手上次手选的可用空间，支持清空。恢复草稿与从消息发起的归属规则不变。
- 讨论下拉首行「＋ 新增」直达现有添加工作空间页，普通对话与筛选不变。无破坏性变更。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `agent-bot`：修改新建深度讨论草稿的默认值和添加入口。

## Impact

仅涉及 Buildr Web 的讨论草稿、管理页入口与 Harness Web 共用选择器的可选操作；不变更服务接口或依赖。
