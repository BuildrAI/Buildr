# 实施任务清单

- [x] 1. 扩展开发工作台领域模型与存储契约（`workspaceIds` 显式归属、老任务仅从 `formalTaskKeys` 与 `materials` 可证明推导、`attention.kind` 扩展为 `'acceptance' | 'decision'`、`materialCount`）
- [x] 2. 扩展工作台应用查询、计数聚合（`facets`）、需人处理置顶分页及 `/focus` 可选 `workspace` 定位支持，并保持既有未传参数与空字段响应兼容
- [x] 3. 更新 `workbench` 模块装配与 CLI/HTTP 接口文档及帮助信息
- [x] 4. 重设计 `DevelopmentWorkbenchPage` 与工作台样式：新增真实工作空间筛选栏（宽屏直排/窄栏适配）、`需我处理` 状态排序、深链接「返回原筛选」、组合空状态、去除常驻「下一步」列并突出标题/空间/状态/单次提醒
- [x] 5. 重排 `WorkDetail`、`WorkMaterialsSection`、`FormalTaskSection` 与 `ExecutionSessionSection`：用户单主动作卡与终态结论置顶、任务资料源空间标注与「放大阅读」模态框、低频维护收纳至 `···` 菜单、表单支持多选工作空间与区分 `acceptance`/`decision`
- [x] 6. 更新 `development-workbench` 集成测试、HTTP 契约测试与 E2E `workbench` 旅程测试并构建前端资源
- [x] 7. 更新 `cli-reference.md`、`agent-operations.md` 与 `development-bot-handoff.md` 相关说明
- [x] 8. 完成静态检查、单元测试、工作台集成/E2E 验证，以及隔离候选预览与正式自举后默认 Buildr Dev 宽窄屏只读三条路径验收
