# agent-assets-http-contracts Specification

## Purpose

Skills、Commands、Components、Builtin 与 runtime projection 管理 HTTP 契约及其 typed Client 边界。

## Requirements

### Requirement: Agent Assets management operations have one contract catalog
Skills, Commands, Components, Builtin and runtime projection management HTTP operations MUST be registered with stable operation ids and module-owned Draft 2020-12 request, success-response and error schemas. The catalog MUST distinguish read operations from mutations and MUST not transfer canonical asset ownership to generated DTOs. Retired Rule asset operations MUST NOT be exposed.

#### Scenario: Asset inventory is typed
- **WHEN** a client requests the Agent Assets inventory for a registered Workspace
- **THEN** the response identifies asset kind, id, state and ownership/projection facts using the registered success schema
- **AND** the inventory MUST NOT expose entries derived from a retired Rule manifest

#### Scenario: Retired Rule operations are absent
- **WHEN** a client requests the legacy Rule add or remove operation
- **THEN** the contract catalog MUST NOT route it to a Rule manifest writer
- **AND** the operation MUST return a stable unsupported or retired disposition without creating or modifying any file

#### Scenario: Unsupported asset operation is explicit
- **WHEN** a client requests a runtime render/sync operation not implemented by this Child
- **THEN** the operation returns a stable not-applicable/deferred disposition and does not execute a CLI subprocess or bypass the existing runtime governance

### Requirement: Agent Assets mutations preserve writer and ownership rules
Agent Assets mutation operations MUST validate closed request DTOs, require the existing write authorization, map to the corresponding Application command, and preserve component ownership, required Builtin protections, mutation fences and runtime projection rules.

#### Scenario: Invalid mutation has no side effect
- **WHEN** a mutation body omits a required identity or includes an unknown field
- **THEN** the request fails validation and no manifest, asset file, registry or projection file is changed

#### Scenario: Owned asset cannot be bypassed
- **WHEN** a client attempts to remove or replace an asset owned by a managed Component or required Builtin
- **THEN** the existing Application ownership error is returned through the stable error envelope and the writer performs no partial update

### Requirement: Agent Assets Client consumes generated DTOs
Buildr Web MUST expose an Agent Assets capability Client backed by generated DTOs for inventory and supported mutations. Pages and management panels MUST not re-declare the same asset response shape.

#### Scenario: Agent Assets panel uses typed inventory
- **WHEN** an Agent Assets management panel loads a Workspace inventory
- **THEN** it calls the capability Client and renders generated DTO fields without treating the low-level transport result as an ad-hoc payload

### Requirement: Agent Assets contract coverage is auditable
Contract Tests MUST cover each supported Agent Assets operation's request, success response and error schema, and MUST report deferred operations separately from migrated operations without making deferred coverage a false runtime success.

#### Scenario: Generated drift is caught
- **WHEN** a generated Agent Assets DTO no longer matches its source schema
- **THEN** the affected Service build or Contract Test fails with a drift diagnostic

### Requirement: 工作空间技能内容读取必须有界且只读
技能列表、详情和附属文本文件 MUST 通过模块所属的类型化只读接口提供。列表 MUST 读取当前工作空间登记事实；文件 MUST 限于已登记技能的本地源目录。接口 MUST 拒绝目录逃逸、符号链接、特殊文件和超限文件，不联网解析远端来源，不执行脚本、不写入清单或派生入口。

#### Scenario: 阅读本地技能
- **WHEN** 用户请求已登记本地技能详情及其参考文档
- **THEN** 响应 MUST 返回来源、启用和必需事实、源相对路径、附属文件信息及所选文本内容
- **AND** 内容缺失或不支持预览 MUST 局部说明，不伪造正文或同步成功

#### Scenario: 拒绝越界文件
- **WHEN** 文件路径包含越界片段、符号链接或指向技能目录外
- **THEN** 接口 MUST 返回明确错误，不泄露目录外内容且不产生写入

#### Scenario: 未解析远端来源
- **WHEN** 技能仅有远端登记而无本地源目录
- **THEN** 详情 MUST 展示来源与本地内容不可用说明，不自行下载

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
