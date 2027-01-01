## Context

自动核对循环（`projects/product/services/buildr/src/modules/workbench/application/assistant-goal-loop.ts`）在执行回报完成且判定无法交付时，会调用 `finish(false, ...)` 将任务标记为 `phase: 'blocked'` 并写入 `checkedRun` 与 `reviewBlockedRun`。此前存在四处缺口：

1. `Job` 上未持久化结构化阻塞结论（类型、待补充验证项、恢复条件及观察基线），模型返回 `wait` 后无从区分待补充验证、待外部条件与待决定。
2. `bot-v2.ts` 仅唤醒 `queued`、`checking` 及 `delivered && ready` 任务，受阻任务在新证据出现后不会自动重新评估。
3. `finish()` 在未交付分支下仅当 `roster.length === 1 && !goal.attention && peers.some(j => j.goalRevision === goal.revision) && (!goal.progress || peers.some(j => j.progressRevision === goal.revision))` 时才同步 `goal.progress`，导致多任务、版本推进或 `needsUser` 场景下进度停留在上一轮结果。
4. `GoalPanel.tsx`、`TaskSessions.tsx` 和 `api.ts` 的 `phase()` 把已核对受阻任务统一显示为「需核对 / 后续需核对」。

## Goals / Non-Goals

**Goals:**
- 结构化表达核对受阻的结论、待补充项和恢复条件（仅由模型结构化字段与宿主确定性基线构成，不使用关键词/正则推断）。
- 仅在已登记的观察基线出现真实新证据时自动转入 `checking` 重新评估，并保持原执行回执与防重边界。
- 同步最新整体核对受阻结论到目标进度，同时保护用户手工进度和已有正常进展（核对中断不覆盖）。
- 前后端一致区分等待核对、核对中断和已核对受阻（含待补充验证、待外部条件、待决定），并兼容历史记录。

**Non-Goals:**
- 不为所有阻塞任务增加定时轮询重审。
- 不恢复、重跑或改写历史调查目标及其引用任务和工作台记录。
- 不改变用户验收、授权和手动「重新复核」的安全边界。

## Decisions

### 1. 结构化阻塞结论与恢复条件（`Job.reviewBlocked`）

在 `services/buildr/src/modules/workbench/domain/assistant.ts` 新增可选类型：
- `ReviewResumeWatch`:
  - `goal-revision`（目标修订号基线）
  - `progression-revision`（工作空间推进补充要求修订号基线）
  - `peer-receipt`（同目标兄弟任务当前完成轮次基线）
  - `formal-task-verification`（关联正式任务验证报告摘要基线）
- `ReviewResumeCondition`: `{ kind: 'new-evidence' | 'goal-change' | 'progression-change' | 'external-condition', summary: string, watches?: ReviewResumeWatch[] }`
- `ReviewBlockedOutcome`: `{ kind: 'verification' | 'decision' | 'external' | 'blocked', run: string, at: number, summary: string, missingRequired?: string[], resumeCondition?: ReviewResumeCondition }`

在 `finish(false, ...)` 中，仅当 `!interrupted && !conflict && !partial`（即本轮整体核对已完成并作出受阻结论）时写入 `reviewBlocked`；`reviewInterrupted`、`reviewIssue`、新派发、手动重审及交付时均清空 `reviewBlocked`。

提示词 `receiptRules` / `reviewRules` 明确：
- 授权内可安全补做的缺口优先 `follow` / `review` / `add`（`safe: true`）。
- 必须由用户作决定/授权/提供的事项，返回 `verdict: "wait"`, `needsUser: true`，并在答复中直接提出明确问题。
- 暂不可自动补做且不需用户拍板、等待新证据或外部条件的，返回 `verdict: "wait"`, `needsUser: false`，附带可选 `blockedKind`（`"verification" | "external" | "blocked"`）及 `resumeCondition`（`{ kind, summary }`）。

### 2. 新证据驱动的自动重评（无盲目定时重审）

