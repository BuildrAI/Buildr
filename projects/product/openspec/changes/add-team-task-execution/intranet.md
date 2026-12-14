# 公司内网入口与执行机试点

在 team-pilot 分支使用 projects/product/services/buildr/tools/development/intranet。入口复用试点账号与队列实现，数据库独立。个人版端口、工作区写操作、桌面账号、AI 凭据和通用代理不对局域网开放。

## 服务器安装

使用 Windows、PowerShell 7、Git、原生 Node 24.15.0 及 OpenSSL 3。在具有 .git 目录的检出中初始化 Buildr 工作空间和 product 下的独立任务。命令中的地址、允许网段和 OpenSSL 路径由运维提供，以下变量用实际值替代。OPENSSL_CONF 指向所用 OpenSSL 的配置文件。

```powershell
$tools = '.\projects\product\services\buildr\tools\development\intranet'
& "$tools\install.ps1" -Ip $ip -Cidr $cidr -OpenSSL $openssl -Task $taskId
& .\.git\team-lan\control.ps1 Start
& .\.git\team-lan\control.ps1 Accounts
```

安装固定当前 HEAD 和项目。默认只读导入 product 的单项目非父任务，运行前复核负责人、任务版本和项目归属。任务变更在原工作空间完成。内网版不导入旧验证记录。管理入口 http://127.0.0.1:4471，员工入口为本机指定 IPv4 的 HTTPS 4470，入站来源受 networks 限制，无公网入口。按公司策略在主机及网络边界限制相同来源，使用保留地址。安装脚本不改系统防火墙和证书信任库。

状态目录 .git/team-lan 仅部署用户和 SYSTEM 可读。分发 Buildr-对应IP.crt 公钥证书，用管理页面展示的 SHA-256 通过独立渠道核对。不要分发私钥、加密密码文件或整个状态目录。自签证书 90 天，地址变化必须重签，生产改用企业受信证书。在到期前停服备份，替换 server.key 和 server.crt，复核 IP、有效期与证书指纹，再更新客户端信任。当前账号为独立公司试点账号，不连接公司 SSO。员工请使用各自账号。

## 管理与边界

- lan-admin 仅在本机管理，创建员工账号、加入或移出项目、指定负责人、停用账号。移出项目同时撤销负责人；停用账号失效会话。新账号初始无项目权限。lan-owner、lan-member 只用于首轮验证。
- 在内网与执行机页启用已登记的本机执行机，再点检测连接。执行机每 3 秒更新心跳，15 秒未更新显示离线。停用后停止新领取，允许已开始的检查结束。本机进程共享本地数据库，属于相同的操作系统信任边界，不提供远程执行机注册或数据库共享。
- config.json 中 targets 是运维预登记的 HTTPS 地址数组，每项包含 name 和 url。默认检测 GitHub 仓库和 npm，禁止凭据、查询字符串和重定向跟随。使用公司审批的健康检查地址，修改后重启。显示 DNS、TCP、TLS 与 HTTP 状态，未提供 Jenkins 构建、模型授权或部署权限。执行机只读 Git，运行 git show --check 和 Node 声明一致性检查，不执行任意用户命令。
- 操作记录保留管理动作。员工查看最近 100 条项目执行，负责人可以提交与确认重试。启动任务后关闭个人浏览器不影响执行；服务器关机或睡眠会暂停服务。不要关闭服务器电源来模拟客户端离线。
- control.ps1 提供 Start、Stop、Accounts、Status。仅手动启动，不安装 Windows 系统服务。停服后再备份独立状态和工作空间，包含 SQLite 及其日志，保护备份访问权限。代码以安装时副本运行，Git 更新不会自动更新部署。不要直接重跑安装覆盖旧数据。

## 验收

在服务器上通过受控标准输入把 JSON 账号密码映射交给 node verify.mjs <配置路径> <任务编号>，仅使用新试点的 lan-owner 与 lan-member。该脚本校验证书、登录与退出、未授权操作、任务修订、提交后成员轮询。另在允许网段的第二台电脑访问正式地址，核对证书与登录、重开浏览器读取结果；在不允许的网络验证拒绝连接。完成异机验证前，不宣称跨电脑链路已通过。
