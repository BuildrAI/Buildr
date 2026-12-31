## Context
交办与引用讨论共用弹窗。

## Goals / Non-Goals
方便连续键入与确认，不改变引用模式或后端授权。

## Decisions
使用 Modal 内置居中，避免固定偏移。仅在交办输入区处理普通 Enter，与按钮共用确认函数。

## Risks / Trade-offs
输入法选词可能产生 Enter，组合输入标记或键码 229 时交还浏览器处理。忽略按住回车的自动重复。
