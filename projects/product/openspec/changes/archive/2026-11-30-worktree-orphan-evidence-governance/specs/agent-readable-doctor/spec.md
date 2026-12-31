## ADDED Requirements

### Requirement: doctor 诊断孤立或悬空任务工作树证据
Buildr doctor MUST 在规范已初始化工作空间（非 linked task worktree）执行默认诊断时，通过任务工作树提供者公开的只读诊断能力检查当前发现的 `.git/buildr/task-worktrees/*.json` 证据状态。Doctor MUST 保持严格只读，不得执行任何工作树、分支或证据删除写入；当全部登记工作树目录均真实存在于磁盘时，本项检查 MUST 不启动多余的 Git 子进程，也 MUST NOT 检查工作树 dirty、ahead 或 behind 状态。

#### Scenario: 健康或活跃工作树产生零多余开销与零告警
- **WHEN** 已登记工作树证据记录的所有成员目录均实际存在于磁盘，或工作空间不存在任何工作树证据
- **THEN** doctor MUST NOT 发出 `worktree.*` 告警且 MUST NOT 为检查孤立证据而启动多余 Git 子进程

#### Scenario: 发现已确认孤立的工作树证据
- **WHEN** 某份合法工作树证据记录的全部成员目录均已在磁盘不存在，且对应来源仓库中既无 Git worktree 登记也不再存在该本地任务分支
- **THEN** doctor MUST 报告可操作警告 `worktree.orphan_evidence` 与具体证据路径
- **AND** `repairPlan` 与 `nextSteps` MUST 指向安全清理命令 `buildr worktree prune --target <canonical-workspace>`，并保持工作树与证据文件零修改

#### Scenario: 发现仍有关联的悬空工作树证据
- **WHEN** 某份合法工作树证据存在磁盘已缺失的检出目录，但仍保留本地任务分支、Git worktree 登记、其他仍在磁盘的成员目录或来源仓库暂不可确认
- **THEN** doctor MUST 报告警告 `worktree.dangling_evidence` 并说明不能自动清理的具体原因
- **AND** 修复建议 MUST 引导先使用 `buildr worktree inspect <task-id> --target <canonical-workspace> --json` 核对现场，MUST NOT 建议自动删枝或静默清理

#### Scenario: 发现损坏、符号链接或重复冲突的工作树证据
- **WHEN** 工作树证据文件无法解析、为符号链接，或同一 `taskId` 在多个仓库出现重复证据
- **THEN** doctor MUST 保守报告对应警告并提示保留现场与人工核对，且不得阻断其余工作空间与运行时诊断
