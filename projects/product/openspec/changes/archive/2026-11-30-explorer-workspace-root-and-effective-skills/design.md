## Context

见 `proposal.md` 的动机说明。当前后端已有三块可复用基础：
1. `buildr-harness` 已实现不依赖 Git 的 `readWorkspaceDirectory` 文件系统列举、基于 `rg` 的 `searchCode`、`readCodeFile` 及基于文件修订号的 `readEditableFile` / `saveObservedEditableFile`。
2. `buildr` 的 `code` 模块通过 `WORKSPACE_APPLICATION` 获取当前工作空间根，通过 `code-read-runtime` 在工作线程中隔离执行文件读取。
3. `agent-assets` 模块已有 `listSkillProjectionOwnershipReceipts`、`runtimeFileMatches`、`readSkillText`、`listSkillFiles` 和 `buildEffectiveSkillInventory`。

## Goals / Non-Goals

**Goals:**
- 开发版资源管理器打开即可浏览当前工作空间全部非忽略目录（包括 `.agents`），不依赖 Git 或代码库登记，同时 100% 保留任务预选、工作树切换、历史提交与源代码管理跳转。
- 无可用目录或加载中时，左右分栏各自呈现单一清晰状态，绝不上下叠出两个空态。
- 技能页以只读方式真实呈现工作空间级与用户级 `.agents/skills` 和 `.claude/skills` 上正在生效的技能，准确反映归属（Buildr 投射 vs 外部自有）、修改与冲突，并支持阅读正文、附属文件与在文件系统中打开目录。

**Non-Goals:**
- 第一版不在实际生效技能视图中提供直接删除、修改、启用/停用或一键登记外部/用户级技能的写操作。
- 不将工作空间根目录 `@workspace` 强行纳入 `SourceControl`（源代码管理）的 Git 变更流；源代码管理仍只管理真实 Git 代码库。
- 不修改真实用户主目录文件，测试通过注入或隔离路径覆盖扫描逻辑。

## Decisions

### 1. 工作空间根目录浏览采用显式保留标识 `@workspace`
- **选择**：在 `code` 模块与前端资源管理器中引入只读/编辑保留代码库标识 `@workspace`，并与 `browseMode: 'workspace' | 'repositories'` 状态配合；默认进入 `'workspace'` 模式直接列出工作空间根目录。
- **替代方案**：在无代码库时兜底展示工作空间根目录，或在 `repositories` 清单中伪造一条代码库条目。前者无法让已有代码库的空间直接看到顶层 `.agents`/文档等工作空间文件；后者会把非 Git 工作空间混入 Git 代码库清单，干扰 `SourceControl` 与任务范围语义。
- **安全与边界**：`@workspace` 仅允许 `directory`、`file`、`search`、`editorFile`、`saveFile`、`openFolder`；拒绝携带 `checkoutId`/`worktreeId`/`taskId`/`commitHash`，拒绝直接访问 `.git` 或越界符号链接，并复用 `file-editing-application` 的受管文件只读保护（`.buildr/builtin-receipts.json` 及受管内置交付文件保持只读）。内部 `allowNonGit` 标记在返回响应前剔除以严格满足 closed JSON Schema。
- **同步列举**：新增 `readWorkspaceDirectorySync` 复用 `readWorkspaceDirectory` 的祖先 `.git` 校验与 `fallbackIgnored` 规则，保证 `codeApplication.directory` 的同步契约及既有测试不受破坏。

### 2. 资源管理器空态收敛到共享 `RepositoryFileBrowser` 槽位
- **选择**：由 `RepositoryFileBrowser` 统一承接 `treeEmpty` 与 `readerEmpty` 槽位。当不存在可浏览目录或正在加载清单时，页内不再在阅读框外额外叠加 `Empty` 提示，而是把提示直接放在左侧树空态和右侧单一居中空态中，从而在结构上杜绝双空态叠放。

### 3. 实际生效技能扫描与去重模型
- **选择**：新建独立只读查询应用 `createEffectiveSkillsQuery`，而不直接复用 `buildEffectiveSkillInventory`。
- **原因**：现有 `buildEffectiveSkillInventory` 会跳过符号链接（会导致如用户级 `~/.agents/skills/cua-driver` 等常见符号链接安装的外部技能不可见），且内部调用 `enumerateSkillSourceFiles` 会在遇到外部技能常见的额外顶层文件（如 `README.md`、`package.json`）时直接抛出异常。
- **去重与冲突规则**：
  - 分别扫描 `workspace` 与 `user`（`options.userHome || BUILDR_HOST_HOME || os.homedir()`）下的 `.agents/skills` 与 `.claude/skills`。
  - 扫描顺序为 `.agents/skills` 在先、`.claude/skills` 在后。当同一层级下 `.claude/skills/<name>` 为指向已有 `.agents/skills` 实体的符号链接时，合并为一条记录并标注双入口 `['.agents/skills', '.claude/skills']`；若为独立实目录或指向不同实体，则作为独立条目保留并触发同层同名 `conflict`。
  - 当同一个 `skillId` 同时出现在 `workspace` 与 `user` 层级且各自存在有效实体时，两侧均标记 `status: 'conflict'`，并在 `statusReason` 中注明对端位置与内容是否一致。
  - 若存在指向自身受管目录的 `listSkillProjectionOwnershipReceipts` 回执（分别读取 `.agents` 与 `.claude`），标记 `ownership: 'buildr-managed'`，并通过 `runtimeFileMatches` 校验文件完整性与可执行位以识别 `modified`；无回执或外部符号链接标记 `ownership: 'external'`。
  - 使用基于 `(scope, primaryRoot, runtimePath)` 的稳定摘要作为不透明 `entryId`，详情、文件读取和打开所在目录均按当前实时扫描重新解析路径并经过 `readSkillText`/`listSkillFiles` 路径边界校验，不信任客户端路径。

### 4. 客户端路径与 HTTP 契约
- `/api/v1/agent-assets/effective-skills` 等路由经过前端 `createApiClient` 自动补全工作空间前缀，因此注册在工作空间作用域 HTTP 契约目录下并生成 `agent-assets-http-dto.ts`，保证前后端强类型对齐。

## Risks / Trade-offs

- **用户级外部技能目录可能包含较深嵌套或大量文件** → 每个扫描根限制最大深度 6、条目上限 200，并以 `realpath` 去重防符号链接环；单个损坏目录或异常回执只记录诊断而不中断列表返回。
- **默认进入工作空间目录模式对已有习惯切换代码库的用户影响** → 在顶部保留紧凑的浏览来源栏，一键即可展开切换已登记代码库/工作树；从任务详情「查看源文件」或源代码管理跳转过来时仍直接定位目标代码库与工作树。
- **大仓库根下默认搜索范围变化** → 在 `@workspace` 模式下搜索使用 `rg` 并遵循 `.gitignore`（与工作空间根直接列举区分：`readWorkspaceDirectorySync` 默认展示 `.agents` 等非构建隐藏目录，而搜索借助 `rg` 默认跳过忽略及构建目录并仍可通过切换忽略开关覆盖）。
