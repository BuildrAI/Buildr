## MODIFIED Requirements

### Requirement: 工作树分组与明确检出身份
系统 MUST 从已登记代码库的真实Git工作树（Worktree）登记发现目录。跨库任务组 MUST 依据已核对任务关联证据建立并使用统一名称，MUST NOT 仅凭分支（Branch）、目录或显示名称归并。无任务关联的原生工作树（Worktree）MUST 可独立选择。目录、搜索、正文与协作输入 MUST 保持已观察的具体检出身份；选中目录不存在或同路径重建时 MUST 返回局部诊断，MUST NOT 静默替换为主目录或其他同名文件。固定历史提交（Commit）读取 MUST 不依赖原工作树（Worktree）继续存在。普通清单读取未指定明确任务标识（`taskId`）时，提供者证据（Provider Evidence）MUST 仅用于为真实存在的已登记 Git 工作树建立任务关联；检出目录已不在当前 Git 工作树登记中的无关已退役或孤立证据 MUST 被忽略，MUST NOT 注入不可用的幽灵目录或发出 `code_task_location_unavailable` 告警。只有显式请求特定任务时，才报告该任务自身的不可用位置与 `code_task_location_unavailable` 局部诊断。

#### Scenario: 同任务跨库关联
- **WHEN** 一个任务有两个实际代码库工作树（Worktree）成员
- **THEN** 页面 MUST 以一个任务名称单选项关联两个成员；代码库筛选仍分别保留实例身份

#### Scenario: 名称相同但关联不同
- **WHEN** 两个原生工作树（Worktree）显示相同分支（Branch）或目录名称且无共同任务证据
- **THEN** 系统 MUST 独立展示，不能按名称合并

#### Scenario: 来源消失或被重建
- **WHEN** 人选择的工作树（Worktree）在后续读取前被移除，或同路径被另一检出位置替代
- **THEN** 该来源 MUST 明确失败，其他来源继续可读，保留原文件身份且不改读同名文件

#### Scenario: 任务预选及改动实际来源
- **WHEN** 用户从有实际工作树（Worktree）的任务查看源文件，或从任务主目录独有改动打开完整文件
- **THEN** 普通入口 MUST 预选任务关联组与相关代码库；具体文件 MUST 以改动实际检出身份为准，目录和关联文件继续使用同一来源；主目录文件 MUST 只选择主目录组，不同时选择任务组

#### Scenario: 普通浏览忽略无关已退役任务证据
- **WHEN** 代码库公共 Git 目录仍残留无关已退役任务的 `.git/buildr/task-worktrees/*.json` 证据且对应检出目录已不在 Git 工作树登记中，用户执行未指定任务标识的资源管理器目录清单读取
- **THEN** 资源管理器 MUST 仅返回当前实际存在的工作树与组，MUST NOT 为该已退役记录生成不可用工作树项或 `code_task_location_unavailable` 诊断
- **AND** 当随后显式以该任务标识请求目录清单时，系统 MUST 仍保留该任务的不可用位置与 `code_task_location_unavailable` 诊断，不静默回退到主目录
