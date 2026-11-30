## ADDED Requirements

### Requirement: 内置环境同步技能
Buildr MUST 将环境同步作为默认可用的可选内置工作空间 Skill 交付，由现有资源机制登记、打包并投射到适用的 Agent 入口。

#### Scenario: 按当前环境发现和同步
- **WHEN** 用户要求「同步当前工作环境」或表达等价意图
- **THEN** Skill MUST 引导 Agent 查明当前 Agent、宿主、工作空间、实际运行入口及可信声明，并按其发现 Agent 和工作空间环境的差异
- **AND** Agent MUST 使用各工具既有入口处理获授权且可安全应用的条目，重复运行跳过一致项
- **AND** Agent MUST 保留本机账号、凭据、权限、路径、绑定、正在进行的工作及任务记录，报告未知来源、冲突及待安全重载的条目

#### Scenario: 从运行入口验收
- **WHEN** 资源已更新或投射
- **THEN** Agent MUST 分别核对安装或投射回执与实际消费入口，将待加载与已经生效分别报告

#### Scenario: 复用已有的开工入口
- **WHEN** 已有开工入口提供可选的非阻塞环境检查
- **THEN** Agent MUST 能复用同一 Skill 的只读比较，保持当前工作可继续；领取或开始工作本身不授权同步写入
