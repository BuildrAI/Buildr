## Why
服务切换时，普通读取会显示退出文案，提交丢回执可能诱发重复操作。

## What Changes
统一临时故障、取消与退出处理，增加按原身份核对提交及附件的途径。

## Capabilities
### Modified Capabilities
- `buildr-web-client`: 断连观察与提交核对。

## Impact
Buildr Web、Harness Web 和 Harness 本地 HTTP 接口，不改变执行提供者。
