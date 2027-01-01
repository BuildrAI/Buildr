# 设计：模型管理、首次引导、执行器偏好与四类接入流程

## 1. 核心取舍

### 1.1 术语与页面层级
- **中文术语统一为「执行器」**：面向用户的中文文案中统一使用「执行器」指代执行任务并调用模型的程序（Codex、DSH、Qoder、Qoder CN、Claude、Antigravity），不再混用 `Harness`、`运行组件`、`本机程序`、`智能体程序`。代码标识符、协议字段、外部产品专名保持不变。
- **同级页面规范**：`buildr-web` 模型页标题复用侧栏 `SlidersOutlined` 图标，与同级视图保持一致。
- **无可用模型时的首次引导**：引导退出条件从“保存了一条记录或存在 `guide` 标记”收紧为“存在至少一个真正可用的模型（来源启用、账号可用、模型启用、且至少有一个兼容且就绪的执行器）”。空状态或虽有记录但无可用模型时，首页顶部显著展示「配置第一个可用模型」引导及四类接入快捷入口。

### 1.2 供应商真实可用状态模型
引入统一的纯函数状态判定（可被单元测试直接覆盖）：
- `disabled`（已停用）：`sourceEnabled === false`
- `login-pending`（登录中）：存在进行中的登录尝试
- `needs-executor`（待安装执行器）：固定执行器未就绪，或网关来源没有任一已准备就绪的兼容执行器
- `needs-upstream`（待配置上游）：Magpie 网关已运行且可达，但返回 0 个模型
- `needs-login`（待登录）：未认证、已过期、已断开，或 API Key 来源尚未配置密钥
- `needs-models`（待启用模型）：来源与执行器就绪且有已发现模型，但 0 个已启用模型
- `unavailable`（暂不可用）：探测失败、Magpie 已安装未启动、服务不可达或发送闸门暂停
- `ready`（可用）：来源启用、认证就绪、至少 1 个模型启用且至少 1 个兼容执行器就绪

行操作按钮严格跟随状态给出下一步动作（`管理`、`启用模型`、`安装执行器`、`去配置`、`登录`、`启动 Magpie`、`检查连接`、`启用`）。

### 1.3 两级默认机制与服务端持久化
- **第一级：供应商级默认执行器偏好**
  - 存储位置：`agent-service/model-access/accounts.json` 新增可选 `executorPreferences?: Record<string, string>`（键为 `accountId`，值为 `connectionId`）。
  - 约束校验：写入时通过 `sourceCompatibility` 校验兼容性；`executor-exclusive` 来源仅允许其声明的执行器（或拒绝对其切换）；传 `null` 表示恢复自动推荐。
  - 接口：`POST /api/v1/app/agent-service/model-accounts/:accountId/executor-preference`。
- **第二级：全局默认模型与执行器覆盖**
  - 存储位置：`accounts.json` 新增可选 `defaultModel?: { modelAccountId, modelAccountIdentity, model, connectionId?, executorOverride?: boolean } | null`。
  - 继承语义：当 `executorOverride` 为 `false`/未设时，全局默认自动沿用对应供应商的 `executorPreferences`（若未设置则按兼容推荐排序）；当用户显式覆盖为另一兼容执行器时，仅设置 `executorOverride: true` 与 `connectionId`，不改写供应商自身偏好。
  - 接口：`GET /api/v1/app/agent-service/model-defaults` 与 `PUT /api/v1/app/agent-service/model-defaults`。
  - 前端兼容与同步：`ConversationPanel`、`conversation-product-action` 与 `AssistantSurface` 统一消费同一默认模型状态；前端保存时同时写入服务端、更新 `localStorage` 镜像并广播 `buildr:model-default` 事件。

