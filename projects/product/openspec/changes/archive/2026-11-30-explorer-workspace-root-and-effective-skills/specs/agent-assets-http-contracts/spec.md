## ADDED Requirements

### Requirement: 实际生效技能视图使用类型化只读契约
系统 MUST 通过 `agent-assets` 模块所属的类型化 HTTP 契约提供工作空间与本机用户级实际生效技能的列表、详情、文本文件读取及打开所在目录能力，并在 Buildr Web 客户端通过生成的 DTO 消费；查询接口 MUST 保持零文件写入，打开所在目录接口 MUST 经过本机会话（Session）写授权校验且只接受空体闭合请求，不得接受客户端传入的任意磁盘路径。

#### Scenario: 查询实际生效技能列表与详情
- **WHEN** 客户端请求 `GET /api/v1/workspaces/:id/agent-assets/effective-skills` 或 `GET /api/v1/workspaces/:id/agent-assets/effective-skills/:entryId`
- **THEN** 服务端 MUST 校验闭合请求并在当前扫描允许的根目录集合中解析不透明标识 `entryId`，返回符合契约的层级、生效目录、归属、状态与只读文件清单
- **AND** 不存在或已失效的 `entryId` MUST 返回明确 404 错误

#### Scenario: 读取附属文件与打开所在目录
- **WHEN** 客户端请求 `GET /api/v1/workspaces/:id/agent-assets/effective-skills/:entryId/file` 或带本机会话写授权请求 `POST /api/v1/workspaces/:id/agent-assets/effective-skills/:entryId/open`
- **THEN** 文件读取 MUST 校验相对路径安全、拒绝目录穿越、符号链接与超限/非文本文件；打开所在目录 MUST 在服务端重新核验目标目录后请求本机文件管理器打开
- **AND** 缺少会话写授权或请求体含未知字段时 MUST 在零副作用下拒绝
