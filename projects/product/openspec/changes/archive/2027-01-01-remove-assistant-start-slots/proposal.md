## Why
四个长任务同时运行时，独立的第五项工作和排查排队原因的任务都会被助手拦住。即使执行服务仍有容量，用户也只能等待其他工作退出。

## What Changes
取消普通任务的四个共享名额和讨论的单独预留名额，不增加配置项。

## Capabilities
### Modified Capabilities
- agent-bot-v2

## Impact
影响工作助手后台调度和单步推进。下游可能同时收到更多请求。
