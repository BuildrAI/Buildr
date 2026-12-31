## ADDED Requirements
### Requirement: 桌面本地页面
桌面 MUST 直接加载包内页面，仅向核验的动态后台发送 API 请求。

#### Scenario: 页面来源
- **WHEN** 打开独立桌面
- **THEN** 不启动额外的页面托管服务，浏览器托管按需启用
