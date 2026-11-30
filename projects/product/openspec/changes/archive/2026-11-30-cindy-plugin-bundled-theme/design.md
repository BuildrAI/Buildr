## Context

此前 Buildr Cindy 插件只提供页面承载与工作空间解析，Buildr 浅色/深色主题需作为独立主题包另外导入 Cindy，未导入时嵌入页会呈现 Cindy 默认配色。

## Goals / Non-Goals

**Goals:**
- 让 Buildr Cindy 插件包自身携带 `bundled-theme/` 主题清单与浅色/深色 JSON。
- 明确宿主安装或更新插件时一并安装随包主题的规范要求，免除单独导入步骤。

**Non-Goals:**
- 不在插件安装时强制切换用户当前正在使用的 Cindy 主题。
- 不改变独立浏览器访问 Buildr Web 时的默认网页配色。

## Decisions

1. **随插件提供标准 `bundled-theme/` 目录**：
   - 在 `services/buildr-cindy-plugin/bundled-theme/` 放置 `cindy.json`（`formatVersion: 2`、`type: "theme"`）以及 `themes/light.json` 和 `themes/dark.json`。
   - 宿主按插件随包主题机制将其写入本地主题目录，保留原有插件与主题数据分离的运行边界。
