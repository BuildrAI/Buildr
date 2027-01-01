import type { CatalogModel } from './contracts.ts';
import type { AgentOperations } from '../process/operations.ts';

// No tokenizer is shared by all providers. Budget in tokens first, then use
// the conservative byte fallback from handoff-material for serialized text.
// This allowance is never a measurement of native token usage.
export function generationInputBytes(model: Pick<CatalogModel, 'contextWindow' | 'maxOutputTokens'>) {
  const windowTokens = model.contextWindow ?? 64000;
  const outputTokens = Math.min(4096, model.maxOutputTokens ?? 4096);
  const protocolTokens = 1024;
  const inputTokens = Math.max(0, windowTokens - outputTokens - protocolTokens);
  const conservativeBytesPerToken = 1;
  return Math.floor(inputTokens * conservativeBytesPerToken);
}

type Connections = Awaited<ReturnType<AgentOperations['connections']['list']>>['connections'];

/** Resolve against the caller's live snapshot. This is discovery, never a lease. */
export function generationPolicy(model: CatalogModel, connections: Connections = []) {
  const google = [model.modelId, model.label].some(value => /(?:^|\/)gemini(?=[\s\d_.-]|$)/i.test(value ?? ''));
  const sharing = model.sharing;
  const exclusive = sharing?.kind === 'executor-exclusive';
  const required = model.provider === 'native-antigravity' && exclusive && sharing.executors.includes('antigravity')
    ? 'antigravity' : undefined;
  const direct = model.available && model.enabled !== false && model.inference !== 'none' && !exclusive;
  const routes = connections.filter(c => {
    if (google && c.id !== 'antigravity') return false;
    if (!c.enabled || !c.configPath || c.sendGate?.state === 'paused' || !c.capabilities.text) return false;
    if (exclusive && !sharing.executors.includes(c.id)) return false;
    const declared = model.executorCompatibility?.find(item => item.connectionId === c.id);
    if (declared) return declared.compatible;
    const native = c.modelPolicy?.native;
    if (native?.sourceProviders.includes(model.provider)) return native.binding !== 'gateway-lease' || model.inference !== 'none';
    return !native?.exclusive && (!c.modelPolicy || !!c.modelPolicy.gateway) && model.inference !== 'none';
  });
  const routeIssue = required && !routes.some(c => c.id === required)
    ? '此模型需要 Antigravity，请检查连接后刷新模型。' : undefined;
  function issue(connection?: string) {
    if (!model.available || model.enabled === false) return '模型不可用。';
    if (google && !required) return 'Gemini 仅支持通过 Antigravity 使用，请选择 Google AI 账号。';
    if (!direct && !(required && connection === required)) return '此账号只能在执行对话中使用。请为主聊选择其他模型。';
  }
  function resolve(connection: string | undefined, input: { images: boolean; session: boolean }) {
    const selected = connection ? routes.find(c => c.id === connection) : undefined;
    const images = !!model.images && (!required || !!selected?.capabilities.images);
    const reason = issue(connection) || (connection && !selected ? '主聊 Harness 不可用或与模型不兼容，请重新选择。' :
      input.images && !images ? '当前组合不支持图片。' : undefined);
    const native = selected?.capabilities.restrictedSessions;
    const restricted = !reason && input.session && (!input.images || (native?.images === true && selected?.capabilities.images === true)) && !!native?.providers.includes(model.provider);
    const mode = reason ? 'unavailable' : restricted ? 'restricted' : 'tool-free';
    return { mode, images, steer: restricted && native?.steer === true, reason } as const;
  }
  return { routes, required, direct, routeIssue, issue, resolve };
}
