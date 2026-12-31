## Why
开发服务切换时，旧导航被取消也会弹出连接失败警告，打断正常使用。

## What Changes
区分导航接替与短暂网络故障，保留持续失败的恢复入口。

## Capabilities
### Modified Capabilities
- `buildr-desktop-dev`: 开发外壳重连反馈。

## Impact
仅开发版主窗口，不改独立发行版或服务协议。
