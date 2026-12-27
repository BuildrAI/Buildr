## Why
用户撤销此前连续详情与简报的改造要求，要求恢复两项目标重构前的助手目标体验。
## What Changes
还原原列表、分页、目标编辑、资料、进展与决策验收；移除目标专属简报、连续详情及配套查询扩展。不恢复旧会话，不改实际业务记录。
## Capabilities
### Modified Capabilities
- `goal-decision-workbench`: 恢复原始目标列表及分页阅读。
## Impact
使用 fdac33492 基线，仅反向应用目标范围的前后端与检查差异；保留主聊、任务与调度独立修复。
