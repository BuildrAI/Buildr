## 1. Buildr Web 默认落地页与工作台导航调整

- [x] 1.1 更新 `services/buildr-web/src/app/workspace-routes.tsx` 与 `services/buildr-web/src/lib/labels.ts`，将工作空间索引重定向和默认进入路径切换为 `/workspaces/:workspaceId/tasks`，同时保留 `/overview` 路由（通过类型检查与路由单元测试验证）
- [x] 1.2 更新 `services/buildr-web/src/app/AppLayout.tsx`、`services/buildr-web/src/app/AppShellView.tsx`、`services/buildr-web/src/app/navigation.ts` 与 `services/buildr-web/src/app/workspace-pages.ts`，使切换工作空间、品牌标识、默认工作台标签与兜底页签统一落到 `tasks`（通过 `navigation.test.mjs` 与 `workspace-pages.test.mjs` 验证）
- [x] 1.3 更新 `services/buildr-web/src/app/AppNavigation.tsx` 中工作台二级菜单顺序，将「任务」置于「概览」之前并保留「概览」入口（通过集成测试 `buildr-web-workspace.test.ts` 与浏览器验证）

## 2. Cindy 桌面插件工作空间解析路径调整

- [x] 2.1 更新 `services/buildr-cindy-plugin/worker.cjs` 与 `services/buildr-cindy-plugin/ghost.json`，将已登记工作空间默认打开路径调整为 `/workspaces/<workspaceId>/tasks` 并递增插件修订号（通过 JSON-RPC `workspaceWeb.resolve` 实际调用验证）

## 3. 测试更新、前端构建与认知核对

- [x] 3.1 更新 `services/buildr-web/test/navigation.test.mjs`、`services/buildr-web/test/workspace-pages.test.mjs`、`services/buildr/test/integration/buildr-web-workspace.test.ts` 与 `services/buildr/test/e2e/buildr-web-browser.test.ts` 中对默认 `/tasks` 入口与菜单顺序的断言，并保留 `/overview` 兼容回归断言（运行并观察相关单元、集成与浏览器测试全部通过）
- [x] 3.2 核对 `knowledge/docs/`、`knowledge/code-map/` 与 `knowledge/index.yml`：确认既有当前认知文档未将 `/overview` 写死为默认落地页，无需修改知识正文（通过检索记录核对确认）
- [x] 3.3 构建隔离工作树前端正式产物并运行静态与单元测试，核对产物与改动边界（运行 `test:static`、`test` 与构建命令确认全部通过）