### 1.4 兼容规则与默认排序修正
- **移除 Gemini 按名称过度限制**：在 `buildr-harness/src/model-access/generation-policy.ts` 和 `buildr-harness-web/src/lib/model-routes.ts` 中，仅当来源为 `native-antigravity` 或声明了 `sharing.kind === 'executor-exclusive'` 时才强制限定到 `antigravity`（或其他声明的执行器）。通过 Magpie 或自定义 API 接入的 Gemini 模型恢复正常的兼容执行器可选能力。
- **修正 Claude API 默认排序**：在 `model-routes.ts` 中新增 `claude` 家族/供应商（`provider === 'anthropic' || provider === 'claude'` 或模型 id/名称为 `claude`）优先推荐 `claude` 执行器。
- **尊重供应商偏好**：`modelRoutes` 支持可选的 `preferredExecutor` 参数；当该执行器在已准入兼容路由中时排在首位。

### 1.5 Magpie 探测与真实准备进度
- `ManagedMagpie` 内部维护实时准备状态快照（`phase: idle | checking | downloading | verifying | starting | ready | failed`、`downloadedBytes`、`totalBytes`、`percent`、`message`、`errorCode`、`updatedAt`），并在下载流写入期间按节流更新字节数与进度。若上游未返回 `Content-Length`，`totalBytes` 与 `percent` 为 `null`（前端显示不定进度与已下载大小，不伪造百分比）。
- 新增只读接口：
  - `POST /api/v1/app/agent-service/model-magpie/probe`：按「显式地址 → 受管实例记录 → XDG 配置 → 默认端口 3425」探测，返回结构化状态（`not-installed` / `installed-stopped` / `running-no-upstream` / `running-models` / `wrong-service` / `unreachable`）、地址、版本、模型数与可用兼容执行器信息。
  - `GET /api/v1/app/agent-service/model-magpie/prepare-status`：返回实时下载、校验与启动进度。
- 向导步骤：检测 → 下载/启动并展示真实进度 → 打开配置页并指引添加上游账号 → 窗口聚焦自动回检 + 手动验证 → 展示发现模型并检查兼容执行器 → 启用模型并可选设为默认。

### 1.6 自定义 API 只读测试与三类预设
- 新增只读接口 `POST /api/v1/app/agent-service/model-custom/test`：复用既有 `probe()` 逻辑，不落盘、不修改已有密钥或偏好；支持已有账号留空密钥复用已存凭据。返回 `ok` / `no-catalog` / `auth-failed` / `unreachable`、候选模型列表及诊断。
- 三类子入口：
  - 官方 API Key（OpenAI、Claude 等内置单例来源，仅收集 API Key，不要求填 URL）
  - 自定义远端 API（名称、协议、Base URL、模型列表路径、可选 API Key）
  - 本地模型预设（Ollama、LM Studio、vLLM 一键预填，保留全部可编辑字段）
- 无模型列表接口或发现失败时，保留表单全部输入，内联提供手动添加模型表单，不要求重新填写连接信息。

### 1.7 模块拆分
为避免 `ProviderConnectionDrawer.tsx` 膨胀，将四类向导拆为职责清晰的小模块：
- `provider-status.ts`：纯函数状态判定与副标题去重工具
- `provider-presets.ts`：四类接入定义及 Ollama / LM Studio / vLLM 本地预设
- `MagpieSetupWizard.tsx`：Magpie 6 步向导（探测、下载启动进度、配置页指引、自动回检、模型与执行器启用）
- `CustomApiSetupWizard.tsx`：官方 API Key / 远端自定义 / 本地模型预设的连续测试与模型启用向导
- `NativeAccountSetupWizard.tsx`：原生可切换与 Google AI 固定执行器的连续安装、授权、模型启用向导

## 2. 兼容策略与风险
- **凭据安全**：新增 `model-custom/test` 与 `model-magpie/probe` 均为只读，不记录/回显明文密钥；受管 Magpie 保持隔离目录与 SHA-256 校验。
- **既有用户数据**：`accounts.json` 保持向后兼容，升级后缺失 `executorPreferences` / `defaultModel` 时回退到自动推荐与本地偏好。
- **Antigravity 独占边界**：不放宽 Google AI 个人账号的 `executor-exclusive` 限制与本机密钥环共享提示。
- **未知项与实测边界**：需要用户手动完成的第三方 OAuth 授权（如 Google AI、ChatGPT、Magpie 上游账号）与付费 API Key 不可由系统代劳；实机验证中将严格区分真实环境走查与受控模拟验证。
