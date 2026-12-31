## Why
后端更新不应销毁用户正在操作的页面。
## What Changes
桌面直载资源，浏览器按需托管，热更新只替换业务 API。
## Capabilities
### Modified Capabilities
- `buildr-desktop-dev`: 开发 API 切换
- `buildr-desktop-standalone`: 独立页面来源
## Impact
Desktop、开发监督器、Web 会话与打包验证；不改变 Harness 执行归属。
