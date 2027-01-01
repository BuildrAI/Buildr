## Why

输入框精简模型摘要时一并隐藏了闪电。即使面板已选择加速档，用户也无法在发送前直接确认档位。

## What Changes

- 普通对话、助手任务、主聊和深度讨论在加速档时于模型名左侧显示闪电。折叠文字仍只有模型名。
- 标记与面板共用同一档位判断，核实请求沿用所选档位。无破坏性变更。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `buildr-web-client`：区分对话输入框的模型文字摘要和加速标记。

## Impact

涉及 Harness Web 共享模型选择器及渲染测试。保留原有档位、偏好、无模型名的紧凑按钮和发送协议。
