import type { Combo, Model } from './api';

// A catalog selection is not permission to send. Resolve routes only on the new row.
export function chooseAssistantModel(model: Model, current?: Combo, requested?: string): Combo | undefined {
  if (requested && !model.executors.some(route => route.id === requested)) return;
  const connection = requested ?? model.executors[0]?.id;
  return current?.model === model.id && current.identity === model.identity
    ? { ...current, connection }
    : { model: model.id, identity: model.identity, serviceTier: model.defaultServiceTier, connection };
}

export function assistantModelIssue(model: Model, execution: boolean) {
  if (model.routeIssue) return model.routeIssue;
  if (execution) return model.executors.length ? undefined : '没有可用的 Harness。';
  return model.issue || (!model.chat ? '此模型暂不可用于主聊。' : undefined);
}

export function availableEfforts(model: Model, choice: Combo) {
  const tier = model.serviceTiers?.find(item => item.id === (choice.serviceTier ?? model.defaultServiceTier));
  return tier?.reasoningEfforts ?? model.efforts ?? [];
}

export function mainChoice(model: Model, choice: Combo, first: boolean, previous?: Combo): Combo {
  const supported = new Set(availableEfforts(model, choice).map(item => item.id));
  if (first) return { ...choice, effort: supported.has('low') ? 'low' : undefined,
    decisionEffort: supported.has('medium') ? 'medium' : undefined };
  const decision = previous?.decisionEffort;
  if (!decision) return choice;
  return { ...choice, decisionEffort: supported.has(decision) ? decision : undefined };
}

export type Options = { assistant?: Combo; executor?: Combo };
export function parseOptions(raw?: string | null): Options {
  try {
    const { assistant, executor } = JSON.parse(raw || '{}');
    return { assistant, executor };
  } catch {
    return {};
  }
}
