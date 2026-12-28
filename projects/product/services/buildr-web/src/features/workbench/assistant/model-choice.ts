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
  if (model.provider === 'native-antigravity' && !model.executors.length)
    return '此模型需要 Antigravity，请检查连接后刷新模型。';
  if (execution) return model.executors.length ? undefined : '没有可用的 Harness。';
  return model.issue || (!model.chat ? '此模型暂不可用于主聊。' : undefined);
}
