## ADDED Requirements

### Requirement: worktree prune 必须仅清理已确认孤立的提供者证据
Buildr CLI MUST 在 `agent-machine` 产品表面登记 `buildr worktree prune [--task <task-id>] [--dry-run] [--target <canonical-workspace>] [--json]`，并复用 `buildr.git-worktree-result/v1` 契约。命令 MUST 仅删除已在工作树锁内实时复核满足全部成员「目录不存在、Git worktree 未登记且本地任务分支不存在」的 `.git/buildr/task-worktrees/<task-id>.json` 提供者证据文件；命令 MUST NOT 删除任何真实存在的工作树目录、已登记 worktree、本地分支、远端分支，也不得静默清理损坏、符号链接或冲突的证据文件。

#### Scenario: 预览与默认清理仅命中已确认孤立证据
- **WHEN** 工作空间同时存在已确认孤立证据、分支尚存的悬空证据与活跃任务工作树，调用方先运行 `--dry-run` 再执行实际 `buildr worktree prune --target <canonical-workspace> --json`
- **THEN** `--dry-run` MUST 返回拟清理候选列表且保持全部磁盘文件与 Git 引用不变
- **AND** 实际执行后 MUST 仅删除已确认孤立的证据文件并在 `effects` 中精确记录 `orphan-provider-evidence-removed`，悬空与活跃任务证据及相关分支 MUST 完整保留

#### Scenario: 显式指定不可清理任务时 fail closed
- **WHEN** 调用方运行 `buildr worktree prune --task <task-id> --target <canonical-workspace> --json` 指向活跃工作树、仍保留本地分支/Git 登记的悬空证据或损坏/冲突证据
- **THEN** 命令 MUST 返回 `status: blocked` 与非零退出码
- **AND** MUST NOT 修改任何证据文件、工作树目录或 Git 引用

#### Scenario: 锁内复核发现现场变化时保留证据
- **WHEN** 预检识别某证据为孤立，但在获取工作树锁后实时复核发现检出目录重建、重新登记或本地任务分支重新出现
- **THEN** 提供者 MUST 停止删除该文件并纳入保留列表说明原因
