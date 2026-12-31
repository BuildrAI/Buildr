## Why
桌面重新加载同一目录地址不一定产生 reload 导航，导致顶栏与用户最后看到的页面不同。部分阅读和筛选选择只在内存里。

## What Changes
明确目录中的智能体模式；按当前页面恢复阅读、列表和工具区选择，保留显式导航。

## Capabilities
### Modified Capabilities
- `buildr-web-client`: 同页刷新恢复范围。

## Impact
仅影响前端视图状态及其回归测试，不修改任务、对话或工作空间数据。
