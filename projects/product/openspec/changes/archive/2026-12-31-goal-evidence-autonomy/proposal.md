## Why
真实盘点把内部诊断记录升级成用户决定，证据不足的目标则因只汇报不复核而停滞。需要复用现有回收和复核能力。
## What Changes
- 默认普通验证成功消费后回收临时输出，调用方指定输出与失败诊断保留。默认成功临时路径不再持久，依赖后读的消费者须指定输出。
- 批量显式归档可建议原现场补证，不以助手自提条件阻塞；真实用户决定仍保护。
## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `agent-bot-v2`: 主动补证与历史内部待决纠偏。
- `product-verification-quality`: 临时证据消费后的回收。
## Impact
工作台管理、归档与普通验证 CLI。无业务数据迁移或分空间政策变更。
