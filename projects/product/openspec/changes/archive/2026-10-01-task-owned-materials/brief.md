# 任务材料职责变更说明

## 任务入口

整体工作目标、范围及完成依据由唯一的[任务说明](https://github.com/BuildrAI/Buildr/blob/0dafaa22d60140006f5511a898eceb80f2b36d37/projects/product/tasks/task-owned-materials/brief.md)承载。本文件只解释本 OpenSpec 变更，不复制任务需求正文。

## 本次规范变化

任务说明从关联变更说明中独立；新增任务材料引用与局部安全读取/版本保护，任务页面直接展示任务正文。方案审查（Planning Review）、实现审查（Implementation Review）和任务验证（Task Verification）分别判断，不以 OpenSpec 关联决定。

## 影响与兼容

使用者仍从原任务页面查看，导航与主题不变。现有任务记录、时间、历史、专业报告和 Change briefs 不删除或改写。旧任务采用只读来源标注，接续时才显式关联，不批量迁移。新本机引用不随 Git 推送，跨机器交付正文使用项目源文件。

## 实施与验收入口

- [提案](proposal.md)：变化范围与能力。
- [设计](design.md)：保存、引用、读取、版本及兼容策略。
- [实施清单](tasks.md)：归档前完成的实现与检查。
- [规范增量](specs/task-materials/spec.md)：独立任务材料承诺；其他同级增量协调既有职责。

当前材料为本任务规划，不表示实现、验证、交付或自举已经完成。
