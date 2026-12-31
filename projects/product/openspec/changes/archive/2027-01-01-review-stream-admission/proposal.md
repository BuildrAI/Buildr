## Why
长响应心跳被错误拒绝，导致原生重连并耗尽复核时限。前台同时等待后台决策。

## What Changes
识别 Codex 心跳，分别安排前后台决策，复核限时从获准提交起算，分段观察事件回传。

## Capabilities
### Modified Capabilities
- agent-bot-v2

## Impact
影响受限模型流、工作助手调度和本机诊断。前后台可能同时发起模型请求。
