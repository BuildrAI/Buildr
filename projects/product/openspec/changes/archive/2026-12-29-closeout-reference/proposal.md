## Why
截图定位被误判为文件转交，导致明确的收尾请求遭拒。

## What Changes
区分主聊参考附件和转交文件，按原因提示校验失败。

## Capabilities
### Modified Capabilities
- `agent-bot-v2`: 附件辅助收尾定位。

## Impact
助手上下文、收尾调度与集成测试。
