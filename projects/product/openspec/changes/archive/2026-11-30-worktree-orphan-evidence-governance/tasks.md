## 1. OpenSpec 与架构边界确认

- [x] 1.1 编写并校验 `repository-file-explorer`、`agent-readable-doctor` 与 `cli-product-surface` 增量规范，确认无活跃变更冲突

## 2. 资源管理器目录扫描对齐源代码管理

- [x] 2.1 更新 `readCodeWorktreeCatalog`，未指定 `taskId` 时仅丰富当前存在的 Git 工作树并忽略无关缺失检出证据，显式指定 `taskId` 时保持局部不可用诊断
- [x] 2.2 更新 `source-control-application.test.ts` 与 `code-explorer-application.test.ts` 验证普通浏览与显式任务定位语义

## 3. 封堵发布清理链路工作树证据泄漏

- [x] 3.1 更新 `skills/buildr-release/scripts/release-git-convergence.ts`，在移除 release 工作树与本地分支后安全清理确认彻底移除的匹配工作树证据
- [x] 3.2 在 `release-git-convergence-closeout.test.ts` 补充测试验证 release 证据被清理且活跃或分支尚存证据保持安全保留

## 4. `buildr doctor` 只读诊断与 `buildr worktree prune` 安全清理

- [x] 4.1 在 `git-worktree-provider.ts` 实现只读 `inspectOrphanGitWorktreeEvidence` 与锁内复核 `pruneOrphanGitWorktreeEvidence`
- [x] 4.2 通过只读 `task-worktree.diagnostics` 贡献将孤立/悬空/异常证据接入 `doctor-application.ts`，保持 `system-doctor` 无写入权限与无新增服务依赖
- [x] 4.3 在 `task/module.ts` 与 `task/interfaces/cli/git-worktree.ts` 注册 `buildr worktree prune` 命令，并同步更新 `bootstrap-module-architecture.test.ts`、`docs/cli-reference.md` 与 `resources/workspace/skills/buildr/task-worktree/SKILL.md`
- [x] 4.4 在 `git-worktree-evidence-reader.test.ts` 与 `worktree-create.test.ts` 补充集成及端到端测试覆盖 Doctor 发现、`--dry-run`、锁内清理及误删防护

## 5. 全量验证与规范收敛

- [x] 5.1 运行 `contracts:*`、全量 `test:static`、全量 `test` 以及受影响集成与 `e2e-worktree` 测试
- [x] 5.2 执行 OpenSpec 严格校验、收敛预检与收敛归档，并在归档后复测 `test:static` 与 `test`
