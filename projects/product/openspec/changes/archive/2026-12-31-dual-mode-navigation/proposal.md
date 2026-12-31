## Why

[任务说明](@task/dual-mode-navigation)：当前独立 Buildr 两层顶栏重复占用高度，设置只覆盖会话，旁边仍能操作目标和工程。需要让页面内容与用户当前关注的对象一致。

## What Changes

- 在同一侧栏切换模式、管理空间、进入普通聊天与助手；将折叠开关放在窗口控制右侧。
- 对话和工作内容各有顶栏，两种模式都用全页设置，返回保留原布局。不含数据、协议或外部 API 破坏性变更。

## Capabilities

### New Capabilities

### Modified Capabilities

- `buildr-web-client`: 桌面窗口、折叠和展开的导航布局。
- `harness-web-composition`: 双模式、全页设置和工作空间管理。

## Impact

仅改 Buildr Web 与 Harness Web 组合交互及对应测试，不改变独立 Harness、嵌入宿主、已有链接、执行权限和数据归属。
