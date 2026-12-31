## Why

Buildr 嵌入页在 Cindy 桌面中会消费宿主语义颜色；之前插件包与 Buildr 主题分离交付，用户在未单独导入主题包时打开 Buildr 插件会使用 Cindy 当前默认配色，导致对比度和主按钮视觉与 Buildr 预期不一致，且外观列表中看不到 Buildr 主题。

## What Changes

- 在 `services/buildr-cindy-plugin/bundled-theme/` 下随插件打包 Buildr 的浅色与深色 Cindy 主题（`cindy.json`、`themes/light.json`、`themes/dark.json`）。
- 更新 `services/buildr-cindy-plugin/README.md`，说明安装或更新插件时会一并装入 `bundled-theme`，无需用户再单独导入主题包。
- 在 `cindy-desktop-integration` 规范中明确插件包携带 Buildr 主题、宿主安装或更新插件时一并安装该主题的要求。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `cindy-desktop-integration`：补充插件包随包携带 Buildr 主题的要求，使宿主在安装或更新插件时一并装入主题。

## Impact

- 影响 `services/buildr-cindy-plugin/bundled-theme/` 新增主题资源及 `services/buildr-cindy-plugin/README.md`。
- 对应同步维护 `openspec/specs/cindy-desktop-integration/spec.md`。
