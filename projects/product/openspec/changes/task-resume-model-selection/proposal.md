# 变更提案：历史任务续办按最后一次选模

## 背景
当前历史助手任务接续新指令时，会话面板固定沿用原执行轮次模型，主聊续办固定沿用原任务 `selection` / `binding`。当用户在助手设置中更新「讨论与任务模型」后，打开历史任务发送新指令仍会使用旧模型；如果又在任务内手动选择其他模型，也缺少与配置变更之间的时间顺序记录。

## 目标
- 历史助手任务接续新指令时，比较「助手任务模型配置变更」与「用户在该任务内的手动选模」，使用更晚的一次选择，不固定优先其中一方。
- 示例路径：原先用 `a` → 配置改为 `b` 后续办用 `b` → 任务内手选 `c` 后续办用 `c` → 配置再次设为 `b` → 任务内手选 `d` 后续办用 `d`。
- 只影响下一次接续执行的选模，不切换正在运行的执行轮次。

## 影响范围
- `openspec/specs/agent-bot/spec.md`、`openspec/specs/agent-bot-v2/spec.md`
- `services/buildr`：助手 SQLite 增加单调选模时钟、执行模型配置偏好表与按任务手动选模表；新增 `executor-model`、`task-model` 接口；在 `assistant/state` 输出偏好；`assistant-planner.ts` 与 `assistant-execution.ts` 接入并避免旧 `binding` 误拦截新轮次。
- `services/buildr-harness-web`：`ConversationHost` 增加可选 `workSurface.taskModelPreference` 与 `workSurface.selectTaskModel` 钩子；`ConversationPanel` 仅对 `assistantManaged` 且非运行锁定轮次应用托管选模。
- `services/buildr-web`：`AssistantSurface` 序列化持久化配置变更与任务内手选，维护乐观状态并在设置文案中说明新规则。

## 非目标
- 不改变普通非助手托管对话的「已有会话不变」规则。
- 不改变深度讨论的独立推理强度或讨论会话选模逻辑。
- 不为升级前已存在的历史配置/任务补造变更时间。
