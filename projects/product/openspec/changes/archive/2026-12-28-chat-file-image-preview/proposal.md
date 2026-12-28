## Why
聊天中的本机图片已有可缩放的内置预览，点击图片却触发浏览器确认会打断阅读。外部交接只需要解决 HTML 文件的打开问题。

## What Changes
恢复本机图片预览，桌面只接受 HTML 浏览器交接。

## Capabilities
### Modified Capabilities
- `agent-conversations`: 按文件类型区分预览与浏览器交接。

## Impact
聊天点击与桌面主进程校验，不变更文件读取权限。
