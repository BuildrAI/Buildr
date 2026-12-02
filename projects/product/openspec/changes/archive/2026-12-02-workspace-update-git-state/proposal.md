## Why

一次资产提交同步时留下的变基冲突只在临时反馈里出现。刷新后，用户无法从工作空间入口得知这个仓库仍待处理。

## What Changes

- 工作空间同步按 Git 工作树核对写入计划、保护已有修改，并提供本次资产与 Git 状态的结果。
- 工作空间总览从登记的 Git 现场提醒未结束操作、索引冲突和待核对提交，提供源代码管理定位。
- 沿用 CLI 和网页更新共用的同步动作以及原有 Git 收尾授权。无接口移除。

## Capabilities

### Modified Capabilities

- `buildr-product-capability-sync` — 同步的写入保护和结果。
- `workspace-overview` — 从 Git 实时读取的待处理提示。

## Impact

主程序同步、更新回执、代码读取及工作空间总览。
