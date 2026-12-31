# Design: 目标推进默认收尾、精简目标页签与修复引用绑定

## Context

- 宿主目标推进引擎（`assistant-goal-loop.ts`）已具备 `verdict: "finish"` / `"archive"` 能力，策略文本独立存放于随包资源 `resources/runtime/assistant/goal-closeout.md` 与 `task-closeout.md`。
- 本自举空间 `AGENTS.md` 与随包产品规则 `resources/workspace/AGENTS.md`、`task-finish/SKILL.md`、`git-operations/SKILL.md` 及对应契约共同定义了“开始改”与“收尾”及远端任务分支的边界，必须保持单一一致口径。
- 主聊「引用」在前端 `AssistantSurface.tsx`（第 834–844 行）和后端 `assistant-store.ts`（第 158–166 行）同时耦合了 `event.goal`：前端拉取并调用 `select(target)` 把已结束目标绑定到输入区，引发 `mode = goal && !canEdit(goal) ? 'chat' : ...` 静默降级为纯对话，后端跳过决策会话直接结束。
- 目标面板 `GoalPanel.tsx`（第 62、247–253 行）在「活跃（`open`）」之外又单列「进行中（`active`）」，用户希望去掉冗余页签、统一在「活跃」中查看。

## Goals / Non-Goals

- Goals:
  - 不改写宿主状态机，仅通过收尾规则、提示词与契约将默认终点反转至安全交付并收尾，并明确停止例外。
  - 临时任务分支默认不推远端，若已推送且安全条件全部证明，允许在收尾时条件删除并回读。
  - 去掉目标页「进行中」筛选页签，保留 API 兼容性。
  - 解耦消息「引用」与目标绑定，使引用消息仅作为背景输入进入决策会话。
- Non-Goals:
  - 不引入「已交付」目标主状态或“任务已归档、目标再挂 24 小时”机制。
  - 不改变只读/无变更目标的 24 小时静置复核机制。
  - 不放宽常驻分支、发布引用、强推、merge commit、部署与发布授权边界。

## Decisions

1. **规则与提示词同步**：
   - `goal-closeout.md` 将「整体复核」默认策略调整为：全部任务完成、验证覆盖目标、无须人确认事项且未命中停止例外时默认推进 `finish`（无需工程收尾且全员已核对无遗留时可 `archive`）；命中停止例外时返回 `deliver`（待验收）或 `wait`。
   - `assistant-goal-loop.ts` 的 `reviewRules` 同步指向内置规则，不再硬编码“须用户已有明确收尾要求”。
   - `resources/workspace/AGENTS.md`、自举空间根 `AGENTS.md`、`task-finish/SKILL.md`、`git-operations/SKILL.md` 及两份契约（`task-finish/v1.md`、`git-operations/v1.md`）统一明确：
     - 目标推进或明确实施要求在无例外时默认推进至安全交付并收尾（常规提交、按仓库约定安全集成与推送、清理工作树及本地任务分支；自举空间照常交 `buildr-self-bootstrap-sync`）；
     - 临时任务分支默认不推送远端；若任务分支已推送远端，收尾时核实任务归属、成果已保全、无开放 PR/活动运行、非保留/发布引用且实时提交一致后条件删除并回读；有风险则保留并逐项说明。
   - `task-closeout.md` 同步补充已推送临时任务分支的安全清理说明。
2. **精简目标页签**：
   - `GoalPanel.tsx` 将 `status` 类型收敛为 `'open' | 'review' | 'todo' | 'closed'`，移除 `['active', '进行中', totals?.active]` 选项；目标行本身的状态徽标与详情页状态逻辑保持不变，后端 `status=active` 查询继续保留。
3. **解耦主聊引用与目标绑定**：
   - `AssistantSurface.tsx` 的 `reply` 回调不再请求 `tasks/${event.goal}`，改为调用 `select(undefined)` 清空隐式目标绑定，再设置 `resume(undefined)`、`refer(undefined)`、`setReview(false)`、`setReply({ id: event.id, summary })` 并聚焦输入框。点击气泡上的目标标题徽标仍可查看原目标详情。
   - 取消引用按钮仍调用 `select()`，清理引用且不会残留隐式目标。
   - `assistant-store.ts` 保留 `row` 存在与 `original.role !== 'notice'` 校验，移除 `original.goal === input.goal` 限制，使引用已结束或不同目标的消息时可正常作为 `reference` 提交给主聊和决策会话。
   - `assistant-planner.ts` 在 `rules` 中补充说明：`reference` 仅提供背景信息、不自动绑定原目标（原目标可能已归档），后续归属由决策会话判断。

## Risks / Trade-offs

- 若用户原本先在目标列表点「补充」选定了某个活跃目标，再点「引用」某条消息，当前设计会遵循既有规范“输入区仅展示引用图标、单行消息摘要和取消按钮，不重复展示目标”，清空之前选中的目标，避免隐式目标隐藏在 `reply` 下造成误导。
- 临时分支远端条件删除仍严格依赖实时远端观察（`ls-remote` + PR/运行核对 + 精确提交条件删除 + 回读），不会扩大到常驻分支、发布引用或归属不明分支。
- 目标推进默认收尾后，依赖模型依据内置 `goal-closeout.md` 正确识别“纯只读/用户要求先预览/先保留/超范围改动/高风险操作”等停止例外；宿主仍保留全部版本、占用、正式任务终态与回执完整性硬校验。

## Migration / Verification

- 无需数据迁移。
- 通过 `node --test` 运行受影响的 `buildr` 单元/集成测试与 `buildr-web` 测试，执行 `buildr-web` 生产构建与类型检查，并执行 `openspec validate goal-loop-default-closeout --strict` 与 `buildr openspec convergence preflight`。
- 交付后因命中自举输入（规则、随包技能、运行时资源、`buildr`、`buildr-web`），按自举工作空间规则交由 `buildr-self-bootstrap-sync` 完成激活与验证。