新增 `services/buildr/src/modules/workbench/application/assistant-blocked-review.ts`，提供：
- `buildBlockedOutcome(...)`：规范化模型返回的 `blockedKind`、`missingRequired`、`resumeCondition`，并生成当前确定性 `watches` 基线。
- `detectResumeEvidence(job, context)`：逐项比对 `watches` 与当前目标修订、推进要求修订、兄弟任务最新完成回执轮次、关联正式任务验证报告摘要；命中真实变化时返回简明证据说明，否则返回 `undefined`。
- **防自触发机制**：当 `finish()` 自身调用 `goals.update()` 同步目标进度或待决定事项导致 `goal.revision` 递增时，同步将 `goal-revision` 的 `baselineRevision` 回填为 `saved.revision`；若本轮未触发新的证据变化，`detectResumeEvidence` 不会命中。
- **事件触发入口**：
  - `development-workbench.ts` 的 `update` / `changeStatus` / `restoreGoal` / `workspaceProgression` 成功后通过轻量回调通知 `bot-v2` 核对相关受阻任务。
  - `bot-v2.ts` 在同目标兄弟任务推进或完成新回执时（`syncJobs(latest.goal)`）核对相关受阻任务。
  - `task-verification-application.ts` 在写入验证报告后发出进程内通知，由 `workbench/module.ts` 转交 `bots` 核对引用了该正式任务的受阻任务。
  - 启动或外部触发 `syncJobs()` 时做一次一次性检查，不对未变化的受阻任务挂载定时器。
- **历史记录安全**：没有 `reviewBlocked.resumeCondition.watches` 的历史阻塞任务绝不会自动重审。

### 3. 目标进度同步

在 `assistant-goal-loop.ts` 的 `finish()` 中：
- 仅在 `!deliver && !partial && !interrupted && !conflict && goal.status === 'active' && goal.delivery !== 'keep' && reviewable` 时尝试同步 `goal.progress`。
- 允许同步的条件与 `reviewedDelivery` 对齐：`!goal.progress || !!goal.progressMessage || peers.some(j => j.progressRevision === goal.revision)`（不覆盖用户手工编辑的进度正文）。
- `needsUser` 分支同步 `attention` 时，若符合上述进度同步条件，在同一次原子 `goals.update()` 中一并更新 `progress`。
- 多任务整体核对受阻（`roster.length > 1 && !partial`）同样同步 `goal.progress`。
- `progress` 正文使用最新的用户可读核对说明（存在 `resumeCondition.summary` 且未包含时追加「恢复条件：……」），并同步 `progressRevision = saved.revision`、`goalRevision = saved.revision`。

### 4. 前后端统一状态语义

在 `services/buildr-web/src/features/workbench/assistant/assistant-view-state.ts` 新增 `reviewState(job)` 与 `goalReviewStatus(jobs)`（被 `api.ts`、`GoalPanel.tsx`、`TaskSessions.tsx` 复用）：
- `phase === 'checking'` → `核对中`
- `phase === 'blocked' && reviewInterrupted` → `核对中断`
- `phase === 'blocked' && reviewIssue` → `等待核对`
- `phase === 'blocked' && (reviewBlocked || (executionCompleted && run && reviewBlockedRun === run))`：
  - `kind === 'decision'` → `已核对 · 待决定`
  - `kind === 'verification'` → `已核对 · 待补充验证`
  - `kind === 'external'` → `已核对 · 待外部条件`
  - 默认（含只有 `reviewBlockedRun` 的旧记录）→ `已核对受阻`
- 其他 `blocked` → `等待核对`（任务级 `phase()` 保持 `需核对` 以区分尚未核对的普通阻塞）

`GoalPanel.tsx` 在「当前进展」区块额外呈现结构化 `missingRequired`（待补充验证）与 `resumeCondition.summary`（恢复条件），并在核对中断时给出清晰说明。

## Risks / Trade-offs

- **风险**：新证据触发重评可能与人工「重新复核」并发竞争。
  - **缓解**：复用 `store.settle(inbox.stamp, peers, updates, ...)` 乐观版本校验，并在重评前校验 `reviewableGoal`、`!inbox.events.length`、`!inbox.awaitingRelay` 及无 `requirementConflict`。
- **风险**：目标自身进度更新误触发 `goal-revision` 观察基线。
  - **缓解**：`finish()` 在 `goals.update()` 返回 `saved.revision` 后立即回填 `goal-revision` 基线为 `saved.revision`。
- **风险**：旧测试可能依赖原 `goalNeedsCheck` 或 `phase()` 文案。
  - **缓解**：保留 `goalNeedsCheck` 导出与语义兼容性，先运行现有前后端测试确认影响，仅更新确实反映新契约的断言。
