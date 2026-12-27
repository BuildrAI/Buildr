## Why

Buildr 助手当前把收尾与归档的策略判断硬编码在宿主流程中：目标复核（`goal_review`）没有向模型开放发起目标级收尾或归档的能力出口，调度入口又直接禁止在“新工作完成后再收尾”的混合指令上推进收尾，同时内置收尾规则散落在服务端代码中，无法只靠规则或技能纠偏。这与“宿主只提供能力和硬边界、策略判断交给规则与模型”的产品边界不符，也导致用户说出“补齐并整体交付收尾”后目标仍被强制停在「待验收」。

## What Changes

- 在目标复核循环中为模型开放发起目标级收尾（`finish`）与归档（`archive`）的能力出口：当模型判断仍需用户验收或存在风险时继续登记「待验收」或等待用户决定；当模型判断用户已有收尾授权且证据齐备时，可继续沿目标循环发起收尾核对与最终归档。
- 取消调度入口对“新工作完成后再收尾”混合指令的硬编码拦截：派发新工作时保留用户完整要求作为目标指令进入后续复核，不再截断收尾意图。
- 支持模型在发起目标级收尾时按任务显式指定需要发送「收尾核对」指令的任务集合（未指定时沿用原有默认选择），宿主始终校验范围、身份、版本、占用与归档不变量。
- 将助手内置收尾规则与任务级默认收尾规范抽离为随包发布的独立规则资源文档，运行时统一从产品资源读取；保持“工作空间或项目自身规则/技能优先，缺失时回退助手内置规则”。
- 保留全部宿主硬边界：不伪造用户验收、不越权跨空间或跨目标操作、不在存在在途执行/工具/待答请求/正式任务未终态/未保全变更时强行封存，不丢弃工作、强推、发布或重放未知操作，保留预算限制与失败补偿回滚。
- **兼容性**：非破坏性变更。既有 `lifecycles` 输入、默认 `finishTasks` 选择与旧记录结构保持兼容，无需数据库迁移。

## Capabilities

### New Capabilities

### Modified Capabilities
- `agent-bot`: 调整目标复核、可追溯交付表述、目标级收尾与可逆归档及整体交付要求，明确“宿主提供收尾/归档能力与安全硬边界，由规则与模型决定停在待验收还是继续推进目标收尾归档，内置收尾规则通过独立随包资源维护”。

## Impact

- 规则资源：`projects/product/services/buildr/resources/runtime/assistant/goal-closeout.md`、`task-closeout.md`（已随 `resources/runtime/` 纳入 `manifest.yml` 与 `package.json` 打包边界）。
- 助手服务模块：`projects/product/services/buildr/src/modules/workbench/application/` 下的规则加载、目标生命周期启动、调度入口、目标复核循环与派发提示词组装。
- 测试与知识：`projects/product/services/buildr/test/integration/assistant.test.ts`、新增内置规则资源/边界单元测试、`projects/product/knowledge/docs/flows/development-bot-handoff.md`、`projects/product/knowledge/code-map/harness-products.md`。
- 不涉及数据库迁移、前端界面布局改动、普通对话功能或助手现有运行数据。
