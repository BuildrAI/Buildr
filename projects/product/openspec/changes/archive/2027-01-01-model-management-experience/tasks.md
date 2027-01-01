# 实施任务：model-management-experience

## 1. 后端能力与兼容性修正（buildr-harness）
- [x] 1.1 移除 `generation-policy.ts` 中按模型名称强制限制 Gemini 的逻辑，保留 `executor-exclusive` 独占约束，并统一中文提示为「执行器」
- [x] 1.2 在 `model-access/contracts.ts` 与 `model-access/application.ts` 中支持可选的 `executorPreferences`（供应商级默认执行器偏好）和 `defaultModel`（服务端全局默认模型与覆盖标志）持久化与校验
- [x] 1.3 在 `magpie-installation.ts` 与 `magpie.ts` 中实现真实下载/校验/启动进度跟踪（`prepareStatus`）及只读状态探测（`probe`）
- [x] 1.4 在 `model-access/application.ts` 与 `providers/custom.ts` 中增加只读连接测试能力（`testCustom`），不落盘且支持已有账号复用已存密钥
- [x] 1.5 在 `agent-service-http-contracts.ts`、`operation-schemas.ts`、`agent-service-http.ts` 注册新增接口（`executor-preference`、`model-defaults`、`model-magpie/probe`、`model-magpie/prepare-status`、`model-custom/test`）并更新 DTO 生成（如适用）
- [x] 1.6 更新并补充 `buildr-harness` 单元测试与集成测试

## 2. 执行器路由、状态模型与术语统一（buildr-harness-web / buildr-web）
- [x] 2.1 更新 `src/lib/model-routes.ts`：修正 Claude API 默认排序（`claude-code`）、移除按名称过度限制 Gemini 的逻辑、支持 `preferredExecutor` 优先排序
- [x] 2.2 新增 `provider-status.ts`（统一 8 种真实状态、动作文案、副标题去重、可用模型计数）和 `provider-presets.ts`（四类入口与 Ollama/LM Studio/vLLM 预设）
- [x] 2.3 在 `agent-conversations-api.ts` 与 `conversation-preferences.ts` 中接入服务端供应商执行器偏好与全局默认模型持久化，统一跨入口同步（含 `conversation-product-action.ts` 与 `AssistantSurface.tsx`）
- [x] 2.4 在 `buildr-web` `DevelopmentHarnessShell.tsx` 为模型页标题补齐 `SlidersOutlined` 图标，并统一 `buildr-harness-web` 与 `buildr-web` 模型/执行语义中文文案为「执行器」

## 3. 模型首页与供应商管理（P0 / P2）
- [x] 3.1 重构 `ModelsOverview.tsx` 与 `models-overview.css`：无可用模型时的「配置第一个可用模型」引导、全局默认模型与执行器覆盖栏（含作用域说明）、供应商搜索、真实状态与动态操作列、执行器选择/固定说明/安装引导、独立「执行器管理」入口
- [x] 3.2 优化 `AccountModelManager.tsx`：在详情顶部展示供应商级默认执行器偏好与兼容性说明，改善高级账号管理体验

## 4. 四类连续接入向导（P0 / P1）
- [x] 4.1 拆分并实现 `NativeAccountSetupWizard.tsx`：覆盖原生账号可切换流程及 Google AI 固定 Antigravity 流程（含授权前本机登录共享说明、inline 执行器准备、浏览器登录、模型启用）
- [x] 4.2 拆分并实现 `MagpieSetupWizard.tsx`：覆盖 6 步向导（探测、下载校验与启动真实进度、打开配置页指引、窗口聚焦自动回检与手动验证、模型发现与启用、兼容执行器检查及设为默认）
- [x] 4.3 拆分并实现 `CustomApiSetupWizard.tsx`：覆盖官方 API Key、自定义远端 API、本地模型预设（Ollama/LM Studio/vLLM），串联只读测试、发现/手动模型、勾选启用与执行器确认
- [x] 4.4 更新 `ProviderConnectionDrawer.tsx` 与 `AgentConnectionSettings.tsx` 串联四类入口与所有后端接口

## 5. 测试、知识校准与直接验证
- [x] 5.1 更新 `generation-policy.test.ts`、`assistant-model-choice.test.mjs`，新增/补充 `ModelsOverview`、状态判定、路由排序、偏好同步、Magpie 探测与进度、自定义 API 测试与预设等测试
- [x] 5.2 按需校准 `knowledge/docs/glossary.md`（「执行器」术语说明）及相关知识引用（`.buildr/knowledge-impact.yml`）
- [x] 5.3 通过 `openspec validate model-management-experience --strict`、`buildr-static`、`buildr-unit` 及相关集成检查
