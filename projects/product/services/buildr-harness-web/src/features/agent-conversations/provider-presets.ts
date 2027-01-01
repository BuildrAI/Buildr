import type { CustomProviderProtocol } from './custom-provider-model.ts';

export type OnboardingCategory = 'native' | 'fixed' | 'magpie' | 'custom';

export interface OnboardingCategoryMeta {
  id: OnboardingCategory;
  title: string;
  subtitle: string;
  steps: string;
}

export const ONBOARDING_CATEGORIES: readonly OnboardingCategoryMeta[] = [
  {
    id: 'native',
    title: '原生账号登录',
    subtitle: '使用 ChatGPT、DeepSeek、Qoder 等账号授权登录，支持切换兼容执行器。',
    steps: '选供应商 → 准备执行器 → 登录 → 启用模型',
  },
  {
    id: 'fixed',
    title: 'Google AI 个人账号',
    subtitle: '固定使用 Antigravity 执行器，支持免费 / Pro / Ultra 个人账号。',
    steps: '说明限制 → 安装 Antigravity → 授权登录 → 启用模型',
  },
  {
    id: 'magpie',
    title: 'Magpie 聚合网关',
    subtitle: '在本机聚合多个上游账号，再搭配 Codex、DSH、Claude 等兼容执行器使用。',
    steps: '检测 / 安装启动 → 配置上游 → 自动回检 → 启用模型',
  },
  {
    id: 'custom',
    title: '自定义 API',
    subtitle: '支持官方 API Key（OpenAI、Claude）、远端兼容端点，以及 Ollama / LM Studio / vLLM 本地模型。',
    steps: '填连接信息 → 测试读取模型 → 勾选启用 → 确认执行器',
  },
];

export type CustomApiEntryMode = 'official' | 'remote' | 'local';

export interface LocalModelPreset {
  id: 'ollama' | 'lm-studio' | 'vllm';
  label: string;
  description: string;
  baseUrl: string;
  protocol: CustomProviderProtocol;
  modelsPath: string;
  useApiKey: boolean;
}

export const LOCAL_MODEL_PRESETS: readonly LocalModelPreset[] = [
  {
    id: 'ollama',
    label: 'Ollama',
    description: '默认本机地址 http://127.0.0.1:11434/v1，通常无需 API Key。',
    baseUrl: 'http://127.0.0.1:11434/v1',
    protocol: 'chat-completions',
    modelsPath: '/models',
    useApiKey: false,
  },
  {
    id: 'lm-studio',
    label: 'LM Studio',
    description: '开启 Local Server 后默认地址 http://127.0.0.1:1234/v1。',
    baseUrl: 'http://127.0.0.1:1234/v1',
    protocol: 'chat-completions',
    modelsPath: '/models',
    useApiKey: false,
  },
  {
    id: 'vllm',
    label: 'vLLM',
    description: 'OpenAI 兼容服务默认地址 http://127.0.0.1:8000/v1。',
    baseUrl: 'http://127.0.0.1:8000/v1',
    protocol: 'chat-completions',
    modelsPath: '/models',
    useApiKey: false,
  },
];

export const OFFICIAL_API_PRESETS: Record<string, { officialUrl: string; protocol: CustomProviderProtocol; note?: string }> = {
  openai: {
    officialUrl: 'https://api.openai.com/v1',
    protocol: 'responses',
    note: '无需填写地址，仅需提供 OpenAI API Key。',
  },
  anthropic: {
    officialUrl: 'https://api.anthropic.com/v1',
    protocol: 'anthropic-messages',
    note: '无需填写地址，仅支持 API Key（不含 Claude 订阅登录）。',
  },
};

export interface DirectSupplierOption {
  id: string;
  label: string;
  subtitle: string;
  badge?: string;
  keywords: string;
  flow: 'native' | 'fixed' | 'official-api' | 'magpie' | 'local' | 'custom';
  providerId?: string;
  localPresetId?: LocalModelPreset['id'];
}

/** Direct supplier catalog replacing the old 4-category pre-selection step. */
export const DIRECT_SUPPLIER_CATALOG: readonly DirectSupplierOption[] = [
  { id: 'chatgpt', label: 'ChatGPT', subtitle: 'OpenAI 订阅账号登录', badge: '推荐 Codex', keywords: 'chatgpt openai codex 订阅 登录', flow: 'native', providerId: 'native-codex' },
  { id: 'google-ai', label: 'Google AI', subtitle: '个人账号登录 · 固定使用 Antigravity', badge: '固定执行器', keywords: 'google gemini antigravity 个人账号', flow: 'fixed', providerId: 'native-antigravity' },
  { id: 'deepseek', label: 'DeepSeek', subtitle: 'DeepSeek 账号登录', badge: '推荐 DSH', keywords: 'deepseek dsh 登录', flow: 'native', providerId: 'native-dsh' },
  { id: 'claude-api', label: 'Claude API', subtitle: 'Anthropic 官方 API Key', badge: '推荐 Claude Code', keywords: 'claude anthropic api key 密钥', flow: 'official-api', providerId: 'anthropic' },
  { id: 'openai-api', label: 'ChatGPT API', subtitle: 'OpenAI 官方 API Key', badge: '推荐 Codex', keywords: 'openai chatgpt gpt api key 密钥', flow: 'official-api', providerId: 'openai' },
  { id: 'magpie', label: 'Magpie', subtitle: '本机聚合网关，汇总多个上游账号', badge: '聚合网关', keywords: 'magpie 聚合 网关 反代', flow: 'magpie', providerId: 'magpie' },
  { id: 'qoder', label: 'Qoder', subtitle: 'Qoder 账号登录', keywords: 'qoder qwen 登录', flow: 'native', providerId: 'native-qoder' },
  { id: 'qoder-cn', label: 'Qoder CN', subtitle: 'Qoder 国内版账号登录', keywords: 'qoder cn 国内 登录', flow: 'native', providerId: 'native-qoder-cn' },
  { id: 'devin', label: 'Devin', subtitle: 'Devin 账号登录', keywords: 'devin swe 登录', flow: 'native', providerId: 'devin' },
  { id: 'ollama', label: 'Ollama', subtitle: '本机模型服务（127.0.0.1:11434）', badge: '本地', keywords: 'ollama local 本地', flow: 'local', localPresetId: 'ollama' },
  { id: 'lm-studio', label: 'LM Studio', subtitle: '本机模型服务（127.0.0.1:1234）', badge: '本地', keywords: 'lm studio local 本地', flow: 'local', localPresetId: 'lm-studio' },
  { id: 'vllm', label: 'vLLM', subtitle: '本机兼容服务（127.0.0.1:8000）', badge: '本地', keywords: 'vllm local 本地', flow: 'local', localPresetId: 'vllm' },
  { id: 'custom-endpoint', label: '添加自定义端点', subtitle: '远端 OpenAI / Anthropic / Gemini 兼容地址', badge: '自定义', keywords: 'custom 自定义 端点 网关 兼容 url', flow: 'custom' },
];
