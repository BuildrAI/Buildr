# 实施清单

- [x] 核对任务范围、现有实现与 OpenSpec 规范，创建隔离工作树
- [ ] 在 `services/buildr` 实现领域比较函数、SQLite 持久化、HTTP 接口、规划与执行同步逻辑
- [ ] 在 `services/buildr-harness-web` 增加可选 `workSurface` 任务选模钩子并接入 `ConversationPanel`
- [ ] 在 `services/buildr-web` 实现序列化持久化、乐观合并与设置文案更新
- [ ] 新增并运行覆盖用户示例及运行中不切换轮次的单元/集成测试与类型检查/构建
- [ ] 运行 `openspec validate task-resume-model-selection`
- [ ] 执行本地自举更新并做真实场景验证
- [ ] 提交、快进集成至 `dev`、推送并清理自有工作树与临时分支
