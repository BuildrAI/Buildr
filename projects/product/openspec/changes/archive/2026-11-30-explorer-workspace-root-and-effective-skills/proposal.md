## Why

当前 Buildr Development 网页端存在三处影响日常使用的缺口：
1. 当工作空间尚未登记 Git 代码库或清单正在加载时，资源管理器（Explorer）会同时渲染外层提示（如「工作空间尚未登记代码库」）和内层文件阅读器空态（「从目录选择一个文件」），导致右侧出现重叠空态，左侧目录区也完全留白。
2. Buildr Development 资源管理器强绑定已登记的 Git 代码库清单；对于非 Git 或未登记代码库的工作空间，打开资源管理器后无法浏览工作空间自身目录（如 `.agents`、配置或说明文件），与 Harness 已落地的“默认以工作空间目录为根”体验脱节。
3. 技能页目前仅展示工作空间源清单（`skills/manifest.yml`），无法直观核对磁盘上实际生效的工作空间级与本机用户级（`.agents/skills`、`.claude/skills`）技能、符号链接共享、外部自有技能、本地修改及同名冲突。

## What Changes

- **收敛资源管理器空态（无破坏性变更）**：在无可用目录、目录清单加载中或筛选无交集时，阅读区收敛为单一居中空态，不再叠加「从目录选择一个文件」；左侧文件目录区同步展示清晰的加载或空态提示。
- **默认读取当前工作空间目录（对齐 Harness 方案，保留研发能力）**：开发版资源管理器默认直接以当前工作空间根目录（`@workspace`）按真实文件系统层级浏览（无需依赖 Git 或代码库登记，`.agents` 等非忽略目录立即可见，支持读/编/搜索/打开所在文件夹）；顶部浏览来源选择器支持按需切换到已登记的代码库或工作树并可一键返回工作空间目录，保留任务定位、历史提交与源代码管理（Source Control）联动。
- **技能页新增「实际生效」只读视图**：基于后端扫描能力新增实际生效技能只读查询与类型化 HTTP 契约，在技能页顶部提供「工作空间清单 / 实际生效」切换，覆盖工作空间与本机用户级 `.agents/skills` 与 `.claude/skills`，标示层级、归属（Buildr 投射 / 外部自有）与状态（正常 / 本地修改 / 冲突），支持查看 `SKILL.md` 及附属文件与打开所在目录（第一版严格只读，不删除或修改外部及用户级文件）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `repository-file-explorer`: 增加默认以当前工作空间目录浏览、顶部切换已登记代码库/工作树并返回，以及无目录或加载中单一居中空态收敛约束；修订代码库与工作树联动筛选以兼容默认工作空间目录模式。
- `agent-assets-http-contracts`: 增加实际生效技能只读列表、详情、文件读取与打开所在目录的 HTTP 契约及类型化前端客户端约束。
- `managed-skill-assets`: 增加实际生效技能只读审视范围、跨目录符号链接合并、归属/修改/冲突判定与只读安全边界约束。

## Impact

- 后端模块：`services/buildr-harness`（同步工作空间目录只读列举 `readWorkspaceDirectorySync`）、`services/buildr`（`code` 模块支持 `@workspace` 工作空间根只读浏览、编辑与打开文件夹；`agent-assets` 模块新增 `effective-skills` 只读查询与 HTTP 契约及生成 DTO）。
- 前端模块：`services/buildr-harness-web`（`RepositoryFileBrowser` 支持自定义树空态与单一阅读空态）、`services/buildr-web`（`CodeExplorerPage` 与 `useCodeExplorer` 默认以工作空间目录为起点并支持切换代码库/工作树；`SkillsPage` 新增「实际生效」视图及只读详情抽屉）。
