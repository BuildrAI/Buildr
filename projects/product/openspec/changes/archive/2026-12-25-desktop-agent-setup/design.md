## Context
Finder 不继承交互 shell，Harness 以独立进程准备智能体。
## Goals / Non-Goals
无需系统 npm。无自动登录、账号迁移或全局程序更新。
## Decisions
使用包内 npm CLI 和候选域 Node 目录。桌面显式启用只读发现，列举不执行，选中后重新匹配真实路径再检查兼容性；已有绑定和仅受管策略优先。
## Risks / Trade-offs
网络和厂商登录独立验收。外部程序由用户管理，不随 Buildr 升级。
