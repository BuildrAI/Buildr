## ADDED Requirements
### Requirement: Windows 独立桌面版
Windows x64 便携版 MUST 复用正式桌面产品、前端和后台，携带 Windows Node、npm 与 Harness，独立保存用户数据，不安装 macOS 更新。

#### Scenario: 解压启动
- **WHEN** 在没有全局 Node 的 Windows x64 上解压并打开 Buildr.exe
- **THEN** 加载本地工作台，仅连接本包身份的动态端口服务，重复打开恢复窗口，支持按需浏览器访问

#### Scenario: 来源异常或手动替换
- **WHEN** 运行来源不符或用户准备换包时后台忙碌
- **THEN** 拒绝错误连接或提示不能替换，不终止其他应用；正常退出后换包保留本地数据
