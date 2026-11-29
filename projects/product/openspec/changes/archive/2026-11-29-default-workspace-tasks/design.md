## Context

当前 Buildr Web 进入已登记工作空间、点击顶栏品牌标识、切换工作空间以及工作台兜底页签均落到 `/workspaces/:workspaceId/overview`（工作概览），工作台二级导航顺序为先「概览」、后「任务」；Cindy 桌面插件在解析到已登记工作空间后也返回 `/workspaces/:workspaceId/overview`。关于产品动机见 [proposal.md](proposal.md)。

## Goals / Non-Goals

**Goals:**
- 将工作空间默认落地页和工作台默认兜底页签统一调整为 `/workspaces/:workspaceId/tasks`。
- 将工作台二级导航调整为「任务」在前、「概览」在后。
- 将 Cindy 插件对已登记工作空间的默认打开路径同步调整为 `/workspaces/:workspaceId/tasks`。

**Non-Goals:**
- 不改变任务列表页本身的布局、筛选或信息密度（不做看板重构）。
- 不删除「概览」菜单项、`/workspaces/:workspaceId/overview` 路由、`WorkbenchPage` 或 `/overview` 既有深链。
- 不修改 DSH 插件行为（DSH 侧栏直接加载 Buildr Web 根路径或工作空间切换路由，不硬编码 `/overview`）。

## Decisions

1. **统一前端所有工作空间默认入口到 `/tasks`**：
   - 将路由索引重定向、工作空间目录进入路径、工作空间切换导航、顶栏品牌与「工作台」链接、导航状态默认资源以及工作台区域默认兜底页签统一改为 `tasks`。
   - 备选方案是仅修改路由索引重定向（`/` -> `/tasks`），但那样品牌标识、工作空间卡片和关闭最后一页签的兜底仍会落回 `overview`，会造成体验分裂，因此采用全入口统一收口。
2. **保留 `/overview` 入口与深链，只调整工作台二级菜单顺序**：
   - 二级菜单将「任务」放在「概览」之前，完整保留「概览」页面与 `/workspaces/:workspaceId/overview` 路由。
   - 同时保留历史已打开页签与浏览器书签对 `/overview` 的恢复能力，实现零破坏迁移，后续可根据实践反馈再决定是否合并或精简概览页。
3. **同步调整 Cindy 插件解析落点并递增插件修订号**：
   - 更新 `buildr-cindy-plugin/worker.cjs` 返回 `/workspaces/<id>/tasks` 并按既定习惯递进 `ghost.json` 版本号；不修改宿主协议或启动器逻辑。

## Risks / Trade-offs

- **旧测试及个人页签偏好缓存** → [风险] 既有浏览器 E2E、集成和单元测试对默认跳转 `/overview` 存在断言；用户浏览器 `localStorage` 中可能已保存包含 `overview` 的已打开页签列表。 → [缓解] 更新对应测试以覆盖新的默认 `/tasks` 行为并保留显式访问 `/overview` 的回归检查；已打开页签的 `parseTabs` 仍兼容恢复已打开页面，新开或关闭全部页签时则统一落到 `/tasks`。
- **本机已安装开发入口与 Cindy 插件不会因工作树改动自动生效** → [风险] 改动仍在任务工作树中，直接打开日常 `Buildr Dev` 或 Cindy 插件仍会看到旧入口。 → [缓解] 验证完成后通过 `buildr-dev-preview` 提供隔离开发预览供用户体验，待用户确认收尾合并后再通过正式自举同步与插件更新交付到本机日常入口。
