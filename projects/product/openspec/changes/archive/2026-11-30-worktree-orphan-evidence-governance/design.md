# Design: 工作树孤立证据全链路治理

## Context

- `readSourceControlTaskAssociations` 与 `readCodeWorktreeCatalog` 同位于 `src/modules/code/infrastructure/code-worktree-catalog.ts`，前者仅丰富当前可读 Linked Git worktree，后者则在未指定 `taskId` 时把缺失检出路径构造为 `available: false` 的幽灵成员并触发 `code_task_location_unavailable`。
- 发布收尾 `closeoutPublishedReleaseBranches`（`skills/buildr-release/scripts/release-git-convergence.ts`）通过 `git worktree remove` 清理了 release worktree，并在随后删除对应本地分支，但未清除对应的 `.git/buildr/task-worktrees/*.json`。
- `runtime-host-doctor-module-architecture` 约束 `system-doctor` 不得直接消费业务 writer 或引入对业务模块写接口的 `requires` 依赖。

## Decisions

### 1. Explorer 目录发现边界（`readCodeWorktreeCatalog`）
- 在遍历 `taskIds` 得到的每个 `evidence.evidence.repositories` 条目时计算 `isRequestedTask = id === taskId`。
- 若 `!isRequestedTask`，且当前已观察的真实 `worktrees` 中不存在与 `recorded.checkoutPath` 等价（`sameFilesystemPath`）的成员，则直接跳过，不触发 `readCommon(recorded.sourceRepository)`，也不注入不可用成员或 `code_task_location_unavailable`。
- 对应内层未命中真实 `member` 的分支也改为仅当 `isRequestedTask` 为真时才记录不可用成员和 `code_task_location_unavailable`。
- 若显式传入 `taskId`，保留原有全部错误/缺失诊断与 `selectedWorktreeGroupIds: ['task:' + taskId]` 契约，避免静默回退主目录。

### 2. 发布清理链路（`release-git-convergence.ts`）
- 在移除 release-owned worktree 与本地分支之后，新增 `cleanupRemovedReleaseWorktreeEvidence` 检查当前公共 Git 目录下的 `buildr/task-worktrees/*.json`（跳过符号链接与非正规 JSON）：
  1. 解析后需匹配 `buildr.git-worktree-evidence/v1`、存在有效 `taskId` 与非空 `repositories`；
  2. 至少一个成员的 `(checkoutPath, branch)` 与本次已移除的 release worktree 精确匹配，且 `sourceRepository` 指向同一公共 Git 目录；
  3. 对该证据的全部成员再次核对：磁盘路径不存在、未出现在 `git worktree list --porcelain`、且本地 `refs/heads/<branch>` 不存在。
- 全部满足才删除该 `.json` 证据文件并记录 `release-worktree-evidence-removed` effect；不改变既有 `identity(...)` 哈希字段，确保幂等与 `already-cleaned` 行为一致。

### 3. 只读 Doctor 诊断与安全 `worktree prune`
- **只读诊断（`git-worktree-provider.ts` -> `task-worktree.diagnostics` -> `doctor-application.ts`）**：
  - `task-worktree-provider` 实现 `inspectOrphanGitWorktreeEvidence(workspaceRoot)`：使用现有证据目录发现收集 `task-worktrees/*.json`；若记录中全部 `checkoutPath` 在磁盘上都存在，直接跳过而不启动任何 Git 进程（保持健康工作空间零多余 Git 子进程、不查 `status`/ahead/behind）。
  - 仅当至少有一个成员目录不存在时，才针对该 `sourceRepository` 核对 `git worktree list --porcelain` 与 `show-ref refs/heads/<branch>`，区分两类结果：
    - `disposition: 'cleanable'`：全部成员均满足目录不存在、未在 Git worktree 登记且本地分支不存在 -> Doctor 发出 `worktree.orphan_evidence`（建议运行 `buildr worktree prune --target <root>`）。
    - `disposition: 'retained'`：仍存在剩余成员目录、Git 登记、本地分支或来源不可确认 -> Doctor 发出 `worktree.dangling_evidence`（建议先运行 `buildr worktree inspect <taskId>` 核对，绝不建议自动清理）。
  - 损坏 JSON、符号链接或重复冲突进入 `diagnostics`（`worktree.evidence_invalid` / `worktree.evidence_conflict`），提示人工核对且不阻断其他诊断。
  - 模块边界通过 `TASK_MODULE` 的只读 `diagnostics: [{ id: 'task-worktree.diagnostics', readModel: { inspectOrphanGitWorktreeEvidence } }]` 注入 `createSystemDoctorModule`，`system-doctor` 不新增对 `TASK_WORKTREE_PROVIDER` 的依赖。
- **安全清理（`pruneOrphanGitWorktreeEvidence` & `buildr worktree prune`）**：
  - 支持 `--task <task-id>`、`--dry-run`、`--target <canonical-workspace>`、`--json`，注册在 `agent-machine` 表面，复用 `PUBLIC_JSON_SCHEMAS.gitWorktreeResult`。
  - 非 `dryRun` 时对每个 `cleanable` 项在 `withTaskWorktreeLock` 锁内重新复核文件未变非符号链接、目录不存在、Git worktree 未登记且本地分支不存在，然后仅调用 `runtime.removePath(file)`。
  - 若显式指定 `--task` 但状态为活跃、保留、冲突或损坏，返回 `status: 'blocked'` 与非零退出码；若证据原本不存在则返回幂等已清理。

## Verification Plan

- 静态与单元测试：`contracts:prepare && contracts:check && contracts:check:workspace`、`test:static`（全量架构、CLI 表面、OpenSpec 严格校验、文档与测试归属）、`test`（全量单元测试）。
- 集成与端到端测试：`code-explorer-application`、`source-control-application`、`git-worktree-evidence-reader`、`release-git-convergence-closeout`、`core-diagnostics-and-package`、`public-json-contracts` 及 `e2e-worktree`（`worktree-create.test.ts`）。
