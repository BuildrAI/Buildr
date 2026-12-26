## Why

对话能跨模型延续，但目标、执行和反馈还需要用户手动串联。现在的工作台已有跨空间资料，Harness 已可按准确执行回查，应让一个助手负责这段衔接。见[任务说明](@task/buildr-agent-bot)。

## What Changes

- 在直接对话上方提供助手，合并开发工作台入口，复用其任务作为目标。增加受限答复、结构决策、执行和跟进。
- 新助手执行任务与 Buildr 对话一一绑定，跨空间用准确身份。改善长历史交接与原生恢复失败后的背景重建。
- 导航改变，无破坏性数据迁移，旧协议、旧链接和普通对话关联保留。

## Capabilities

### New Capabilities
- `agent-bot`：助手、目标、执行任务及其持续协作。

### Modified Capabilities
- `harness-web-composition`：调整组合入口与布局。
- `agent-conversations`：补足容量不足与原生上下文失效时的交接。

## Impact

产品工作台、Agent 服务桥、两个网页、Harness 交接、相关测试和知识说明。无需 Cindy 账号或新增常驻服务。
