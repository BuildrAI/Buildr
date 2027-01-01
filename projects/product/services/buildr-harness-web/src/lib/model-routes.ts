/** Provider aliases can hide the family (e.g. qoder-cn/dfmodel). Rank only admitted routes. */
export interface ModelRouteSubject {
  provider?: string;
  modelId?: string;
  name?: string;
  label?: string;
  preferredExecutor?: string;
  sharing?: { kind?: string; executors?: readonly string[] };
}

export function modelRoutes<T extends { id: string }>(
  model: ModelRouteSubject,
  routes: readonly T[],
  preferredExecutor?: string,
): T[] {
  const provider = model.provider?.replace(/^native-/, '');
  const exclusive = model.sharing?.kind === 'executor-exclusive' ? model.sharing.executors : undefined;
  const admitted = exclusive ? routes.filter(route => exclusive.includes(route.id)) : routes;
  if (provider === 'antigravity') {
    return admitted.filter(route => route.id === 'antigravity');
  }
  const family = (value?: string) => /(?:^|\/)(gemini|claude|deepseek|qwen|gpt)(?=[\s\d_.-]|$)/i.exec(value?.trim() ?? '')?.[1]?.toLowerCase();
  const kind = family(model.modelId) ?? family(model.name ?? model.label);
  const explicit = preferredExecutor ?? model.preferredExecutor;
  if (explicit && admitted.some(route => route.id === explicit)) {
    return [...admitted].sort((a, b) => Number(b.id === explicit) - Number(a.id === explicit));
  }
  const recommended = kind === 'qwen' ? (provider === 'qoder-cn' ? 'qoder-cn' : 'qoder')
    : kind === 'claude' || provider === 'anthropic' || provider === 'claude' || provider === 'claude-code' ? 'claude-code'
      : kind === 'deepseek' || (!kind && (provider === 'deepseek' || provider === 'dsh')) ? 'dsh'
        : 'codex';
  const target = admitted.some(route => route.id === recommended)
    ? recommended
    : admitted.some(route => route.id === 'codex')
      ? 'codex'
      : admitted[0]?.id;
  if (!target) return [...admitted];
  return [...admitted].sort((a, b) => Number(b.id === target) - Number(a.id === target));
}
