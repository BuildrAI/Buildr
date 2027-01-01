## Why

[任务说明](@task/sidebar-peek-settings)中的 macOS 折叠开关虽可由网页脚本点击，实际原生命中却落在拖窗区。折叠后入口缩小、助手首字难辨，设置也缺少直观的返回路径。

## What Changes

- 分离可拖区域与开关，折叠时释放整列，窗控右侧紧凑横排快捷工具，统一顶部底色和操作图标尺寸，助手改用前两个可见字符。
- 悬停浮出可操作的完整导航，点击明确展开；临时状态不写入持久偏好。
- 在设置分类前提供返回应用，去掉键盘关闭提示，保留快捷键与关闭路径。无破坏性接口或数据变更。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `buildr-web-client`：桌面左栏开合、悬停与折叠入口。
- `harness-web-composition`：整页设置的返回操作和额度入口布局。
- `model-usage-controls`：厘清组合版与独立导轨的额度入口位置。

## Impact

涉及 Buildr Web 壳、助手快捷入口、Harness Web 导航与整页设置，以及相关单元和托管测试。不改变执行、存储模型或发布配置。
