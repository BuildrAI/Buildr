## Why

工作台改版后，顶栏和页内控件都会修改任务列表的空间筛选，从工作台进入项目资源反而多了一步。Cindy 插件重建网页 guest 或服务地址改变时，现有浏览器存储也无法恢复 Buildr 内的固定页签。

## What Changes

- 顶栏工作空间菜单直接进入选定空间或总览，任务范围继续由工作台页内筛选控制。
- 独立 Buildr 区分「Agent」「工作台」「工作空间」，Cindy 嵌入保留「工作台」与空间导航。
- 由 Buildr 保存固定页签、其顺序和恢复所需的固定页状态，并按本机配置、现有用户边界与工作空间隔离。

## Capabilities

### Modified Capabilities

- `daily-workbench` 规范顶栏导航和工作台组合筛选的独立职责。
- `buildr-web-client` 规范入口标签及固定页签持久化与迁移。

## Impact

变更涉及 Buildr Web 全局壳层、工作台和工作空间页签，以及 Buildr 本机偏好。保留 `/development-workbench`、任务稳定链接和 Cindy 插件深链接，无破坏性路由或插件协议变更。
