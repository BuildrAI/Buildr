## Why

执行任务详情已经标明「需核对」，另外占一行提示并要求二次确认会挤压对话、打断操作。用户已明确要求就地触发复核。

## What Changes

把「重新复核」移至执行任务详情的状态标签后，移除该操作的横幅与确认框。点击直接提交原复核请求；不改变判定、授权、取消确认或其他提醒。无破坏性变更。

## Capabilities

### New Capabilities

### Modified Capabilities

- `assistant-job-reader`：任务详情中的重新复核入口与提交方式。

## Impact

仅影响 Buildr Web 任务标题、提示及其检查；无服务接口、存储、依赖或执行流程变化。
