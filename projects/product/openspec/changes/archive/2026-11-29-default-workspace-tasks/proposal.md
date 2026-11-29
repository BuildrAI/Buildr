## Why

在日常多任务并发协作中，用户进入工作空间后最先关注的是任务状态与当前任务列表，而当前默认落地到「工作概览」且将「概览」排在工作台首位，增加了寻找任务的跳转成本。现在先将「任务」提到工作台最前面并设为打开工作空间时的默认页面，便于在真实使用中验证状态管理体验，再决定后续是否进一步重整看板与壳层。

## What Changes

- 将进入可用工作空间、点击品牌标识及切换工作空间后的默认路由从 `/workspaces/:workspaceId/overview` 调整为 `/workspaces/:workspaceId/tasks`，将 `/workspaces/:workspaceId/` 重定向目标改为 `tasks`。
- 将工作台二级导航顺序调整为先「任务」、后「概览」，并将工作台区域的默认兜底页签与默认导航资源切换为「任务」。
- 将 Buildr Cindy 插件解析到已登记工作空间后的打开路径从 `/workspaces/:workspaceId/overview` 调整为 `/workspaces/:workspaceId/tasks`。
- 本变更不包含破坏性变更（non-breaking）：完整保留「概览」菜单入口、`/workspaces/:workspaceId/overview` 路由与原有任务列表能力。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `buildr-web-workspace-application`：修改工作空间应用外壳与路由默认落点及工作台二级导航顺序，进入可用工作空间、品牌标识、切换工作空间及根路径重定向默认到达 `/workspaces/:workspaceId/tasks`，同时保留 `/workspaces/:workspaceId/overview`。
- `buildr-web-client`：修改工作台壳层导航与默认页签行为，工作台默认展示任务列表并保留概览入口，关闭工作台最后一个页签时兜底补开任务页签。
- `cindy-desktop-integration`：修改 Cindy 桌面集成工作空间解析结果，显式打开已登记工作空间时默认落入 `/workspaces/:workspaceId/tasks`。

## Impact

- 影响 `services/buildr-web/` 路由、导航状态、页签兜底逻辑、工作空间入口链接与壳层组件，以及对应单元测试、集成测试和浏览器端到端测试。
- 影响 `services/buildr-cindy-plugin/` 工作进程解析路径与插件清单版本。
- 不改变后端 HTTP API、任务数据库结构、工作概览页功能或已有深链格式。
