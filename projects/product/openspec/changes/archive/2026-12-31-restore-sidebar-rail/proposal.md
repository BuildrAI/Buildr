## Why

顶部横排快捷入口会随助手数量挤动标题，悬停展开还会让鼠标下的按钮换位。用户确认改为固定竖栏，把活动对话与列表放在一起。见[任务说明](@task/simplify-agent-sidebar)。

## What Changes

- 折叠保留纵向导航，只点击开合，窄窗主动覆盖；统一新聊天按钮。
- 普通对话活动收进侧栏，保留跨空间提醒、统计、更多和准确进入对话。
- 智能体不显示三点菜单。安装信息在设置内查看，工作台集中维护动作，独立桌面版继续使用原生菜单。
- 替代之前的悬停入口，无接口或数据破坏性变更。不重写退出、停止和恢复。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `buildr-web-client`：产品导航、标题与维护入口分工。
- `agent-conversations`：组合侧栏内的活动筛选及统计位置。

## Impact

Buildr Web、Harness Web 可选组合插槽及托管回归测试。非组合入口、助手任务与讨论逻辑保持独立。
