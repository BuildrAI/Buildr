## Why

[任务说明](@task/workspace-controls)要求直接添加工作空间，不再提供仅生成指令的替代流程。两页顶栏色带和助手页停止条件、编辑空间也需要一起校准。

## What Changes

- **BREAKING**：删除工作空间创建指令入口、动作选择、专属客户端、HTTP 接口和生成用例，旧客户端不再能请求该指令，未初始化候选只返回诊断，不再下发初始化指令。
- 保留本地目录添加与准备、重试、已有登记修复和其他领域指令。
- 工作空间与计划的内容区顶端和正文同色。助手设置解释待交付与停止条件，扩大补充要求编辑区；不修改实际规则和存储。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `buildr-web-workspace-application`：全局目录、空态和工作空间指令边界。
- `buildr-web-client`：助手页停止条件说明与补充要求编辑区。
- `harness-web-composition`：管理页操作和两页顶部视觉边界。

## Impact

影响 buildr-web 页面和共享动作抽屉、buildr 的工作空间应用及本机 HTTP 服务和相应测试。无新增依赖、数据迁移或初始化命令调整。
