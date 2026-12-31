## Why
缺少分工简题时，任务列表和执行详情展示大段指令；复核受阻时用户难以分辨是否有可用操作。

## What Changes
优先读取已绑定对话的有效智能或手动标题，缺少简题时使用紧凑标题；列表和详情按剩余宽度省略，复核资格保持不变。

## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `assistant-job-reader`: 标题与复核操作展示。

## Impact
Harness 限定对话摘要、助手派发、补办与任务阅读界面，不迁移历史记录。
