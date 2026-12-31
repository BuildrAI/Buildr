## Why
试用用户需要每次下载磁盘映像并手动拖入替换，且容易在后台仍有任务时覆盖文件。希望在应用内确认一次后由应用核验更新来源、等待安全退出并重启。
## What Changes
- 桌面更新菜单、签名 ZIP 和 GitHub 公开预发布资产，保留 DMG。
## Capabilities
### New Capabilities
无。
### Modified Capabilities
- `buildr-desktop-standalone`: 桌面更新检查和替换。
## Impact
仅独立 macOS 桌面应用及发布工具。不发布新版本。
