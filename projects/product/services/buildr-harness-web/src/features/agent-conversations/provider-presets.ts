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
