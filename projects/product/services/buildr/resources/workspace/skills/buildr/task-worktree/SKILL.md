---
name: task-worktree
description: 按任务分流的默认隔离策略或用户要求，为任务创建、复用检查或安全清理 Git worktree 与本地任务分支时使用；只管理 Git 位置和删除安全。
---

# Task Worktree Skill

本 Skill 是 `buildr.git-worktree-provider/v1` 的默认 provider，只管理Git checkout、本地任务分支、窄Git evidence和具体删除安全。执行位置选择遵循[任务分流的默认隔离策略](../task-triage/SKILL.md#默认隔离)；本技能（Skill）承接创建、复用检查与清理，不自行放宽主开发分支写入例外。

本技能（Skill）只承接实际 Git 对象的位置动作。已确认的非 Git 资料按任务分流在已授权、已核对的实际位置由所属专业能力维护，不调用本提供者（Provider）；身份未明或已登记仓库缺失不能作为该分支，也不能要求本提供者伪造非 Git 工作树证据。混合范围分别处理，现有 Git 身份、绑定和删除安全保持有效。

## 公共动作

```bash
buildr worktree create <task-id> --target <canonical-workspace> --branch <branch> --start-point <ref> [--include <selector>] --json
buildr worktree inspect <task-id> --target <canonical-workspace> [--observed-checkouts <json-file>] --json
buildr worktree cleanup <task-id> --target <canonical-workspace> --expected-source <selector>=<full-commit> --delivered-ref <selector>=<full-commit> [...] [--keep-branch | --delete-branch] [--observed-checkouts <json-file>] --json
buildr worktree prune [--task <task-id>] [--dry-run] --target <canonical-workspace> --json
```

新建 root 固定为 `<workspace-root>/.worktrees/<task-id>`；独立 Project/Service repository 放在其 canonical nested source path。不得静默回退到 `/tmp`。

总目录已确认非 Git、其中存在明确登记的独立代码库（Repository）时，显式选择实际参与的项目（Project）或服务（Service），仅在各自规范来源层级创建工作树（Worktree）；共享同一来源去重，不初始化总目录 Git，不自动纳入其他代码库（Repository）。资料继续在真实位置维护，不复制进检出目录。来源缺失、损坏或 Git 身份未知不能当作非 Git；只选择健康来源的隔离按自身事实继续。仅子代码库（Repository）的组目录不是完整工作空间（Workspace），依赖完整根的开发预览（Preview）仍按自身范围判断。

任务分流已确认原型（Prototype）源码位置属于同一目标时，以其稳定隔离标识执行 `inspect`，复用返回的实际路径和分支（Branch），保留未提交成果；原型到正式开发不构成重新创建或要求工作目录干净的理由。正式任务登记仍由 `task-manager` 负责，原型存在或提供者证据不证明正式任务已登记；归属冲突继续按现有停止条件处理。

新选择的任务标识（Task ID）默认使用简短、稳定的语义名称，不主动添加日期；已有任务标识（Task ID）及用户指定的合法名称继续沿用，不截去日期或自动重命名。同名但不同的任务先核对归属，再用简短语义后缀区分，不复用他人位置。OpenSpec 归档日期只属于归档目录，不改变工作树（Worktree）或分支名称，也不替代交付核验和清理条件。

同一任务涉及多个代码库（Repository）时，沿用同一任务标识（Task ID）作为工作树（Worktree）组的统一名称，不为每个代码库（Repository）另起任务标识（Task ID）。创建时各代码库（Repository）使用同一次任务计划已明确的分支（Branch）名称；实际检出目录（Checkout Path）仍保留登记源的规范相对层级，如 `<workspace-root>/.worktrees/<task-id>/<sourcePath>`，不把每个检出目录（Checkout Path）的末级名称改为任务标识（Task ID）。跨库关联由任务标识（Task ID）及已核对的提供者证据（Provider Evidence）确定，不能仅凭目录或分支（Branch）名称建立。接续已有外部工作树（Worktree）时保留已核对的实际路径与分支（Branch），不为统一名称自动迁移或重命名。

## 同一任务追加来源

先写方案、后进入多仓实现时，沿用同一任务标识（Task ID）和分支（Branch），再次调用 `worktree create`，通过 `--include` 明确新增来源即可。提供者（Provider）会保留已有成员，未重复列出的旧成员不会移除；只创建缺少的工作树（Worktree），保留原创建起点和未提交成果。不要为了追加删除登记、清空目录或另建同目标任务（Task）。

```bash
buildr worktree create <task-id> --target <canonical-workspace> --branch <existing-branch> --include service:<project>/<new-service> --json
```

同源选择按实际 Git 身份去重；显式选择完整项目（Project）时保留其完整语义。起点参数只作用于新建成员，不重设已有目录。真实来源、路径、远端或分支（Branch）冲突及目标占用仍须核对，`planDigest` 变化本身不表示冲突。部分追加失败后检查逐项结果，再次创建会保留完整成员并补齐未完成部分；不要回滚已成功成果。

## 结果与边界

结果只包含 repository selector、source/checkout path、branch、start point、HEAD、clean/registered/remote、精确Git effects与diagnostic；长期只保留 Git provider evidence。evidence位于Git common-dir的`buildr/task-worktrees/<task-id>.json`，不是Task状态或交付证明。已有 Git 根继续在根的公共目录（Common Directory）保存；非 Git 根首次按规范来源路径顺序选择首个参与来源保存完整组证据，后续追加沿用原登记位置。提供者（Provider）从登记来源发现证据，发现不扩大任务参与范围；多份记录或身份冲突必须明确处理，不建立第二份索引。

创建、检查与清理按当前有效能力绑定（Capability Binding）交给已选提供者（Provider）。接手智能体（Agent）须核对任务授权、实际归属及当前 Git 身份；更换智能体（Agent）或缺少历史登记不能成为放弃接续的理由。已有证据冲突时保留现场；仅缺少证据时使用下方当前对象输入重新核验，不另建同任务副本、迁移或补造创建历史。绑定变化本身不转移资源归属，也不授权混用不兼容入口。

创建前完整预检全部repository，部分创建失败保留完整成员与已完成效果，再次调用补齐未完成部分。预检发现已登记来源缺少真实代码时，只报告该代码库缺口并提醒用户是否按声明来源准备，不阻断其他健康来源的隔离。清理前Agent先核验完整交付，再成对提供全部受管repository的source与delivered完整提交；provider复核source版本、dirty、registration和delivered提交仍由非任务retained ref持有。`worktree prune` 只在工作树锁内复核全部成员目录不存在、Git worktree 未登记且对应本地任务分支不存在后才删除孤立 `.json` 证据文件，绝不删除任何活跃工作树、本地分支或损坏/冲突证据。

本Skill不判断 Task 是否 ready、完成或业务成果是否等价，不准备 Runtime、CLI、依赖或 projection，不记录 Agent session，不管理Preview、容器或其他资源。验证交给`project-verification`，已选定Git Operation的写入安全交给`git-operations`，其他资源交给各自owner。

## 缺少历史登记时接续

从实际 Git 和本次任务范围核对每个来源与检出位置，把完整对象集合写入本次临时 JSON 文件，并向 `inspect`、`cleanup` 传入 `--observed-checkouts`：

```json
[
  {
    "selector": "workspace",
    "sourceRepository": "/absolute/workspace",
    "checkoutPath": "/absolute/existing-checkout",
    "branch": "codex/task-name"
  }
]
```

提供规范绝对路径与实际来源选择器（如 `project:<code>`、`service:<project>/<service>`），非 Git 总目录不补造 `workspace` 项。已有独立检出按真实 Git 登记核对，不限制创建者或目录品牌；符合来源相对层级的检出按组检查，必须列全同组兄弟与嵌套代码库，保留非 Git 组目录和资料。互不相关的独立检出分别处理。

分别核对移除检出和删除本地任务分支的授权。仅授权移除检出时必须指定 `--keep-branch`，有分支删除授权才用 `--delete-branch`，两者互斥。未指定时原支持布局沿用联合清理；不符合规范层级且不直接位于工作空间 `.worktrees` 下的独立子仓检出默认保留分支（`local-branch-retained`），其目录已缺失时不得仅凭名称追加删除分支。保留分支不等于清理失败。先检查完整集合，再核验交付、正在进行的工作以及需要保留的忽略文件；清理继续成对传入全部源与交付提交（Commit）。锁定、其他检出位置占用、未知嵌套代码库（Repository）、未保存内容或版本变化仍会阻止删除。

文件只描述本次观察，不是永久登记或创建证明。提供者（Provider）返回 `evidenceSource: stored|observed`，观察路径的 `startPoint` 为 `null`，不写入历史证据。已有记录损坏或身份冲突时，不能用当前对象覆盖。没有记录又没有明确对象时返回诊断，不能报告已清理；只有实际删除或逐项确认不存在后才能返回 `cleaned`。

部分删除后沿用同一对象集合和已重新核对的交付版本重试。核对每项 `effects`，区分本次删除、确认不存在和仍需处理的内容；不能以一句备注代替未完成的收尾。

## 停止条件

repository selector、path、Git common directory、remote、branch ownership、registered worktree 或 evidence identity 冲突时停止。清理时目标 checkout dirty、集成 ref 无法证明或删除会影响其他 checkout 时保留现场。创建不要求主目录干净；复用检查保留同任务未提交内容。删除远端分支、丢弃工作和非 Git 资源需要其他明确授权。
