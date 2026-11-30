# Buildr Cindy 插件

桌面集成通过左栏进入 Buildr 首页。右栏的伙伴主对话默认进入独立开发工作台，项目对话进入对应工作空间的任务页。旧版 Cindy 继续按默认入口打开。插件沿用
`buildr-workspace` ID，可原位更新。分别通过 Cindy Forge 打包和安装，使用现有 Buildr Dev
Web 实例（本地默认 `http://127.0.0.1:4458`），无独立服务进程。macOS 上显式打开默认地址的 Buildr 时，若连接被拒绝，插件会调用已安装的 Buildr Dev 启动器并等待服务就绪。若使用额外的本机实例，
打包前在清单填写其精确端口。

Cindy 的左栏和右栏会向页面供给语义颜色，Buildr Web 消费这些变量。单独在浏览器打开时
使用 Buildr 原有网页颜色。插件内的 bundled-theme 会在安装或更新插件时一并装入 Cindy，不需要再单独导入。装上之后在外观里选择 Buildr。

用 Node 按 Cindy 的加载方式检查插件解析入口：

```sh
printf '%s\n' '{"jsonrpc":"2.0","id":1,"method":"workspaceWeb.resolve","params":{"workdir":null}}' | node -e 'require("./worker.cjs")'
```
