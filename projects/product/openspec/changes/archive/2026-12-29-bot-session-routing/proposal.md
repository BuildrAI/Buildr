## Why
自动模式简单问候也会占用决策轮。业务层重复推断厂商能力，缓存标识、线程身份和历史重放混在一起，排队和首个输出的成本又难区分。

## What Changes
答复同时生成公开气泡与内部转述判断。分离两条队列的消费者；将能力、受限线程和增量传递交给 Harness，补足诊断、恢复与调度。

## Capabilities
### New Capabilities
无新增产品入口。
### Modified Capabilities
- `agent-bot-v2`: 选择性转述和可观察的独立处理。
- `harness-product`: 统一受限会话能力与隔离。

## Impact
涉及 Buildr 主程序、Harness、助手选模界面与 V2 知识文档。不迁移 V1 的数据，不增加助手个性化配置。见[任务说明](@task/bot-session-routing)。
