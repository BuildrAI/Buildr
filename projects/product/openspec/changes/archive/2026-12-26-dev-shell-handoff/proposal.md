## Why
自举安装新外壳后，旧进程仍在运行。固定入口名单还会遗漏间接依赖变化。

## What Changes
按实际构建输入触发外壳安装；在服务就绪后协调已运行的同源应用正常重启，保护输入并核实新进程。

## Capabilities
### Modified Capabilities
- `buildr-desktop-dev`: 区分安装、延期和运行确认。

## Impact
仅 macOS 开发桌面及自举执行器，不改变发布应用或独立插件。
