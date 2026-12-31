## Why

日常自用与自举需要一个能快速看到改动的桌面入口。先复用 Buildr 现有功能，避免维护另一套业务前端。

## What Changes

新增 macOS Electron 开发外壳、自用启动和增量编译入口。保留现有命令和 Launcher，无破坏性变更。

## Capabilities

### New Capabilities

- `buildr-desktop-dev`：日常服务按需热更新、受验证的本地连接、外壳重启。

## Impact

增加独立桌面服务和开发依赖，不创建新业务接口，不单独整合 Harness Web，不改变 npm 发布。
