## Why

工作空间管理、全局目录和快捷添加使用不同的页面和弹窗，长说明挤出第三行，操作后难以接续原来的浏览位置。按[任务说明](@task/workspace-plan-ui)统一到已有计划交互。

## What Changes

- 管理与目录使用计划的工具栏、状态筛选、独立滚动列表和两行记录；管理查看详情，目录保留进入行为。
- 统一添加、准备、编辑和助手设置抽屉，移除采用二次确认；保留讨论草稿、迁移限制和版本保护。
- 替代旧卡片网格及整页编辑，无路由、数据或接口破坏性变更。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `buildr-web-workspace-application`: 工作空间目录与管理交互和窄屏布局。
- `harness-web-composition`: 管理主页面的侧栏切换、子操作抽屉及返回。

## Impact

Buildr Web 应用壳、工作空间组件、计划共用样式及主程序托管浏览器测试。不改变工作空间后端、授权、其他资产页面或计划业务。
