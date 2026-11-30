# Change: 治理孤立工作树证据并封堵残留路径

## Why

1. 代码资源管理器在普通浏览（未传入 `taskId`）时会扫描 `.git/buildr/task-worktrees/*.json` 中的全部记录，并为早已清理的工作树生成不可用的幽灵选项与 `code_task_location_unavailable` 告警；而源代码管理（SCM）早已按当前真实 Git 工作树列表过滤无关已退役记录。两者行为不一致，导致用户在任何界面残留历史证据时看到长期消除不掉的告警。
2. `buildr-release` 收尾链路在清理发布临时工作树时直接执行了 `git worktree remove`（如 `release-git-convergence.ts`），未同步核验并清理关联的 `.git/buildr/task-worktrees/*.json` 提供者证据文件，造成孤立证据在发布收尾后持续泄漏。
3. 当外部手工命令、失败回退或早期发布留下孤立/悬空工作树证据时，工作空间缺少统一的只读诊断入口和严格保护数据安全的清理命令，问题被迫转移为资源管理器常驻噪音。

## What Changes

1. **资源管理器工作树扫描对齐源代码管理**：`readCodeWorktreeCatalog` 在未显式传入 `taskId` 时，仅利用提供者证据丰富当前 Git 工作树列表中实际存在的目录，忽略无关已退役或孤立证据（不启动额外 Git 来源探测，不生成不可用幽灵项或 `code_task_location_unavailable`）；当显式传入 `taskId` 时保持原有缺失目录诊断，不静默回退主目录。
2. **封堵发布 Git 收尾工作树证据泄漏**：在 `skills/buildr-release/scripts/release-git-convergence.ts` 移除 release-owned worktree 与本地分支之后，对当前公共 Git 目录下确认不再持有目录、Git 登记与对应本地分支的匹配工作树证据执行安全清理并写入审计 effects。
3. **`buildr doctor` 只读诊断 + `buildr worktree prune` 安全清理**：
   - `task-worktree-provider` 暴露只读诊断贡献 `task-worktree.diagnostics`，由 `system-doctor` 报告已确认孤立（`worktree.orphan_evidence`，建议运行 `buildr worktree prune`）、仍保留分支/登记/其余成员的悬空证据（`worktree.dangling_evidence`，引导先用 `buildr worktree inspect` 核对）以及损坏或冲突证据（保留现场）；健康工作空间下零多余 Git 子进程。
   - 新增 `buildr worktree prune [--task <task-id>] [--dry-run] [--target <canonical-workspace>] [--json]`（归入 `agent-machine` 产品表面），在任务锁内二次实时复核工作树目录不存在、Git worktree 未登记、本地任务分支不存在三项条件后，仅删除 `.git/buildr/task-worktrees/<task-id>.json` 提供者证据文件，绝不删除活跃工作树或本地分支。

## Non-Goals

- 不让 `worktree prune` 或 `doctor` 删除任何真实存在的工作树目录、已登记工作树或任何 Git 分支。
- 不让 `system-doctor` 持有任务工作树写入权限，始终遵循只读诊断贡献边界。
- 不静默清理损坏、符号链接或存在多份重复冲突的工作树证据文件。
