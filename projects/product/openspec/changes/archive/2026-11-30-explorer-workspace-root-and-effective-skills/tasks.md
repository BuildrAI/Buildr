## 1. 后端工作空间目录浏览与编辑能力

- [x] 1.1 在 `buildr-harness` 与 `buildr` 的 `code-file-reader` 中扩展 `CodeSource['kind']` 支持 `'workspace'` 并实现无 Git 子进程的 `readWorkspaceDirectorySync`；运行相关单元测试确认边界安全
- [x] 1.2 扩展 `code` 模块应用层、`file-editing-application`、HTTP 契约及生成 DTO，支持 `@workspace` 的目录列举、文件读写、搜索、编辑器加载/保存及打开所在文件夹，并拒绝混用 `checkoutId`/`taskId`/`commitHash`
- [x] 1.3 扩展 `code-explorer-application.test.ts`，验证非 Git 工作空间目录（含 `.agents`）、大文件、搜索、编辑保存、打开所在文件夹及安全拒绝与 HTTP schema 校验通过

## 2. 后端实际生效技能扫描与只读契约

- [x] 2.1 新建 `effective-skills-query.ts` 并接入 `agent-assets` 模块应用层，扫描工作空间级与用户级（`.agents/skills`、`.claude/skills`），处理符号链接去重、归属识别（Buildr 投射 / 外部自有）、本地修改及冲突判定，支持只读详情、文件读取与打开目录
- [x] 2.2 更新 `agent-assets-http-contracts.ts`、`agent-assets-http.ts` 并重新生成 HTTP DTO，运行 `contracts:check` 与 `contracts:check:workspace` 确认无漂移
- [x] 2.3 新建 `effective-skills-query.test.ts` 并确认测试登记覆盖，验证跨目录去重、外部/符号链接技能兼容、修改/冲突诊断、越界拒绝与 HTTP 契约校验全部通过

## 3. 前端资源管理器默认工作空间目录与空态修复

- [x] 3.1 更新 `buildr-harness-web` 的 `RepositoryFileBrowser` 及样式支持 `treeEmpty`、`readerEmpty` 与工作空间根脚标，收敛阅读区空态为单一居中视图并补充前端 UI 单测验证
- [x] 3.2 更新 `buildr-web` 的 `code-file-read.ts`、`useEditableFile.ts` 与 `useCodeExplorer.ts`，支持默认工作空间目录浏览（`@workspace`）、切换已登记代码库/工作树与返回工作空间目录，并补充单测验证
- [x] 3.3 更新 `CodeExplorerPage.tsx`，消除外层双空态叠放、为无树态补齐左侧提示，并实现紧凑的工作空间目录 / 代码库工作树来源选择器，保留任务与源代码管理定位

## 4. 前端技能页实际生效只读视图

- [x] 4.1 扩展 `agent-assets-api.ts` 与 `skill-presentation.ts`，接入实际生效技能客户端接口与多维筛选逻辑，并补充单元测试
- [x] 4.2 新建只读 `EffectiveSkillDetailDrawer.tsx` 并更新 `SkillsPage.tsx` 与 `skills.css`，实现「工作空间清单 / 实际生效」切换、层级/归属/状态筛选、正文与附属文件阅读及打开所在目录

## 5. 文档、构建与全量验证

- [x] 5.1 核对 `projects/product/knowledge/docs/` 相关技能体系说明是否受影响，确保与新行为事实一致
- [x] 5.2 完成 `build:web` 正式构建，执行全量静态检查 `test:static`、全量单元测试 `test`、改动相关集成测试及浏览器端到端检查 `e2e-browser:code-explorer` 并确认全部通过
