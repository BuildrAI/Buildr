## Context

背景与动机见 [proposal.md](proposal.md)。当前助手的收尾入口、复核分支、提示词和归档逻辑分布在 `assistant-planner.ts`、`assistant-goal-loop.ts`、`assistant-dispatch-prompt.ts` 和 `assistant-archive.ts` 中，且宿主通过 `resolveProductResource` 统一解析开发源码、冻结载荷与已安装载荷中的 `resources/runtime/` 文件（已在 `resources/manifest.yml` 与 `package.json` 打包清单中覆盖）。

## Goals / Non-Goals

**Goals:**
- 将“何时停在待验收、何时推进目标级收尾/归档、哪些任务需要收尾核对轮次”的策略决策交回规则与模型。
- 复用同一套宿主生命周期启动与归档安全校验，避免 `planBatch` 与 `goal_review` 出现两套不一致的守卫。
- 将内置收尾规则独立为随包 Markdown 资源，便于后续单独维护与纠偏。

**Non-Goals:**
- 不改变既有数据库表结构、前端界面或助手本机运行中的既有目标状态。
- 不放松任何宿主安全不变量（作用域、版本、并发变化、正式任务状态、会话占用、只读限制、失败补偿、重试预算）。

## Decisions

### 1. 抽取统一的目标生命周期启动能力
在 `assistant-lifecycle.ts` 中封装共享能力 `startGoalLifecycle` 与任务选择辅助逻辑，`assistant-planner.ts`（用户直接发起 `lifecycles`）和 `assistant-goal-loop.ts`（`goal_review` 整体复核返回 `finish`/`archive`）共用同一实现：
- **输入**：目标记录、当前有效任务集合、模式（`finish` / `archive`）、可选的 `finishTasks` 任务 ID 列表、来源消息批次及生命周期批次标识。
- **任务选择策略**：模型显式传入 `finishTasks` 时，宿主仅校验每个 ID 唯一且属于当前目标活跃任务集合（`mode === 'archive'` 时禁止非空 `finishTasks`）；未传入时沿用既有默认选择（未交付、存在变更且非当前只读轮、或关联任务/正式任务）。未发送新轮次的任务仍进入 `checking` 态绑定 `lifecycle.run`，必须在随后的归档复核中核验通过。
- **安全边界**：保持既有目标状态为 `active`、无 `decision` 待决事项、目标版本匹配、全量任务非暂停/非停止/无待答请求/无未投递补充、无并发新输入，以及 `archiveGoal` 中的全套会话版本与正式任务终态校验。
- **备选方案**：在 `goal_review` 内单独复制一套收尾逻辑会造成校验漂移；直接跳过 `goal_review` 归档核对会绕过安全复核。因此采用共享能力 + 统一复核。

### 2. 在 `goal_review` 中开放 `finish` 与 `archive` 出口，并保留混合指令意图
- 仅在整体复核（`!partial && !lifecycle`）时接受 `verdict: 'finish' | 'archive'`；分项复核（`partial`）或已在收尾批次（`lifecycle`）中一律拒绝，避免并发未完任务或无限重入。
- `verdict === 'finish'`：校验全部任务已确认完成且现场未变，重用 `startGoalLifecycle` 派发选定任务的收尾核对轮次（或将全员置入 `checking` 复核）并写入受理提示；收尾批次内重置单次收尾轮次的 `attempts` 计数以隔离普通补办消耗，且批次内不允许再次嵌套开启新生命周期。
- `verdict === 'archive'`：
  - 若 `decision.archiveReady === true` 且全部任务回执已完成非空并现场未变，直接调用现有 `archiveGoal`（仍受全量宿主安全不变量保护）；
  - 否则置入 `lifecycle: { mode: 'archive' }` 的 `checking` 态走一次独立归档复核。
- `planBatch` 移除对“新工作完成后再收尾”混合指令的禁止文案，改为指引模型先派发新工作并把相关消息纳入 `instructionIds`，确保完整原话与目标指令流入后续 `goal_review`；若本轮仅需收尾/归档且无新工作，则直接走 `lifecycles`。
- 若 `goal_review` 在启动 `finish`/`archive` 时因安全校验未通过，不写入半状态，通过既有 `rejected` 分支反馈具体原因。

### 3. 将内置收尾规则拆为独立随包资源
在 `projects/product/services/buildr/resources/runtime/assistant/` 下新增：
- `goal-closeout.md`：供 `planBatch` 与 `goal_review` 注入的目标级收尾决策规则（明确何时停在待验收、何时继续推进收尾/归档、如何处理混合指令与 `finishTasks` 选择、归档复核要求）。
- `task-closeout.md`：供任务收尾核对派发使用的默认规则与边界（明确优先遵循起始工作空间/项目自身收尾规则和技能，无规则时执行内置步骤，且只反馈收尾回执、不碰目标状态或会话归档）。
新增极薄加载器 `assistant-rules.ts`，通过 `resolveProductResource('product/resources/runtime/assistant/...')` 按需读取并去除首尾空白；缺失或为空直接报错，不静默回退隐藏文案。

### 4. 知识与测试校准
- 更新 `projects/product/knowledge/docs/flows/development-bot-handoff.md` 与 `projects/product/knowledge/code-map/harness-products.md` 中对目标整体交付与收尾规则位置的描述（不重画未受影响图示，无长期术语新增）。
- 补齐规则资源加载与边界单元测试，以及在 `assistant.test.ts` 中新增集成用例覆盖：混合指令保留意图后由 `goal_review` 自主推进 `finish`/`archive`、模型认为需验收时照常停在待验收、模型显式控制 `finishTasks`、分项或并发/脏状态拒绝越权收尾、`archive` 禁止工程派发、失败补偿回滚与既有 `lifecycles` 用例回归。

## Risks / Trade-offs

- **模型在未获充分收尾授权时误选 `finish`/`archive`** → 在 `goal-closeout.md` 明确“无用户收尾意图或仍有需人确认的风险时必须停在待验收”，且宿主始终执行版本、占用、正式任务终态与 `archiveReady` 安全校验；后续用户可通过调整规则资源持续纠偏而无需改代码。
- **混合指令派发新工作后，`goal_review` 仍可能缺少足够判断依据** → 确保 `planBatch` 在混合指令下将原消息 ID 写入 `instructionIds`（同时已在 `sources` 中），使 `goal_review` 同时看到完整 `original` 与 `instructions`。
- **随包资源在打包/安装态漏文件或校验失败** → `resources/runtime/` 已在 `manifest.yml`、`package.json` 和 `application-payload` 规则覆盖范围内；通过静态检查与单测校验资源存在且非空，并经正式自举在保留运行时核验。
- **多任务收尾中模型漏选有变更任务** → 模型可按任务决定是否下发收尾轮次，但未下发任务仍会进入 `checking` 态接受归档复核，且 `archiveGoal` 会继续拦截活跃工具、未完成正式任务与并发改动。

## Migration Plan

无数据库或存储格式迁移。按常规开发流程合入推送 `dev`，经正式自举同步更新本机保留运行时并确认健康状态为 `ready`；既有目标与归档历史无需迁移。回滚时直接回退本次提交并重新自举即可。
