## Why

文件元数据可能无法区分两个版本，导致条件回收误删已变化的诊断文件。

## What Changes

- 为已符合回收条件的诊断文件添加有界内容核验，变化或无法核验时保留。
- SQLite 诊断组在首次删除前核验全组身份。保持系统占用、归属和依赖检查。

## Capabilities

### Modified Capabilities

- `agent-storage-lifecycle`：诊断日志的条件回收。

## Impact

Harness 诊断盘点、暂存复核与集成测试。
